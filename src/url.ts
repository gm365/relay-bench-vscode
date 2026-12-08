// 目标地址校验：只允许 http(s)，拒绝内嵌账号密码；公网地址默认只允许 https，避免 Key 明文上路。

export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "::1" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export type TargetCheck = { ok: true; url: URL } | { ok: false; error: string };

export function checkTarget(raw: string, { allowInsecureHttp = false } = {}): TargetCheck {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "API 地址格式无效" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "只支持 http / https 地址" };
  if (!u.hostname) return { ok: false, error: "API 地址缺少主机名" };
  if (u.username || u.password) return { ok: false, error: "API 地址里不要内嵌账号密码，请把 Key 填到 Key 输入框" };
  if (u.protocol === "http:" && !allowInsecureHttp && !isLocalHost(u.hostname)) {
    return { ok: false, error: "公网地址使用明文 http 会暴露 Key；请改用 https，或在设置里开启 relaybench.allowInsecureHttp" };
  }
  return { ok: true, url: u };
}

/** 展示与存储用的干净地址：去掉账号密码、查询串和锚点 */
export function cleanBaseForDisplay(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return `${u.protocol}//${u.host}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}
