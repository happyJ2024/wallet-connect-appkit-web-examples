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
