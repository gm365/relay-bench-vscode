// 本机直连传输层：undici fetch + Agent / ProxyAgent，给引擎当 fetchImpl 用。
// - 不跟随跳转：x-api-key 等自定义头在跨域跳转时不会被剥离，跟随会把 Key 送给第三方
// - 超时：连接 / 等响应头 / 流式空闲分别计时，报出可读原因（引擎把 TypeError 当 CORS，这里统一改写）
// - 中止：保留 AbortError，引擎据此标记「已取消」
import { Agent, ProxyAgent, Response, fetch as undiciFetch, type Dispatcher } from "undici";
import type { ProxyDecision } from "./proxy.ts";
import { checkTarget } from "./url.ts";

export interface TransportOptions {
  decide: (url: URL) => ProxyDecision;
  strictSSL?: boolean;
  allowInsecureHttp?: boolean;
  connectTimeoutMs?: number;
  headersTimeoutMs?: number;
  bodyTimeoutMs?: number;
  onChunk?: (bytes: number) => void;
}

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export class TransportError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "TransportError";
    this.code = code;
  }
}

const CODE_TEXT: Record<string, string> = {
  ENOTFOUND: "域名解析失败",
  EAI_AGAIN: "域名解析失败（DNS 暂时不可用）",
  ECONNREFUSED: "连接被拒绝",
  ECONNRESET: "连接被重置",
  EPIPE: "连接被断开",
  ETIMEDOUT: "连接超时",
  EHOSTUNREACH: "主机不可达",
  ENETUNREACH: "网络不可达",
  UND_ERR_CONNECT_TIMEOUT: "连接超时",
  UND_ERR_HEADERS_TIMEOUT: "等待响应超时",
  UND_ERR_BODY_TIMEOUT: "流式响应长时间无数据",
  UND_ERR_SOCKET: "连接被对端关闭",
  UND_ERR_ABORTED: "请求被中止",
  CERT_HAS_EXPIRED: "TLS 证书已过期",
  DEPTH_ZERO_SELF_SIGNED_CERT: "TLS 自签名证书",
  SELF_SIGNED_CERT_IN_CHAIN: "TLS 证书链含自签名证书",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "TLS 证书校验失败",
  ERR_TLS_CERT_ALTNAME_INVALID: "TLS 证书与域名不匹配",
};

function rootCause(err: unknown): { code: string; message: string } {
  let cur: any = err;
  for (let i = 0; i < 5 && cur?.cause; i++) cur = cur.cause;
  return { code: String(cur?.code || ""), message: String(cur?.message || err || "") };
}

/** 把 undici / Node 网络错误改写成可读的 TransportError；中止保持原样 */
export function describeNetworkError(err: unknown, viaProxy: boolean): Error {
  if ((err as any)?.name === "AbortError" || err instanceof TransportError) return err as Error;
  const { code, message } = rootCause(err);
  if (viaProxy && (/proxy|tunnel/i.test(message) || code === "ECONNREFUSED")) {
    return new TransportError(`代理连接失败（${message.slice(0, 80)}）`, "PROXY");
  }
  const text = CODE_TEXT[code];
  return new TransportError(text ? `${text}（${code}）` : `网络错误：${message.slice(0, 100) || "未知"}`, code || "NETWORK");
}

function wrapBody(body: ReadableStream<Uint8Array>, viaProxy: boolean, onChunk?: (n: number) => void) {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) return ctrl.close();
        onChunk?.(value.byteLength);
        ctrl.enqueue(value);
      } catch (err) {
        ctrl.error(describeNetworkError(err, viaProxy));
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

export function createTransport(opts: TransportOptions) {
  const timeouts = {
    connect: { timeout: opts.connectTimeoutMs ?? 15_000, rejectUnauthorized: opts.strictSSL !== false },
    headersTimeout: opts.headersTimeoutMs ?? 90_000,
    bodyTimeout: opts.bodyTimeoutMs ?? 120_000,
  };
  const pool = new Map<string, Dispatcher>();
  const dispatcherFor = (d: ProxyDecision): Dispatcher => {
    const key = d.kind === "proxy" ? d.uri : "direct";
    let hit = pool.get(key);
    if (!hit) {
      hit =
        d.kind === "proxy"
          ? new ProxyAgent({ uri: d.uri, requestTls: timeouts.connect, proxyTls: { timeout: timeouts.connect.timeout }, headersTimeout: timeouts.headersTimeout, bodyTimeout: timeouts.bodyTimeout })
          : new Agent(timeouts);
      pool.set(key, hit);
    }
    return hit;
  };

  async function fetchImpl(input: string, init: FetchInit = {}): Promise<Response> {
    const target = checkTarget(input, { allowInsecureHttp: opts.allowInsecureHttp });
    if (!target.ok) throw new TransportError(target.error, "BAD_URL");
    const decision = opts.decide(target.url);
    if (decision.kind === "unsupported") {
      throw new TransportError(`不支持的代理 ${decision.display}（来自 ${decision.source}），请改用 HTTP 代理端口或切换为直连`, "PROXY_UNSUPPORTED");
    }
    const viaProxy = decision.kind === "proxy";
    let resp;
    try {
      resp = await undiciFetch(target.url, {
        method: init.method || "GET",
        headers: init.headers,
        body: init.body,
        signal: init.signal,
        redirect: "manual",
        dispatcher: dispatcherFor(decision),
      });
    } catch (err) {
      throw describeNetworkError(err, viaProxy);
    }
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location") || "";
      let where = "";
      try {
        where = loc ? new URL(loc, target.url).host : "";
      } catch {
        /* ignore */
      }
      await resp.body?.cancel().catch(() => {});
      throw new TransportError(`目标返回 ${resp.status} 跳转${where ? `到 ${where}` : ""}，为防 Key 泄露不自动跟随，请直接填写最终地址`, "REDIRECT");
    }
    if (!resp.body) return resp as unknown as Response;
    return new Response(wrapBody(resp.body as ReadableStream<Uint8Array>, viaProxy, opts.onChunk), {
      status: resp.status,
      statusText: resp.statusText,
      headers: resp.headers,
    });
  }

  return {
    fetch: fetchImpl,
    async close() {
      await Promise.allSettled([...pool.values()].map((d) => d.close()));
      pool.clear();
    },
  };
}
