import * as ecc from "@bitcoinerlab/secp256k1";
import {
  initEccLib,
  networks,
  address,
  Psbt,
  Transaction,
} from "bitcoinjs-lib";
import { Verifier } from "bip322-js";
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
  return {
    params: { account: from, address: from, message: text, protocol },
    verify: (r) => {
      if (
        (r.address && r.address !== from) ||
        (r.protocol && r.protocol.toLowerCase() !== protocol)
      )
        return false;
      const value = r.signature ?? r;
      const sig =
        protocol === "bip322" && value.startsWith("smp")
          ? value.slice(3)
          : value;
      const raw = Buffer.from(sig, "base64");
      if (raw.toString("base64") !== sig) return false;
      if (protocol === "ecdsa") {
        if (raw.length !== 65 || raw[0] < 39 || raw[0] > 42) return false;
      } else if (tap) {
        if (
          raw[0] !== 1 ||
          raw.length !== raw[1] + 2 ||
          !(raw[1] === 64 || (raw[1] === 65 && raw.at(-1) === 1))
        )
          return false;
      } else if (
        raw[0] !== 2 ||
        raw.length !== raw[1] + 36 ||
        raw[raw[1] + 1] !== 1 ||
        raw[raw[1] + 2] !== 33
      )
        return false;
      return Verifier.verifySignature(from, text, sig, true);
    },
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
  return {
    params,
    verify: (r) => {
      const signed = parsePsbt(r);
      if (
        !signed.data.globalMap.unsignedTx
          .toBuffer()
          .equals(psbt.data.globalMap.unsignedTx.toBuffer())
      )
        return false;
      const input = signed.data.inputs[0];
      if (
        input.witnessUtxo &&
        (!input.witnessUtxo.script.equals(script) ||
          input.witnessUtxo.value !== u.value)
      )
        return false;
      if (tap) {
        const sig = input.tapKeySig;
        if (
          !sig ||
          !(
            sig.length === 64 ||
            (sig.length === 65 && sig[64] === Transaction.SIGHASH_ALL)
          )
        )
          return false;
        const tx = Transaction.fromBuffer(
          psbt.data.globalMap.unsignedTx.toBuffer(),
        );
        const digest = tx.hashForWitnessV1(
          0,
          [script],
          [output.value],
          sig[64] ?? Transaction.SIGHASH_DEFAULT,
        );
        return ecc.verifySchnorr(
          digest,
          script.subarray(2),
          sig.subarray(0, 64),
        );
      }
      const partialSig = input.partialSig;
      if (
        partialSig?.length !== 1 ||
        partialSig[0].signature.at(-1) !== Transaction.SIGHASH_ALL
      )
        return false;
      const original = psbt.clone().updateInput(0, { partialSig });
      return original.validateSignaturesOfAllInputs((pk, hash, sig) =>
        secp256k1.verify(sig, hash, pk),
      );
    },
  };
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
