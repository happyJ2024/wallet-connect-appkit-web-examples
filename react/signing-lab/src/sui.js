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
  return {
    params: { [key]: encoded, account: from, chain: "sui:testnet" },
    verify: async (r) => {
      if (
        [r.bytes, r.transactionBlockBytes, r[key]].some(
          (x) => x != null && x !== encoded,
        )
      )
        return false;
      const pk = await verify(bytes, r.signature ?? r, {
        address: normalizeSuiAddress(from),
      });
      return pk.toSuiAddress() === normalizeSuiAddress(from);
    },
  };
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
