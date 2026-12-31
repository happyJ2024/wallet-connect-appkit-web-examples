// null means that the response did not supply enough evidence.
export function report(expected) {
  return {
    expected,
    actual: null,
    valid: null,
    address: null,
    parameters: null,
    diffs: [],
    note: "",
  };
}
export function signer(out, address) {
  out.actual = address;
  out.address = out.expected === address;
}
function display(x) {
  if (typeof x === "bigint") return String(x);
  if (x === undefined) return "未提供";
  return typeof x === "string"
    ? x
    : JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
}
export function compare(out, expected, actual, path = "") {
  if (out.parameters === null) out.parameters = true;
  if (expected === actual) return;
  if (
    expected &&
    actual &&
    typeof expected === "object" &&
    typeof actual === "object" &&
    Array.isArray(expected) === Array.isArray(actual)
  ) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const k of keys)
      compare(
        out,
        expected[k],
        actual[k],
        Array.isArray(expected)
          ? path + "[" + k + "]"
          : path
            ? path + "." + k
            : k,
      );
    return;
  }
  out.parameters = false;
  out.diffs.push({
    field: path,
    expected: display(expected),
    actual: display(actual),
  });
}
export function matches(out) {
  return out.valid === true && out.address === true && out.parameters === true;
}
export function detached(out) {
  if (out.parameters !== false)
    out.parameters = out.valid && out.address ? true : null;
  out.note = "钱包仅返回签名，按请求原文验签。无法从签名还原其他内容。";
}
export function operation(params, from, inspect) {
  async function analyze(response) {
    const out = report(from);
    try {
      await inspect(out, response);
    } catch (e) {
      if (out.valid === null) out.valid = false;
      else if (out.parameters !== false) out.parameters = null;
      out.note = "无法完成解析或验证：" + (e.message || String(e));
    }
    return out;
  }
  return { params, analyze, verify: async (r) => matches(await analyze(r)) };
}
