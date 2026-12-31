import { TronWeb, Trx, utils } from "tronweb";
import { check } from "./chains.js";
export function message(from, text) {
  return {
    params: { address: from, message: text },
    verify: async (r) =>
      (await Trx.verifyMessageV2(text, r.signature ?? r.result ?? r)) === from,
  };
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
  return {
    params: {
      address: from,
      transaction: version === "v1" ? tx : { transaction: tx },
    },
    verify: (r) => {
      const signed = r.result ?? r;
      const data = signed.transaction ?? signed;
      if (
        data.raw_data &&
        (!utils.transaction.txCheck(data) || data.txID !== id)
      )
        return false;
      const sig = data.signature ?? data;
      if (Array.isArray(sig) && sig.length !== 1) return false;
      return (
        TronWeb.address.fromHex(
          utils.crypto.ecRecover(id, Array.isArray(sig) ? sig[0] : sig),
        ) === from
      );
    },
  };
}

export function transactionSignature(r) {
  const signed = r.result ?? r;
  const data = signed.transaction ?? signed;
  const sig = data.signature ?? data;
  return Array.isArray(sig) ? sig[0] : sig;
}
