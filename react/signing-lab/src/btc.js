import { blocked, readJson } from "./preflight.js";
import { operation, compare, signer, detached } from "./verification.js";
import * as ecc from "@bitcoinerlab/secp256k1";
import {
  initEccLib,
  payments,
  script as btcScript,
  networks,
  address,
  Psbt,
  Transaction,
} from "bitcoinjs-lib";
import { Verifier, BIP137 } from "bip322-js";
import { secp256k1 } from "@noble/curves/secp256k1";
import { Buffer } from "buffer";
import { check, amount } from "./chains.js";
initEccLib(ecc);
const network = networks.testnet;
export function message(from, text, protocol = "bip322") {
  const script = address.toOutputScript(from, network);
  const tap = script.length === 34 && script[0] === 81;
  check(
    tap || (script.length === 22 && script[0] === 0),
    "仅支持 P2WPKH 和 P2TR",
  );
  check(
    protocol === "bip322" || (!tap && protocol === "ecdsa"),
    "BIP-137 不适用于 Taproot",
  );
  return operation(
    { account: from, address: from, message: text, protocol },
    from,
    (out, r) => {
      if (r.address) compare(out, from, r.address, "address");
      if (r.protocol)
        compare(out, protocol, r.protocol.toLowerCase(), "protocol");
      const value = r.signature ?? r;
      const sig =
        protocol === "bip322" && value.startsWith("smp")
          ? value.slice(3)
          : value;
      const raw = Buffer.from(sig, "base64");
      if (raw.toString("base64") !== sig)
        throw Error("Bitcoin 消息签名格式与所选协议不一致");
      if (protocol === "ecdsa") {
        if (raw.length !== 65 || raw[0] < 39 || raw[0] > 42)
          throw Error("Bitcoin 消息签名格式与所选协议不一致");
      } else if (tap) {
        if (
          raw[0] !== 1 ||
          raw.length !== raw[1] + 2 ||
          !(raw[1] === 64 || (raw[1] === 65 && raw.at(-1) === 1))
        )
          throw Error("Bitcoin 消息签名格式与所选协议不一致");
      } else if (
        raw[0] !== 2 ||
        raw.length !== raw[1] + 36 ||
        raw[raw[1] + 1] !== 1 ||
        raw[raw[1] + 2] !== 33
      )
        throw Error("Bitcoin 消息签名格式与所选协议不一致");
      let actual = from;
      if (!tap) {
        const pubkey =
          protocol === "ecdsa"
            ? Buffer.from(BIP137.derivePubKey(text, sig))
            : raw.subarray(-33);
        actual = payments.p2wpkh({ pubkey, network }).address;
      }
      out.valid = Verifier.verifySignature(actual, text, sig, true);
      if (out.valid) signer(out, actual);
      detached(out);
    },
  );
}
function fields(tx) {
  return {
    version: tx.version,
    locktime: tx.locktime,
    inputs: tx.ins.map((i) => ({
      txid: Buffer.from(i.hash).reverse().toString("hex"),
      vout: i.index,
      sequence: i.sequence,
    })),
    outputs: tx.outs.map((o) => {
      let destination;
      try {
        destination = address.fromOutputScript(o.script, network);
      } catch {
        destination = o.script.toString("hex");
      }
      return { address: destination, sat: o.value };
    }),
  };
}
async function read(path) {
  const r = await fetch("https://mempool.space/testnet/api/" + path);
  check(r.ok, "Bitcoin Testnet UTXO 查询失败");
  return r;
}
export async function transaction(from, { to, value, fee }, get = read) {
  const script = address.toOutputScript(from, network);
  const tap = script.length === 34 && script[0] === 81;
  check(
    tap || (script.length === 22 && script[0] === 0),
    "仅支持 P2WPKH 和 P2TR",
  );
  const target = address.toOutputScript(to, network);
  const cost = value + amount(fee);
  const utxos = await (await get("address/" + from + "/utxo")).json();
  const u = utxos
    .filter(
      (x) =>
        x.status.confirmed &&
        BigInt(x.value) >= cost &&
        (BigInt(x.value) === cost ||
          BigInt(x.value) - cost >= (tap ? 330n : 294n)),
    )
    .sort((a, b) => a.value - b.value)[0];
  check(u, "没有足够的单笔已确认 UTXO，或找零低于粉尘阈值");
  const prev = Transaction.fromHex(
    await (await get("tx/" + u.txid + "/hex")).text(),
  );
  const output = prev.outs[u.vout];
  check(
    prev.getId() === u.txid &&
      output.script.equals(script) &&
      output.value === u.value,
    "UTXO 校验失败",
  );
  const psbt = new Psbt({ network });
  psbt.addInput({
    hash: u.txid,
    index: u.vout,
    witnessUtxo: output,
    ...(tap ? {} : { sighashType: Transaction.SIGHASH_ALL }),
  });
  psbt.addOutput({ script: target, value: Number(value) });
  if (BigInt(u.value) > cost)
    psbt.addOutput({ script, value: u.value - Number(cost) });
  const params = {
    account: from,
    psbt: psbt.toBase64(),
    signInputs: { [from]: [0] },
    broadcast: false,
    autoFinalize: false,
  };
  const expected = Transaction.fromBuffer(
    psbt.data.globalMap.unsignedTx.toBuffer(),
  );
  return operation(params, from, (out, r) => {
    const signed = parsePsbt(r);
    const tx = Transaction.fromBuffer(
      signed.data.globalMap.unsignedTx.toBuffer(),
    );
    compare(out, fields(expected), fields(tx));
    if (out.parameters && !expected.toBuffer().equals(tx.toBuffer()))
      compare(out, expected.toHex(), tx.toHex(), "unsignedTx");
    const input = signed.data.inputs[0];
    if (
      !input ||
      tx.ins.length !== 1 ||
      !tx.ins[0].hash.equals(expected.ins[0].hash) ||
      tx.ins[0].index !== u.vout
    ) {
      out.note = "输入已变更，缺少可信的前序输出，无法验证签名。";
      return;
    }
    if (input.witnessUtxo) {
      compare(out, output.value, input.witnessUtxo.value, "witnessUtxo.sat");
      compare(
        out,
        script.toString("hex"),
        input.witnessUtxo.script.toString("hex"),
        "witnessUtxo.script",
      );
    }
    const feeOf = (t) => output.value - t.outs.reduce((n, o) => n + o.value, 0);
    compare(out, feeOf(expected), feeOf(tx), "fee (sat)");
    if (input.sighashType != null && !(tap && input.sighashType === 0))
      compare(out, 1, input.sighashType, "sighashType");
    if (tap) {
      const sig = input.tapKeySig;
      check(
        sig && (sig.length === 64 || sig.length === 65),
        "未收到有效格式的 Taproot 密钥路径签名",
      );
      const type = sig[64] ?? 0;
      if (sig.length === 65 && type !== 1) {
        compare(out, "DEFAULT / ALL", type, "signature.sighash");
        out.note = "仅验证 DEFAULT 或 ALL";
        return;
      }
      const digest = tx.hashForWitnessV1(0, [script], [output.value], type);
      out.valid = ecc.verifySchnorr(
        digest,
        script.subarray(2),
        sig.subarray(0, 64),
      );
      if (out.valid) signer(out, from);
    } else {
      check(input.partialSig?.length === 1, "需要单个 SegWit partialSig");
      const partial = input.partialSig[0];
      const { signature, hashType } = btcScript.signature.decode(
        partial.signature,
      );
      if (hashType !== 1) {
        compare(out, 1, hashType, "signature.sighash");
        out.note = "仅验证 SIGHASH_ALL";
        return;
      }
      const scriptCode = payments.p2pkh({
        hash: script.subarray(2),
        network,
      }).output;
      const digest = tx.hashForWitnessV0(0, scriptCode, output.value, hashType);
      out.valid = secp256k1.verify(signature, digest, partial.pubkey);
      if (out.valid)
        signer(
          out,
          payments.p2wpkh({ pubkey: partial.pubkey, network }).address,
        );
    }
  });
}

