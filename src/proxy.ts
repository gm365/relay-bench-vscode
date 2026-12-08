// 决定访问某个主机时走哪条网络路径（纯函数，便于单测）。
// 优先级：VS Code `http.proxy` > https_proxy / HTTPS_PROXY > http_proxy / HTTP_PROXY；
// NO_PROXY 与 VS Code `http.noProxy` 命中时直连。SOCKS 代理 undici 不支持，明确报错而不是悄悄直连。

export type ProxyMode = "system" | "direct";

export interface ProxyInputs {
  mode: ProxyMode;
  setting?: string;
  settingNoProxy?: string[];
  env?: Record<string, string | undefined>;
}

export interface ProxyDecision {
  kind: "direct" | "proxy" | "unsupported";
  /** 完整代理地址（可能含账号密码），只交给 undici，不展示、不发给 Webview */
  uri: string;
  /** 去掉账号密码的展示值 */
  display: string;
  source: string;
  bypassed: boolean;
}

const ENV_KEYS = { https: ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"], http: ["http_proxy", "HTTP_PROXY"] };
const NO_PROXY_KEYS = ["no_proxy", "NO_PROXY"];

export function noProxyMatches(rules: string[], host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return rules
    .flatMap((r) => String(r || "").split(/[\s,]+/))
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean)
    .some((rule) => {
      if (rule === "*") return true;
      const bare = rule.replace(/^\*?\./, "").replace(/:\d+$/, "");
      return h === bare || h.endsWith(`.${bare}`);
    });
}

function displayOf(raw: string): { uri: string; display: string; scheme: string } | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
    const scheme = u.protocol.replace(/:$/, "").toLowerCase();
    return { uri: u.href, display: `${scheme}://${u.hostname}${u.port ? `:${u.port}` : ""}`, scheme };
  } catch {
    return null;
  }
}

export function resolveProxy(inputs: ProxyInputs, target: URL | string): ProxyDecision {
  const direct = (bypassed = false, source = ""): ProxyDecision => ({ kind: "direct", uri: "", display: "直连", source, bypassed });
  if (inputs.mode === "direct") return direct(false, "setting");
  const url = typeof target === "string" ? new URL(target) : target;
  const env = inputs.env || {};
  const keys = url.protocol === "http:" ? ENV_KEYS.http : ENV_KEYS.https;
  let raw = String(inputs.setting || "").trim();
  let source = raw ? "http.proxy" : "";
  if (!raw) {
    const key = keys.find((k) => String(env[k] || "").trim());
    raw = key ? String(env[key]).trim() : "";
    source = key || "";
  }
  if (!raw) return direct();
  const noProxy = [...(inputs.settingNoProxy || []), ...NO_PROXY_KEYS.map((k) => String(env[k] || ""))];
  if (noProxyMatches(noProxy, url.hostname)) return direct(true, source);
  const parsed = displayOf(raw);
  if (!parsed) return { kind: "unsupported", uri: "", display: "无法解析", source, bypassed: false };
  if (parsed.scheme !== "http" && parsed.scheme !== "https") {
    return { kind: "unsupported", uri: "", display: parsed.display, source, bypassed: false };
  }
  return { kind: "proxy", uri: parsed.uri, display: parsed.display, source, bypassed: false };
}
