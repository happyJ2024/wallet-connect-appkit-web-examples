import { blocked, ready, unknown, readJson } from "./preflight.js";
import {
  operation,
  compare,
  signer,
  detached,
  matches,
} from "./verification.js";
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
const testnet4 = "https://mempool.space/testnet4/api/";
export function message(from, text, protocol = "ecdsa") {
  const script = address.toOutputScript(from, network);
  check(
    script.length === 22 && script[0] === 0 && protocol === "ecdsa",
    "Bitcoin 消息仅支持 SegWit P2WPKH 的传统 ECDSA 签名",
  );
  return operation(
    { account: from, address: from, message: text, protocol },
    from,
    (out, r) => {
      if (r.address) compare(out, from, r.address, "address");
      if (r.protocol !== undefined)
        compare(out, protocol, String(r.protocol).toLowerCase(), "protocol");
      const value = r.signature ?? r;
      const hex = typeof value === "string" && /^[0-9a-f]{130}$/i.test(value);
      const raw = Buffer.from(value, hex ? "hex" : "base64");
      const header = raw[0];
      if (
        (!hex && raw.toString("base64") !== value) ||
        raw.length !== 65 ||
        !((header >= 31 && header <= 34) || (header >= 39 && header <= 42))
      )
        throw Error("需要 SegWit 压缩公钥的 65 字节传统 ECDSA 签名");
      // Preserve the recovery ID. Verify both compressed formats against P2WPKH.
      if (header <= 34) raw[0] += 8;
      const compact = raw.toString("base64");
      const pubkey = Buffer.from(BIP137.derivePubKey(text, compact));
      const actual = payments.p2wpkh({ pubkey, network }).address;
      out.valid = Verifier.verifySignature(actual, text, compact, true);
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
  const r = await fetch(testnet4 + path);
  check(r.ok, "Bitcoin Testnet4 数据查询失败");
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
  check(utxos.length, "Testnet4 上该地址没有可用 UTXO，请核对网络和签名地址。");
  const confirmed = utxos
    .filter((x) => x.status.confirmed)
    .sort((a, b) => a.value - b.value);
  check(confirmed.length, "Testnet4 上的 UTXO 均未确认，请等待区块确认。");
  const largest = confirmed.at(-1).value;
  check(
    BigInt(largest) >= cost,
    `Testnet4 最大单笔已确认 UTXO 为 ${largest} sat，转账含手续费需 ${cost} sat。当前不合并多笔输入。`,
  );
  const dust = tap ? 330n : 294n;
  const u = confirmed.find((x) => {
    const change = BigInt(x.value) - cost;
    return change === 0n || change >= dust;
  });
  check(
    u,
    `Testnet4 可用输入的找零最多为 ${BigInt(largest) - cost} sat，低于 ${dust} sat。请调整金额，使找零为 0 或至少 ${dust} sat。`,
  );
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
      if (input.sighashType != null)
        compare(out, type, input.sighashType, "tapKeySig.sighashType");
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
    if (matches(out)) {
      try {
        out.bitcoin = finalizeVerified(psbt, input, tap, expected);
      } catch (e) {
        out.finalizeError = e.message || String(e);
      }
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

// Copy only the verified signature. Never trust wallet-supplied final scripts or
// previous outputs. Keep both the request and the wallet response unchanged.
function finalizeVerified(original, input, tap, expected) {
  const local = original.clone();
  const stack = tap
    ? [input.tapKeySig]
    : [input.partialSig[0].signature, input.partialSig[0].pubkey];
  if (tap) {
    local.updateInput(0, { tapKeySig: input.tapKeySig });
    local.finalizeTaprootInput(0);
  } else {
    local.updateInput(0, { partialSig: input.partialSig });
    local.finalizeInput(0);
  }
  const tx = Transaction.fromBuffer(local.extractTransaction().toBuffer());
  const witness = tx.ins[0].witness;
  check(
    tx.ins[0].script.length === 0 &&
      witness.length === stack.length &&
      stack.every((v, i) => v.equals(witness[i])),
    "最终见证数据与已验证签名不一致",
  );
  check(tx.getId() === expected.getId(), "最终交易与原始请求不一致");
  const fee = local.getFee();
  const vsize = tx.virtualSize();
  const prev = tx.ins[0];
  // Retain only public transaction metadata, never the extracted witness or raw hex.
  return {
    mode: tap ? "Taproot" : "SegWit",
    txid: tx.getId(),
    vsize,
    fee,
    witnessItems: witness.length,
    prevId: Buffer.from(prev.hash).reverse().toString("hex"),
    index: prev.index,
    outputs: tx.outs.map((o) => ({
      sat: o.value,
      dust:
        o.script.length === 22
          ? 294
          : o.script.length === 34
            ? 330
            : o.script.length === 23
              ? 540
              : 546,
    })),
  };
}

export async function preflight(report, _diffs, signal, read = readJson) {
  if (!matches(report)) return blocked("签名、账户或交易内容未通过核对。");
  if (report.finalizeError)
    return blocked("本地 finalize 失败：" + report.finalizeError);
  const final = report.bitcoin;
  if (!final) return unknown("没有可核验的本地最终交易。");
  const { outputs, prevId, index, vsize, fee } = final;
  const reasons = [];
  for (const [i, { sat, dust }] of outputs.entries()) {
    if (sat < dust)
      reasons.push(
        "输出 " +
          i +
          " 为 " +
          sat +
          " sat，低于常见粉尘阈值 " +
          dust +
          " sat。",
      );
  }
  if (fee <= 0) reasons.push("矿工费必须为正。");
  const [state, confirmation, fees] = await Promise.allSettled([
    read(testnet4 + "tx/" + prevId + "/outspend/" + index, null, signal),
    read(testnet4 + "tx/" + prevId + "/status", null, signal),
    read(testnet4 + "v1/fees/recommended", null, signal),
  ]);
  const spent = state.value?.spent,
    confirmed = confirmation.value?.confirmed,
    minimum = fees.value?.minimumFee;
  if (spent === true) reasons.push("输入 UTXO 已花费。");
  if (confirmed === false)
    reasons.push("前序交易未确认，不满足本页面的已确认输入条件。");
  if (reasons.length) return blocked(...reasons);
  if (spent !== false || confirmed !== true)
    return unknown("未能确认前序交易及 UTXO 的可用状态。");
  if (!Number.isFinite(minimum) || minimum <= 0)
    return unknown("无法查询测试网参考费率。");
  if (fee < Math.ceil(vsize * minimum))
    return unknown(
      "手续费率低于测试网参考值 " + minimum + " sat/vB，无法确认节点会否接受。",
    );
  return ready(
    "输入已确认且未花费，输出达到常规粉尘阈值。",
    "手续费率达到测试网参考值 " + minimum + " sat/vB。仅本地检查，未提交节点。",
  );
}
