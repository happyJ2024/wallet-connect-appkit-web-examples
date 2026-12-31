// Only unsigned request data is passed to public nodes. Wallet responses stay local.
export const ready = (...reasons) => ({ status: "ready", reasons });
export const blocked = (...reasons) => ({ status: "blocked", reasons });
export const unknown = (...reasons) => ({ status: "unknown", reasons });
export async function readJson(url, body, signal) {
  const response = await fetch(url, {
    signal,
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) throw Error("节点 HTTP " + response.status);
  return response.json();
}
export async function rpc(url, method, params, signal) {
  const data = await readJson(
    url,
    { jsonrpc: "2.0", id: 1, method, params },
    signal,
  );
  if (data.error) throw Error(data.error.message || "RPC 查询失败");
  if (data.result == null) throw Error("节点没有返回有效结果");
  return data.result;
}
export async function preflight(chain, params, report, signal) {
  if (report.valid === false || report.address === false)
    return blocked(
      report.valid === false
        ? "签名未通过验证。"
        : "签名地址不是当前选中的账户。",
    );
  if (
    report.valid !== true ||
    report.address !== true ||
    report.parameters == null
  )
    return unknown("无法确认签名、账户或交易内容。");
  const gasOnly =
    chain.name === "BSC" &&
    report.diffs.length > 0 &&
    report.diffs.every((d) => ["gasPrice", "gasLimit"].includes(d.field));
  if (!report.parameters && !gasOnly)
    return blocked("钱包返回的交易与授权请求不符，请先核对参数差异。");
  try {
    const api = await chain.load();
    return await api.preflight(
      chain.name === "Bitcoin" ? report : params,
      report.diffs,
      signal,
    );
  } catch (e) {
    return unknown("节点检查未完成：" + String(e.message || e).slice(0, 180));
  }
}
