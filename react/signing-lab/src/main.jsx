import React, { useState, useEffect, useRef } from "react";
import { preflight } from "./preflight.js";
import { createRoot } from "react-dom/client";
import { QRCodeSVG } from "qrcode.react";
import {
  chains,
  bitcoinAccounts,
  approved,
  signatureView,
  sign,
  amount,
  check,
} from "./chains";
import {
  wallet,
  pair,
  supportedChains,
  restoreSession,
  notifyChain,
} from "./wallet";
import "./style.css";
import { assetFor, minimum, parseUnits, presets } from "./assets.js";

function Icon({ i }) {
  const paths = [
    <path d="M12 2l6 6-2.5 2.5L12 7l-3.5 3.5L6 8zm0 20-6-6 2.5-2.5L12 17l3.5-3.5L18 16zm-10-10 3-3 3 3-3 3zm14 0 3-3 3 3-3 3zm-7 0 3-3 3 3-3 3z" />,
    <text
      x="5"
      y="19"
      fontSize="20"
      fontWeight="bold"
      transform="rotate(12 12 12)"
    >
      ₿
    </text>,
    <path d="M5 4h16l-3 4H2zm-3 6h16l3 4H5zm3 6h16l-3 4H2z" />,
    <path
      fill="none"
      stroke="white"
      strokeWidth="1.5"
      strokeLinejoin="round"
      d="M3 3l14 3 4 4-11 12zm0 0 10 9 8-2m-4-4-4 6-3 10"
    />,
    <path
      fill="none"
      stroke="white"
      strokeWidth="1.8"
      d="M12 2Q5 11 5 15a7 7 0 1014 0q0-4-7-13zm-3 5q0 4 5 7t2 6"
    />,
  ];
  return (
    <span className="coin" style={{ background: chains[i].color }}>
      <svg width="23" height="23" viewBox="0 0 24 24" fill="white">
        {paths[i]}
      </svg>
    </span>
  );
}
const activeKey = "wtflab.activeSession";
function App() {
  const [index, select] = useState(0),
    [session, setSession] = useState(),
    [qr, setQR] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const seq = useRef(0),
    c = chains[index];
  const available = supportedChains(session);
  const granted = available.includes(c);
  const active = useRef(localStorage.getItem(activeKey));
  function remember(s) {
    active.current = s?.topic ?? "";
    localStorage.setItem(activeKey, active.current);
    setSession(s);
  }
  useEffect(() => {
    let disposed = false,
      cleanup;
    wallet()
      .then((client) => {
        if (disposed) return;
        remember(restoreSession(client.session.getAll(), active.current));
        const changed = ({ topic, params }) => {
          if (active.current !== topic) return;
          setSession((prev) =>
            prev?.topic === topic
              ? { ...prev, namespaces: params.namespaces }
              : prev,
          );
        };
        const removed = ({ topic }) => {
          if (active.current === topic) remember(undefined);
        };
        client.on("session_update", changed);
        client.on("session_delete", removed);
        client.on("session_expire", removed);
        cleanup = () => {
          client.off("session_update", changed);
          client.off("session_delete", removed);
          client.off("session_expire", removed);
        };
      })
      .catch((e) => setError(e.message));
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);
  useEffect(() => {
    if (!granted) return;
    let current = true;
    wallet()
      .then((client) => current && notifyChain(client, session, c))
      .catch(() => {
        if (current) setError("网络通知发送失败。签名请求仍会携带当前链 ID。");
      });
    return () => {
      current = false;
    };
  }, [c, session, granted]);
  async function connect() {
    const ticket = ++seq.current;
    setError("");
    setQR("wait");
    try {
      const client = await wallet();
      const { uri, approval } = await pair(client);
      if (seq.current === ticket) setQR(uri);
      const s = await approval();
      if (ticket !== seq.current) {
        await client.disconnect({
          topic: s.topic,
          reason: { code: 6000, message: "Cancelled" },
        });
        return;
      }
      if (!supportedChains(s).length) {
        await client.disconnect({
          topic: s.topic,
          reason: { code: 6000, message: "Unsupported network" },
        });
        throw Error("钱包未授权任何支持的测试网账户。");
      }
      remember(s);
      if (!approved(s, c).length) select(chains.indexOf(supportedChains(s)[0]));
    } catch (e) {
      if (ticket === seq.current) setError(e.message);
    } finally {
      if (ticket === seq.current) setQR("");
    }
  }
  async function disconnect() {
    try {
      const client = await wallet();
      await client.disconnect({
        topic: session.topic,
        reason: { code: 6000, message: "Disconnected" },
      });
      remember(undefined);
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <>
      <header>
        <div className="wrap bar">
          <div className="brand">
            <img width="36" src="/logo.svg" />
            签名实验室 <small>WalletConnect</small>
          </div>
          <span className="safe">✓　仅签名，不广播</span>
        </div>
      </header>
      <main className="wrap">
        <div className="intro">
          <div>
            <div className="cap">WALLETCONNECT　/　TESTNET</div>
            <h1>多链签名测试</h1>
          </div>
          <p>
            连接一次钱包，即可切换已授权的网络。
            <br />
            浏览器在本地核对签名账户与原始内容。
          </p>
        </div>
        <nav>
          {chains.map((n, i) => (
            <button
              key={n.id}
              disabled={busy}
              className={i === index ? "chosen" : ""}
              onClick={() => {
                select(i);
                setError("");
              }}
            >
              <Icon i={i} />
              <div>
                {n.name}
                <small>{n.net}</small>
              </div>
            </button>
          ))}
        </nav>
        <div className="panel">
          <div className="bar">
            <div>
              <b>
                {c.name} {c.net}
              </b>{" "}
              <span className="status">{session ? "已连接" : "未连接"}</span>
              <code>{c.id}</code>
              {session && (
                <p>
                  {session.peer.metadata.name} · 已授权 {available.length}/
                  {chains.length} 个网络
                </p>
              )}
            </div>
            <button
              disabled={busy}
              className={session ? "secondary" : "primary"}
              onClick={session ? disconnect : connect}
            >
              {session ? "断开连接" : "连接钱包"}
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
        {session && !granted ? (
          <article>
            <h2>
              当前钱包未授权 {c.name} {c.net}
            </h2>
            <p>
              已授权的网络可直接切换。旧版单链连接需要断开后重新扫码一次，在钱包中授权多个网络。
            </p>
          </article>
        ) : (
          <Lab
            key={c.id + session?.topic + JSON.stringify(session?.namespaces)}
            {...{ session, c, busy, setBusy, connect }}
          />
        )}
      </main>
      {qr && (
        <div className="shade">
          <section role="dialog">
            <button
              className="close"
              onClick={() => {
                seq.current++;
                setQR("");
              }}
            >
              ×
            </button>
            <h2>连接多链钱包</h2>
            <p>扫码后一次授权所需的测试网络</p>
            {qr === "wait" ? (
              "正在创建连接…"
            ) : (
              <>
                <QRCodeSVG value={qr} size={265} marginSize={2} />
                <button
                  className="secondary"
                  onClick={async (e) => {
                    const b = e.currentTarget;
                    try {
                      await navigator.clipboard.writeText(qr);
                      b.innerText = "已复制";
                    } catch {
                      b.innerText = "复制失败";
                    }
                  }}
                >
                  复制连接链接
                </button>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
function Lab({ session, c, busy, setBusy, connect }) {
  const btc = c.name === "Bitcoin";
  const [extra, more] = useState([]),
    [lookup, info] = useState("");
  const base = approved(session, c);
  const [protocol, setProtocol] = useState("bip322");
  const [mode, modeSet] = useState(
    base[0]?.address.startsWith("tb1p") ? "p" : "q",
  );
  const accounts = [
    ...base,
    ...extra
      .filter((a) => !base.some((b) => b.address === a))
      .map((address) => ({ ...base[0], address })),
  ].filter((a) => !btc || a.address.startsWith("tb1" + mode));
  async function loadAddresses() {
    setBusy(true);
    info("正在读取钱包地址…");
    try {
      const list = await bitcoinAccounts(await wallet(), session, c);
      more(list);
      info("已读取钱包地址");
    } catch (e) {
      info(e.message);
    } finally {
      setBusy(false);
    }
  }
  const [form, update] = useState({
    kind: "message",
    text: "helloworld",
    to: "",
    amount: minimum(assetFor(c, "native").decimal),
    gasNative: "21000",
    gasToken: "100000",
    token: "",
    asset: "native",
    fee: c.name === "Bitcoin" ? "300" : "100000000",
    account: 0,
  });
  const [result, show] = useState(null),
    [request, preview] = useState(null);
  const { kind, text, to, asset, fee } = form,
    tx = kind === "transaction",
    custom = asset !== "native";
  const selected = assetFor(c, asset);
  const token =
    asset === "token" ? form.token.trim() : selected.contractAddress;
  let units, unitsError;
  try {
    units = parseUnits(form.amount, selected.decimal);
  } catch (e) {
    unitsError = e.message;
  }
  const account = accounts[form.account],
    address = account?.address;
  const method = tx ? c.tx : c.msg,
    supported = account?.methods.includes(method);
  function change(k, v) {
    update({
      ...form,
      [k]: v,
      ...(k === "asset" ? { amount: minimum(assetFor(c, v).decimal) } : {}),
    });
    show(null);
    preview(null);
  }
  const bind = (k) => ({
    value: form[k],
    onChange: (e) => change(k, e.target.value),
  });
  async function run() {
    if (!session) return connect();
    let received;
    setBusy(true);
    preview(null);
    show({ state: "pending", msg: "正在准备签名参数…" });
    try {
      const api = await c.load();
      check(tx || text.length, "请输入消息");
      const op = tx
        ? await api.transaction(address, {
            to: to.trim(),
            token,
            expectedDecimals: asset === "preset" ? selected.decimal : undefined,
            value: parseUnits(form.amount, selected.decimal),
            gas:
              c.name === "BSC"
                ? amount(custom ? form.gasToken : form.gasNative)
                : undefined,
            fee,
            version: session.sessionProperties?.tron_method_version,
          })
        : api.message(address, text, ...(btc ? [protocol] : []));
      preview(op.params);
      show({ state: "pending", msg: "请在钱包中确认签名…" });
      const report = await sign(
        await wallet(),
        session,
        c,
        address,
        kind,
        op,
        extra,
        (data) => {
          received = signatureView(api, kind, data);
          show({ state: "pending", msg: "正在验签…", received });
        },
      );
      show({ state: "success", msg: "验签和内容核对通过", received, report });
    } catch (e) {
      show({
        state: "fail",
        received,
        report: e.report,
        msg:
          e.report?.parameters === false
            ? "请求内容有差异"
            : e.report?.address === false
              ? "签名地址不一致"
              : e.report?.valid === false
                ? "验签未通过"
                : e.report
                  ? "验证信息不足"
                  : "请求未完成",
        detail: e.report
          ? "请核对下方检查结果。未广播。"
          : e.message || String(e),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="columns">
      <article>
        <h2>签名请求</h2>
        <fieldset disabled={busy}>
          {btc && (
            <>
              <label>
                地址模式
                <select
                  value={mode}
                  onChange={(e) => {
                    modeSet(e.target.value);
                    setProtocol("bip322");
                    change("account", 0);
                  }}
                >
                  <option value="q">SegWit · P2WPKH (tb1q)</option>
                  <option value="p">Taproot · P2TR (tb1p)</option>
                </select>
              </label>
              {session && !accounts.length && (
                <>
                  <p>钱包未提供此模式的地址。</p>
                  {base.some((a) =>
                    a.methods.includes("getAccountAddresses"),
                  ) && (
                    <button className="secondary" onClick={loadAddresses}>
                      读取钱包地址
                    </button>
                  )}
                  <p>{lookup}</p>
                </>
              )}
            </>
          )}
          {accounts.length > 0 && (
            <label>
              签名账户
              <select {...bind("account")}>
                {accounts.map((a, i) => (
                  <option key={i} value={i}>
                    {a.address}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="tabs">
            {["message", "transaction"].map((k, i) => (
              <button
                key={k}
                className={kind === k ? "on" : ""}
                onClick={() => change("kind", k)}
              >
                {i ? "交易签名" : "消息签名"}
              </button>
            ))}
          </div>
          {btc && !tx && (
            <label>
              消息签名协议
              <select
                value={protocol}
                onChange={(e) => {
                  setProtocol(e.target.value);
                  show(null);
                  preview(null);
                }}
              >
                <option value="bip322">BIP-322 Simple</option>
                <option value="ecdsa" disabled={mode === "p"}>
                  传统消息签名 · BIP-137 (ECDSA)
                </option>
              </select>
              {mode === "p" && <p>传统消息签名不适用于 Taproot。</p>}
            </label>
          )}
          {!tx ? (
            <label>
              消息内容{" "}
              <small>
                UTF-8 · {new TextEncoder().encode(text).length} bytes
              </small>
              <textarea rows="5" {...bind("text")} />
            </label>
          ) : (
            <>
              <label>
                资产类型
                <select {...bind("asset")}>
                  <option value="native">{c.symbol} · 原生代币</option>
                  {presets[c.name] && (
                    <option value="preset">
                      {presets[c.name].symbol} ·{" "}
                      {c.name === "Solana" ? "Token-2022" : c.token}
                    </option>
                  )}
                  {c.token && (
                    <option value="token">
                      自定义 ·{c.name === "BSC" ? "BEP-20 / ERC-20" : c.token}
                    </option>
                  )}
                </select>
              </label>
              {asset === "preset" && (
                <div className="contract">
                  {c.label}
                  <code>{token}</code>
                </div>
              )}
              {asset === "token" && (
                <label>
                  {c.label}
                  <input {...bind("token")} />
                </label>
              )}
              <label>
                接收地址
                <input placeholder={c.name + " " + c.net} {...bind("to")} />
              </label>
              <label>
                数量 · {selected.symbol}
                {selected.decimal > 0 && <small>精度 {selected.decimal}</small>}
                <input inputMode="decimal" {...bind("amount")} />
                {unitsError ? (
                  <p role="alert">{unitsError}</p>
                ) : (
                  <p className="units">
                    签名数量　{String(units)} {custom ? "代币最小单位" : c.unit}
                  </p>
                )}
              </label>
              {c.name === "BSC" && (
                <label>
                  Gas Limit
                  <input
                    inputMode="numeric"
                    {...bind(custom ? "gasToken" : "gasNative")}
                  />
                </label>
              )}
              {c.name === "Bitcoin" && (
                <p>
                  支持单笔 {mode === "q" ? "P2WPKH" : "P2TR Key Path"}{" "}
                  输入。验签后在浏览器本地 finalize，不广播。1 sat
                  低于常规转账的粉尘阈值。
                </p>
              )}
              {(c.name === "Bitcoin" || (c.name === "TRON" && custom)) && (
                <label>
                  {c.name === "Bitcoin" ? "矿工费 · sat" : "费用上限 · sun"}
                  <input inputMode="numeric" {...bind("fee")} />
                </label>
              )}
            </>
          )}
          {account && !supported && (
            <p role="alert">钱包未授权 {method}，请更换支持该方法的钱包。</p>
          )}
          <button
            className="primary wide"
            disabled={
              !!session &&
              (!supported ||
                (tx && (!to.trim() || unitsError || (custom && !token))) ||
                (!tx && !text))
            }
            onClick={run}
          >
            {busy
              ? "处理中…"
              : !session
                ? "连接钱包"
                : tx
                  ? "请求交易签名"
                  : "请求消息签名"}
          </button>
        </fieldset>
      </article>
      <aside>
        <article>
          <h2>请求参数</h2>
          <div className="row">
            方法<code>{method}</code>
          </div>
          <div className="row">
            格式
            <span>
              {btc
                ? tx
                  ? mode === "q"
                    ? "PSBT · ECDSA · SIGHASH_ALL"
                    : "PSBT · Schnorr · DEFAULT / ALL"
                  : protocol === "ecdsa"
                    ? "BIP-137 · Bitcoin Signed Message"
                    : "BIP-322 Simple · " + (mode === "p" ? "Schnorr" : "ECDSA")
                : tx
                  ? c.format
                  : c.encoding}
            </span>
          </div>
          <div className="row">
            参数
            <span>
              {tx
                ? [
                    "from, to, value, data, nonce, gas, gasPrice, chainId, type, accessList",
                    "account, psbt, signInputs, broadcast: false, autoFinalize: false",
                    "pubkey, transaction",
                    "address, transaction",
                    "account, chain, transaction",
                  ][chains.indexOf(c)]
                : [
                    "[hexMessage, address]",
                    "account, address, message, protocol",
                    "pubkey, message",
                    "address, message",
                    "account, chain, message",
                  ][chains.indexOf(c)]}
            </span>
          </div>
          {request && (
            <details>
              <summary>查看实际参数</summary>
              <pre>{JSON.stringify(request, null, 2)}</pre>
            </details>
          )}
        </article>
        <article>
          <h2>验签结果</h2>
          <div className={"result " + (result?.state || "")}>
            <b>{result?.msg || "等待签名"}</b>
            <p>
              {result?.detail ||
                (result?.state === "success"
                  ? "签名账户与请求内容一致。未广播。"
                  : "签名返回后自动验证。")}
            </p>
          </div>
          {tx && !result?.report && (
            <div className="broadcast pending">
              <div className="bar">
                <b>是否符合广播条件</b>
                <strong>待检查</strong>
              </div>
              <p>收到交易签名后自动预检，不会广播。</p>
            </div>
          )}
          {tx && result?.report && (
            <BroadcastCheck chain={c} params={request} report={result.report} />
          )}
          {result?.report && <Checks report={result.report} tx={tx} />}
          {result?.received && (
            <ResponseView received={result.received} tx={tx} chain={c.name} />
          )}
        </article>
      </aside>
    </div>
  );
}
function BroadcastCheck({ chain, params, report }) {
  const [run, retry] = useState(0);
  const [result, set] = useState(null);
  useEffect(() => {
    let active = true,
      expiry;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      active = false;
      set({ status: "unknown", reasons: ["节点查询超时，请重新检查。"] });
    }, 12000);
    set(null);
    preflight(chain, params, report, controller.signal).then((value) => {
      if (!active) return;
      clearTimeout(timeout);
      const now = Date.now();
      set({ ...value, at: new Date(now).toLocaleTimeString() });
      if (value.status === "ready") {
        const ttl = Math.min(30000, (value.expires ?? Infinity) - now);
        expiry = setTimeout(
          () =>
            set({
              status: "unknown",
              reasons: ["检查结果已过期，请重新检查链上状态。"],
            }),
          Math.max(0, ttl),
        );
      }
    });
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(expiry);
    };
  }, [chain, params, report, run]);
  const status = result?.status ?? "pending";
  return (
    <div className={"broadcast " + status} aria-live="polite">
      <div className="bar">
        <b>是否符合广播条件</b>
        <strong>
          {
            {
              ready: "符合",
              blocked: "不符合",
              unknown: "无法确认",
              pending: "检查中…",
            }[status]
          }
        </strong>
      </div>
      {report.bitcoin && (
        <div className="btc-summary">
          <b>{report.bitcoin.mode} · 本地 finalize 已完成</b>
          <p>
            最终大小 {report.bitcoin.vsize} vB · 矿工费 {report.bitcoin.fee} sat
            · {(report.bitcoin.fee / report.bitcoin.vsize).toFixed(2)} sat/vB
          </p>
          <small>本地计算的交易 ID（未广播）</small>
          <code>{report.bitcoin.txid}</code>
        </div>
      )}
      {result?.reasons.map((reason, i) => (
        <p key={i}>{reason}</p>
      ))}
      <div className="bar">
        <small>{result?.at} 仅预检，未广播，不保证上链成功。</small>
        {result && <button onClick={() => retry(run + 1)}>重新检查</button>}
      </div>
    </div>
  );
}
const labels = {
  type: "交易类型",
  chainId: "链 ID",
  nonce: "Nonce",
  gasPrice: "Gas 单价（wei）",
  gasLimit: "Gas 上限",
  value: "原生数量（wei）",
  to: "接收地址 / 合约",
  data: "调用数据",
  recentBlockhash: "近期区块哈希",
  feePayer: "手续费账户",
  timestamp: "时间戳",
  expiration: "过期时间",
  fee_limit: "费用上限（sun）",
};
function Checks({ report, tx }) {
  const { valid, address, parameters, expected, actual, note, diffs } = report;
  const checks = [
    ["签名有效性", valid, "有效", "未通过"],
    ["签名地址", address, "一致", "不一致"],
    [tx ? "交易参数" : "消息内容", parameters, "一致", "不一致"],
  ];
  return (
    <div className="checks">
      {checks.map(([title, status, yes, no]) => (
        <div className="row" key={title}>
          {title}
          <strong
            className={
              status === null ? "unknown" : status ? "pass" : "mismatch"
            }
          >
            {status === null ? "无法确认" : status ? yes : no}
          </strong>
        </div>
      ))}
      <div className="addresses">
        预期地址<code>{expected}</code>验签得出的地址
        <code>{actual || "无法确认"}</code>
      </div>
      {note && <p>{note}</p>}
      {diffs.length > 0 && (
        <div className="differences">
          <h3>参数差异 · {diffs.length} 项</h3>
          {diffs.map(({ field, expected, actual }, i) => (
            <div className="difference" key={i}>
              <b>
                {labels[field] ? labels[field] + " · " : ""}
                {field}
              </b>
              <div>
                请求值<code>{expected}</code>
              </div>
              <div>
                返回值<code>{actual}</code>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function CopyValue({ value, title }) {
  const [label, setLabel] = useState("复制");
  return (
    <div className="signature">
      <div className="bar">
        <b>{title}</b>
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setLabel("已复制");
            } catch {
              setLabel("请手动复制");
            }
          }}
        >
          {label}
        </button>
      </div>
      <pre dir="ltr">{value}</pre>
    </div>
  );
}
function ResponseView({ received, tx, chain }) {
  const { raw, signature } = received;
  const format = tx
    ? {
        BSC: "r + s + v · Hex（v 已标准化）",
        Bitcoin: "PSBT 输入 0 · Hex",
        Solana: "Base58",
        TRON: "Hex",
        Sui: "Base64",
      }[chain]
    : "";
  return (
    <>
      {tx && <p className="warning">已签交易可能被他人广播，请勿分享。</p>}
      {signature ? (
        <CopyValue
          title={format ? "签名 · " + format : "钱包返回的签名"}
          value={signature}
        />
      ) : (
        <p>未能提取签名，请核对原始返回值。</p>
      )}
      {raw !== signature && raw !== undefined && (
        <details open={!signature}>
          <summary>钱包原始返回值</summary>
          <CopyValue title="原文" value={raw} />
        </details>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
