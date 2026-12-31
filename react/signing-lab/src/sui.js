import { ready, blocked, unknown } from "./preflight.js";
import { operation, compare, signer, detached } from "./verification.js";
import { Transaction, coinWithBalance } from "@mysten/sui/transactions";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import {
  verifyPersonalMessageSignature,
  verifyTransactionSignature,
} from "@mysten/sui/verify";
import { isValidSuiAddress, normalizeSuiAddress } from "@mysten/sui/utils";
import { Buffer } from "buffer";
import { check } from "./chains.js";
export function intent(from, bytes, key) {
  const encoded = Buffer.from(bytes).toString("base64");
  const verify =
    key === "message"
      ? verifyPersonalMessageSignature
      : verifyTransactionSignature;
  const params = { [key]: encoded, account: from, chain: "sui:testnet" };
  return operation(params, normalizeSuiAddress(from), async (out, r) => {
    const payload = r.bytes ?? r.transactionBlockBytes ?? r[key];
    const actual = payload == null ? bytes : Buffer.from(payload, "base64");
    if (payload != null) {
      check(actual.toString("base64") === payload, "Base64 格式无效");
      if (key === "transaction") {
        compare(out, transactionFields(bytes), transactionFields(actual));
        if (out.parameters && encoded !== payload)
          compare(out, encoded, payload, "BCS");
      } else compare(out, encoded, payload, "message (Base64)");
      for (const field of ["bytes", "transactionBlockBytes", key]) {
        if (r[field] != null && r[field] !== payload)
          compare(out, payload, r[field], field);
      }
    }
    const pk = await verify(actual, r.signature ?? r);
    signer(out, pk.toSuiAddress());
    out.valid = true;
    if (payload == null) detached(out);
  });
}
function transactionFields(bytes) {
  const data = Transaction.from(bytes).getData();
  for (const input of data.inputs) {
    if (input.Pure) {
      const raw = Buffer.from(input.Pure.bytes, "base64");
      if (raw.length === 8) input.u64 = raw.readBigUInt64LE().toString();
      if (raw.length === 32) input.address = "0x" + raw.toString("hex");
    }
  }
  return data;
}
export const message = (from, text) =>
  intent(from, Buffer.from(text), "message");
export async function transaction(
  from,
  { to, token, value },
  client = new SuiGrpcClient({
    network: "testnet",
    baseUrl: "https://fullnode.testnet.sui.io:443",
  }),
) {
  check(isValidSuiAddress(to) && value < 2n ** 64n, "请检查 Sui 地址和数量");
  const tx = new Transaction();
  tx.setSender(from);
  const coin = token
    ? tx.add(coinWithBalance({ type: token, balance: value }))
    : tx.splitCoins(tx.gas, [value])[0];
  tx.transferObjects([coin], to);
  return intent(from, await tx.build({ client }), "transaction");
}

export async function preflight(
  params,
  _diffs,
  signal,
  client = new SuiGrpcClient({
    network: "testnet",
    baseUrl: "https://fullnode.testnet.sui.io:443",
  }),
) {
  const result = await client.core.simulateTransaction({
    transaction: Buffer.from(params.transaction, "base64"),
    checksEnabled: true,
    signal,
  });
  if (result.gasPaymentMocked !== false)
    return unknown("无法确认真实 Gas 支付对象。");
  if (result.$kind === "FailedTransaction")
    return blocked(
      "Sui 模拟执行失败：" +
        (result.FailedTransaction.status.error?.message ??
          "请核对对象、余额和 Gas。"),
    );
  if (result.Transaction?.status?.success !== true)
    return unknown("节点未确认交易执行状态。");
  return ready("Sui Testnet 已使用交易中的 Gas 支付信息完成模拟。");
}
