import { operation, compare, signer, detached } from "./verification.js";
import {
  JsonRpcProvider,
  Transaction,
  Interface,
  getAddress,
  hexlify,
  toUtf8Bytes,
  verifyMessage,
  SigningKey,
  getBytes,
  toQuantity,
} from "ethers";
import { secp256k1 } from "@noble/curves/secp256k1";
import { check } from "./chains.js";
export function message(from, text) {
  return operation(
    [hexlify(toUtf8Bytes(text)), from],
    getAddress(from),
    (out, r) => {
      signer(out, verifyMessage(text, r));
      out.valid = true;
      detached(out);
    },
  );
}
const transfer = new Interface(["function transfer(address,uint256)"]);
function fields(tx) {
  const result = {
    type: tx.type,
    chainId: tx.chainId,
    nonce: tx.nonce,
    gasPrice: tx.gasPrice,
    gasLimit: tx.gasLimit,
    maxFeePerGas: tx.maxFeePerGas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
    to: tx.to,
    value: tx.value,
    data: tx.data,
    accessList: tx.accessList ?? [],
    authorizationList: tx.authorizationList ?? [],
    blobVersionedHashes: tx.blobVersionedHashes ?? [],
    maxFeePerBlobGas: tx.maxFeePerBlobGas,
  };
  if (tx.data.startsWith("0xa9059cbb") && tx.data.length === 138) {
    try {
      const [recipient, amount] = transfer.decodeFunctionData(
        "transfer",
        tx.data,
      );
      result.transfer = { recipient, amount };
    } catch {
      /* Raw data still participates in the comparison. */
    }
  }
  return result;
}
export async function transaction(
  from,
  { to, token, value, gas },
  rpc = new JsonRpcProvider("https://bsc-testnet-dataseed.bnbchain.org"),
) {
  check((await rpc.getNetwork()).chainId === 97n, "RPC 网络不匹配");
  const target = getAddress(to);
  const data = token
    ? transfer.encodeFunctionData("transfer", [target, value])
    : "0x";
  const base = {
    type: 1,
    accessList: [],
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
      type: toQuantity(base.type),
    },
  ];
  return operation(params, getAddress(from), (out, r) => {
    const raw = typeof r === "string" ? r : r.raw;
    check(typeof raw === "string", "钱包未返回已签名交易");
    const signed = Transaction.from(raw);
    compare(out, fields(tx), fields(signed));
    if (out.parameters && signed.unsignedSerialized !== tx.unsignedSerialized)
      compare(
        out,
        tx.unsignedSerialized,
        signed.unsignedSerialized,
        "unsignedSerialized",
      );
    check(
      signed.isSigned() && signed.serialized === raw.toLowerCase(),
      "缺少签名或交易编码不规范",
    );
    const key = SigningKey.recoverPublicKey(
      signed.unsignedHash,
      signed.signature,
    );
    const { r: scalar, s } = signed.signature;
    out.valid = secp256k1.verify(
      getBytes(scalar + s.slice(2)),
      getBytes(signed.unsignedHash),
      getBytes(key),
    );
    if (out.valid) signer(out, signed.from);
    out.note =
      "按返回交易的摘要恢复签名地址。地址不一致时不能认定为当前钱包签名。";
  });
}

// Ethers normalizes the recovery byte to 27 or 28. Keep the wire transaction separately.
export function transactionSignature(r) {
  return Transaction.from(typeof r === "string" ? r : r.raw).signature
    ?.serialized;
}