function parsePsbt(r) {
  const raw = r.psbt ?? r;
  return Psbt.fromBuffer(
    Buffer.from(raw, raw.startsWith("70736274") ? "hex" : "base64"),
    { network },
  );
}
export function transactionSignature(r) {
  const input = parsePsbt(r).data.inputs[0];
  const bytes = input.tapKeySig ?? input.partialSig?.[0]?.signature;
  return bytes?.toString("hex");
}

export async function preflight(params, _diffs, signal, read = readJson) {
  const psbt = parsePsbt(params);
  const reasons = ["钱包返回的是未最终封装的 PSBT，不能直接广播。"];
  for (const [i, o] of psbt.txOutputs.entries()) {
    const dust =
      o.script.length === 22
        ? 294
        : o.script.length === 34
          ? 330
          : o.script.length === 23
            ? 540
            : 546;
    if (o.value < dust)
      reasons.push(
        "输出 " +
          i +
          " 为 " +
          o.value +
          " sat，低于常见粉尘阈值 " +
          dust +
          " sat。",
      );
  }
  const input = psbt.txInputs[0];
  try {
    const id = Buffer.from(input.hash).reverse().toString("hex");
    const state = await read(
      "https://mempool.space/testnet/api/tx/" + id + "/outspend/" + input.index,
      null,
      signal,
    );
    reasons.push(
      state.spent === true
        ? "原 UTXO 已花费。"
        : state.spent === false
          ? "原 UTXO 尚未花费。"
          : "无法确认 UTXO 状态。",
    );
  } catch {
    reasons.push("未能查询 UTXO 状态。");
  }
  return blocked(...reasons);
}
