import { ready, blocked, unknown, readJson } from "./preflight.js";
import { operation, compare, signer, detached } from "./verification.js";
import { TronWeb, Trx, utils } from "tronweb";
import { check } from "./chains.js";
export function message(from, text) {
  return operation({ address: from, message: text }, from, async (out, r) => {
    signer(out, await Trx.verifyMessageV2(text, r.signature ?? r.result ?? r));
    out.valid = true;
    detached(out);
  });
}
function fields(tx) {
  const fields = structuredClone(tx.raw_data);
  for (const contract of fields.contract) {
    const call = contract.parameter?.value?.data;
    if (/^a9059cbb[0-9a-f]{128}$/i.test(call)) {
      contract.transfer = {
        recipient: TronWeb.address.fromHex("41" + call.slice(32, 72)),
        amount: BigInt("0x" + call.slice(72)).toString(),
      };
    }
  }
  return fields;
}
export async function transaction(
  from,
  { to, token, value, fee, version },
  builder = new TronWeb({ fullHost: "https://api.shasta.trongrid.io" })
    .transactionBuilder,
) {
  check(TronWeb.isAddress(from) && TronWeb.isAddress(to), "TRON 地址无效");
  let tx;
  if (token) {
    check(
      TronWeb.isAddress(token) && Number.isSafeInteger(+fee) && +fee > 0,
      "请检查合约与费用上限",
    );
    const call = await builder.triggerSmartContract(
      token,
      "transfer(address,uint256)",
      { feeLimit: +fee },
      [
        { type: "address", value: to },
        { type: "uint256", value: String(value) },
      ],
      from,
    );
    tx = call.transaction;
  } else {
    check(Number.isSafeInteger(Number(value)), "数量超出安全整数范围");
    tx = await builder.sendTrx(to, Number(value), from);
  }
  check(tx && utils.transaction.txCheck(tx), "交易数据校验失败");
  const id = tx.txID;
  const original = fields(tx);
  return operation(
    { address: from, transaction: version === "v1" ? tx : { transaction: tx } },
    from,
    (out, r) => {
      const signed = r.result ?? r;
      const data = signed.transaction ?? signed;
      let digest = id;
      if (data.raw_data) {
        compare(out, original, fields(data));
        const pb = utils.transaction.txJsonToPb(data);
        digest = utils.transaction.txPbToTxID(pb).replace(/^0x/, "");
        compare(
          out,
          digest,
          data.txID?.replace(/^0x/, "").toLowerCase(),
          "txID（按 raw_data 计算）",
        );
        compare(
          out,
          utils.transaction.txPbToRawDataHex(pb).toLowerCase(),
          data.raw_data_hex?.toLowerCase(),
          "raw_data_hex（按 raw_data 计算）",
        );
        if (out.parameters && id !== digest) compare(out, id, digest, "txID");
      } else if (data.txID) compare(out, id, data.txID, "txID");
      const sig = data.signature ?? data;
      check(!Array.isArray(sig) || sig.length === 1, "需要单个 TRON 签名");
      signer(
        out,
        TronWeb.address.fromHex(
          utils.crypto.ecRecover(digest, transactionSignature(r)),
        ),
      );
      out.valid = true;
      if (!data.raw_data) detached(out);
    },
  );
}

export function transactionSignature(r) {
  const signed = r.result ?? r;
  const data = signed.transaction ?? signed;
  const sig = data.signature ?? data;
  return Array.isArray(sig) ? sig[0] : sig;
}

