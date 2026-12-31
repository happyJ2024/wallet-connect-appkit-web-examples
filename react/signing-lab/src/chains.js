import { matches } from "./verification.js";
export const chains = [
  [
    "BSC",
    "Testnet",
    "eip155:97",
    "BNB",
    "BEP-20",
    "personal_sign",
    "eth_signTransaction",
    "EIP-191 · UTF-8 → Hex",
    "Type 1 · EIP-2930 · Nonce / Gas Price / Gas Limit",
    "代币合约地址",
    "wei",
    "#edac03",
    () => import("./evm.js"),
  ],
  [
    "Bitcoin",
    "Testnet4",
    // ColorWallet uses this legacy session ID for its Testnet4 accounts.
    "bip122:000000000933ea01ad0ee984209779ba",
    "BTC",
    null,
    "signMessage",
    "signPsbt",
    "Bitcoin Signed Message · ECDSA",
    "PSBT · P2WPKH / P2TR · 本地 finalize",
    "",
    "sat",
    "#fa8f23",
    () => import("./btc.js"),
  ],
  [
    "Solana",
    "Devnet",
    "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    "SOL",
    "SPL Token",
    "solana_signMessage",
    "solana_signTransaction",
    "Ed25519 · UTF-8 → Base58",
    "Legacy · recentBlockhash / feePayer / Base64",
    "Mint 地址",
    "lamport",
    "#8754e8",
    () => import("./sol.js"),
  ],
  [
    "TRON",
    "Shasta",
    "tron:0x94a9059e",
    "TRX",
    "TRC-20",
    "tron_signMessage",
    null,
    "TIP-191 · signMessageV2",
    "Protobuf · ref_block / expiration / txID",
    "TRC-20 合约地址",
    "sun",
    "#e94b50",
    () => import("./tron.js"),
  ],
  [
    "Sui",
    "Testnet",
    "sui:testnet",
    "SUI",
    "Coin<T>",
    "sui_signPersonalMessage",
    "sui_signTransaction",
    "PersonalMessage Intent · Base64",
    "BCS · TransactionData / Gas / Coin 对象",
    "完整 Coin Type（0x…::模块::类型）",
    "MIST",
    "#399fea",
    () => import("./sui.js"),
  ],
].map(
  ([
    name,
    net,
    id,
    symbol,
    token,
    msg,
    tx,
    encoding,
    format,
    label,
    unit,
    color,
    load,
  ]) => ({
    name,
    net,
    id,
    symbol,
    token,
    msg,
    tx,
    encoding,
    format,
    label,
    unit,
    color,
    load,
  }),
);
export function amount(input) {
  if (!/^[1-9]\d*$/.test(input))
    throw Error("请输入正整数，单位为资产的最小单位");
  return BigInt(input);
}
export function check(ok, message = "签名无效，或签名账户、内容与请求不一致") {
  if (!ok) throw Error(message);
}
export function approved(session, c) {
  return Object.entries(session?.namespaces ?? {}).flatMap(([k, v]) =>
    k === c.id || k === c.id.split(":")[0]
      ? v.accounts
          .filter((a) => a.startsWith(c.id + ":"))
          .map((a) => ({
            address: a.slice(c.id.length + 1),
            methods: v.methods,
          }))
      : [],
  );
}
export async function bitcoinAccounts(client, session, c) {
  const accounts = approved(session, c);
  if (
    c.name !== "Bitcoin" ||
    !accounts.some((a) => a.methods.includes("getAccountAddresses"))
  )
    return [];
  const data = await client.request({
    topic: session.topic,
    chainId: c.id,
    request: {
      method: "getAccountAddresses",
      params: { intentions: ["payment", "ordinal"] },
    },
  });
  return (data.addresses ?? data)
    .map((a) => a.address)
    .filter((a) => /^tb1(q.{38}|p.{58})$/.test(a));
}
export async function sign(
  client,
  session,
  c,
  address,
  kind,
  operation,
  extra = [],
  onReceived,
) {
  const method = kind === "message" ? c.msg : c.tx;
  check(method, c.name + " " + c.net + " 仅支持消息签名");
  check(
    approved(session, c).some(
      (a) =>
        (a.address === address ||
          (c.name === "Bitcoin" && extra.includes(address))) &&
        a.methods.includes(method),
    ),
    "钱包未授权此签名方法",
  );
  const result = await client.request({
    topic: session.topic,
    chainId: c.id,
    request: { method, params: operation.params },
  });
  onReceived?.(result);

  const report = await operation.analyze(result);
  if (!matches(report))
    throw Object.assign(new Error("未通过全部检查"), { report });
  return report;
}

// Preserve the original RPC response even when decoding or verification fails.
export function signatureView(api, kind, data) {
  const raw = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  let value;
  try {
    value =
      kind === "transaction" && api.transactionSignature
        ? api.transactionSignature(data)
        : (data?.signature ?? data?.result ?? data);
  } catch {
    // The raw wallet response is still available for inspection.
  }
  return { raw, signature: typeof value === "string" ? value : undefined };
}
