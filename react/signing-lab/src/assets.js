import { amount, check } from "./chains.js";
export const presets = {
  BSC: {
    symbol: "DOGP",
    decimal: 18,
    contractAddress: "0xfb4672665E43fc1Ed7deBf759C35Ec8219514628",
  },
  TRON: {
    symbol: "TGAP",
    decimal: 18,
    contractAddress: "TWtRiR5baWd3XvXLdxoVmZFi9hg96MvpZ9",
  },
  Sui: {
    symbol: "USDC",
    decimal: 6,
    contractAddress:
      "0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC",
  },
  Solana: {
    symbol: "PYUSD",
    decimal: 6,
    contractAddress: "CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM",
  },
};
const decimals = { BNB: 18, TRX: 6, BTC: 8, SUI: 9, SOL: 9 };
export function assetFor(c, choice) {
  if (choice === "native")
    return {
      symbol: c.symbol,
      decimal: decimals[c.symbol],
      contractAddress: "",
    };
  if (choice === "preset" && presets[c.name]) return presets[c.name];
  if (choice === "token" && c.token) return { decimal: 0, symbol: "最小单位" };
  throw Error("资产未配置");
}
export function defaultAmount(c, choice) {
  if (c.name === "Bitcoin" && choice === "native") return "0.00001000";
  return minimum(assetFor(c, choice).decimal);
}
export function minimum(decimal) {
  return decimal ? "0." + "0".repeat(decimal - 1) + "1" : "1";
}
export function parseUnits(text, decimal) {
  if (!decimal) return amount(text);
  check(/^\d+(\.\d+)?$/.test(text), "请输入正数，不支持科学计数法");
  const [whole, fraction = ""] = text.split(".");
  check(fraction.length <= decimal, "最多允许 " + decimal + " 位小数");
  const n = BigInt(whole + fraction.padEnd(decimal, "0"));
  check(n > 0n, "数量必须大于 0");
  return n;
}
