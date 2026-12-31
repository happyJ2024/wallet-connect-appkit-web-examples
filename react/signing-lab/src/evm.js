import {
  JsonRpcProvider,
  Transaction,
  Interface,
  getAddress,
  hexlify,
  toUtf8Bytes,
  verifyMessage,
  toQuantity,
} from "ethers";
import { check } from "./chains.js";
export function message(from, text) {
  return {
    params: [hexlify(toUtf8Bytes(text)), from],
    verify: (r) => verifyMessage(text, r) === getAddress(from),
  };
}
export async function transaction(
  from,
  { to, token, value, gas },
  rpc = new JsonRpcProvider("https://bsc-testnet-dataseed.bnbchain.org"),
) {
  check((await rpc.getNetwork()).chainId === 97n, "RPC 网络不匹配");
  const target = getAddress(to);
  const data = token
    ? new Interface(["function transfer(address,uint256)"]).encodeFunctionData(
        "transfer",
        [target, value],
      )
    : "0x";
  const base = {
    to: token ? getAddress(token) : target,
    value: token ? 0n : value,
    data,
  };
  const [nonce, gasPrice, gasLimit] = await Promise.all([
    rpc.getTransactionCount(from, "pending"),
    rpc.send("eth_gasPrice", []),
    gas ?? rpc.estimateGas({ ...base, from }),
  ]);
  const tx = Transaction.from({
    ...base,
    nonce,
    gasPrice,
    gasLimit,
    chainId: 97,
    type: 0,
  });
  const params = [
    {
      from,
      ...base,
      value: toQuantity(base.value),
      chainId: "0x61",
      nonce: toQuantity(nonce),
      gasPrice: toQuantity(gasPrice),
      gas: toQuantity(gasLimit),
      type: "0x0",
    },
  ];
  return {
    params,
    verify: (r) => {
      const signed = Transaction.from(typeof r === "string" ? r : r.raw);
      return (
        signed.isSigned() &&
        signed.unsignedSerialized === tx.unsignedSerialized &&
        signed.from === getAddress(from)
      );
    },
  };
}

// Ethers normalizes the recovery byte to 27 or 28. Keep the wire transaction separately.
export function transactionSignature(r) {
  return Transaction.from(typeof r === "string" ? r : r.raw).signature
    ?.serialized;
}
