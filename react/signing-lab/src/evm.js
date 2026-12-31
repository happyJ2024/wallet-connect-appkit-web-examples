import { ready, blocked, unknown, rpc as readRpc } from "./preflight.js";
import { operation, compare, signer, detached } from "./verification.js";
import {
  JsonRpcProvider,
  formatEther,
  formatUnits,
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

export async function preflight(
  [request],
  diffs,
  signal,
  query = (method, params) =>
    readRpc(
      "https://bsc-testnet-dataseed.bnbchain.org",
      method,
      params,
      signal,
    ),
) {
  const tx = { ...request };
  for (const d of diffs) {
    if (d.field === "gasPrice") tx.gasPrice = toQuantity(BigInt(d.actual));
    if (d.field === "gasLimit") tx.gas = toQuantity(BigInt(d.actual));
  }
  const price = BigInt(tx.gasPrice),
    limit = BigInt(tx.gas),
    nonce = BigInt(tx.nonce);
  const cost = price * limit;
  const [chain, latest, pending, balance, suggested, block] = await Promise.all(
    [
      query("eth_chainId", []),
      query("eth_getTransactionCount", [tx.from, "latest"]),
      query("eth_getTransactionCount", [tx.from, "pending"]),
      query("eth_getBalance", [tx.from, "pending"]),
      query("eth_gasPrice", []),
      query("eth_getBlockByNumber", ["latest", false]),
    ],
  );
  if (BigInt(chain) !== 97n) return unknown("节点网络与 BSC Testnet 不一致。");
  if (BigInt(latest) !== nonce || BigInt(pending) !== nonce)
    return blocked(
      "Nonce 为 " +
        nonce +
        "，链上最新值为 " +
        BigInt(latest) +
        "，待处理值为 " +
        BigInt(pending) +
        "。请刷新交易后再签名。",
    );
  if (BigInt(balance) < cost + BigInt(tx.value))
    return blocked(
      "余额不足以覆盖转账金额和最高 Gas 费用 " +
        formatEther(cost) +
        " BNB，还差 " +
        formatEther(cost + BigInt(tx.value) - BigInt(balance)) +
        " BNB。",
    );
  if (limit > BigInt(block.gasLimit) || limit < 21000n)
    return blocked("Gas 上限超出当前允许范围。");
  if (price < BigInt(block.baseFeePerGas ?? 0))
    return blocked("Gas 单价低于当前区块的基础费用。");
  const details = [
    "Nonce " + nonce + " 与最新及待处理计数一致，余额充足。",
    "Gas 单价 " +
      formatUnits(price, 9) +
      " Gwei，最高费用 " +
      formatEther(cost) +
      " BNB。",
  ];
  if (diffs.length)
    details.push("仅 Gas 参数有变化，已按钱包返回值检查，请核对费用。");
  const { nonce: ignored, gas, ...call } = tx;
  try {
    const estimate = BigInt(await query("eth_estimateGas", [call]));
    if (estimate > limit)
      return blocked("Gas 上限 " + limit + " 低于预估用量 " + estimate + "。");
    const result = await query("eth_call", [{ ...call, gas }, "latest"]);
    if (tx.data !== "0x") {
      if (/^0x0{64}$/i.test(result)) return blocked("代币合约返回 false。");
      if (!/^0x0{63}1$/i.test(result))
        return unknown("代币合约没有明确返回转账成功。");
    } else if (!/^0x([0-9a-f]{2})*$/i.test(result))
      return unknown("执行模拟返回异常。");
    details.push(
      "预估 Gas " + estimate + " / 上限 " + limit + "，执行模拟通过。",
    );
  } catch (e) {
    if (
      /execution reverted|out of gas|intrinsic gas too low|insufficient funds/i.test(
        e.message,
      )
    )
      return blocked("模拟执行失败：" + e.message.slice(0, 160));
    throw e;
  }
  if (price < BigInt(suggested))
    return unknown("单价低于节点建议值，无法确认能否及时打包。", ...details);
  return ready(...details);
}