export async function preflight(
  params,
  _diffs,
  signal,
  query = (path, body) =>
    readJson("https://api.shasta.trongrid.io/wallet/" + path, body, signal),
) {
  const tx = params.transaction.transaction ?? params.transaction;
  const raw = tx.raw_data;
  if (!Number.isSafeInteger(raw.expiration))
    return unknown("缺少有效的过期时间。");
  if (raw.expiration <= Date.now())
    return blocked("TRON 交易已过期，请重新签名。");
  const contract = raw.contract[0],
    v = contract.parameter.value;
  const owner = { address: v.owner_address };
  const [head, account, resources, fees] = await Promise.all([
    query("getnowblock", {}),
    query("getaccount", owner),
    query("getaccountresource", owner),
    query("getchainparameters", {}),
  ]);
  const { timestamp, number } = head.block_header.raw_data;
  if (timestamp >= raw.expiration)
    return blocked("交易已超过 Shasta 链上时间限制。");
  const height =
    number - ((number - parseInt(raw.ref_block_bytes, 16) + 65536) % 65536);
  const ref = await query("getblockbynum", { num: height });
  if (!ref.blockID) return unknown("无法确认引用区块。");
  if (!account.address)
    return unknown("未查到 Shasta 付款账户，可能尚未激活。");
  if (
    ref.blockID.slice(16, 32).toLowerCase() !== raw.ref_block_hash.toLowerCase()
  )
    return blocked("引用区块已失效。");
  const permission = account.owner_permission;
  if (
    permission &&
    !permission.keys?.some(
      (k) =>
        k.address?.toLowerCase() === v.owner_address.toLowerCase() &&
        k.weight >= permission.threshold,
    )
  )
    return unknown("多签账户需额外核对签名权重。");
  const price = (k) => fees.chainParameter.find((f) => f.key === k)?.value;
  const net = Math.max(
    (resources.NetLimit ?? 0) - (resources.NetUsed ?? 0),
    (resources.freeNetLimit ?? 0) - (resources.freeNetUsed ?? 0),
  );
  // Protobuf raw_data field, one 65-byte signature, and the 64-byte result allowance.
  const rawBytes = tx.raw_data_hex.length / 2;
  const bytes = rawBytes + (rawBytes < 128 ? 2 : 3) + 67 + 64;
  let cost = net >= bytes ? 0 : bytes * price("getTransactionFee");
  const notes = ["引用区块有效，交易未过期。"];
  if (contract.type === "TransferContract") {
    const dest = await query("getaccount", { address: v.to_address });
    if (!dest.address)
      return unknown("接收账户未激活或查询失败，无法确认激活费。");
    cost += v.amount;
  } else if (contract.type === "TriggerSmartContract") {
    const sim = await query("triggerconstantcontract", {
      owner_address: v.owner_address,
      contract_address: v.contract_address,
      function_selector: "transfer(address,uint256)",
      parameter: v.data.slice(8),
    });
    if (
      sim.result?.result === false ||
      sim.constant_result?.[0] === "0".repeat(64)
    )
      return blocked("TRC-20 模拟转账未成功。");
    if (
      !sim.result?.result ||
      BigInt("0x" + sim.constant_result?.[0]) !== 1n ||
      !Number.isFinite(sim.energy_used)
    )
      return unknown("无法确认合约执行结果。");
    const energy = Math.max(
      0,
      (resources.EnergyLimit ?? 0) - (resources.EnergyUsed ?? 0),
    );
    const burn = Math.max(0, sim.energy_used - energy) * price("getEnergyFee");
    if (burn > raw.fee_limit)
      return blocked("模拟消耗的能量费用超过交易费用上限。");
    cost += burn;
    notes.push("TRC-20 转账模拟通过。");
  } else return unknown("无法识别交易类型。");
  if (
    !Number.isSafeInteger(cost) ||
    cost < 0 ||
    !Number.isSafeInteger(account.balance ?? 0)
  )
    return unknown("无法确认资源费用与账户余额。");
  if ((account.balance ?? 0) < cost)
    return blocked("TRX 余额不足以覆盖转账金额及预估资源费用。");
  if (raw.expiration <= Date.now()) return blocked("TRON 交易已过期。");
  return {
    ...ready(...notes, "余额可覆盖金额和预估资源费用。"),
    expires: raw.expiration,
  };
}
