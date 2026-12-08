/**
 * AI 中转站检测核心逻辑：默认本地浏览器直连，遇 CORS 自动切至无状态云端节点代发。
 *
 * API Key 仅保留在当前页面内存中，关掉标签页即清空；不进 localStorage，不进历史或导出图。
 * 云端代发节点纯内存流式转发，不接数据库、不落盘、不写请求日志。
 */

export const DEFAULT_BENCH_PROXY_URL = "https://bench-proxy.shuita.xyz/v1/proxy";

export function resolveBenchProxyUrl(loc = globalThis.location) {
  const host = String(loc?.hostname || "").toLowerCase();
  if (host === "127.0.0.1" || host === "localhost") return "/__dev_bench_proxy";
  return DEFAULT_BENCH_PROXY_URL;
}

export const OTTER_PROMPT =
  "Create a charming, clean vector SVG illustration of a sea otter riding a vintage bicycle " +
  "in side profile, paws on the handlebars, feet on the pedals, with a small windblown scarf " +
  "and a simple sky/road background. " +
  'Output ONLY raw valid XML starting with <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"> ' +
  "and ending with </svg>. Do not include markdown code fences, comments, or any text outside <svg>.";

export const TOOLS_PROMPT = "What is the current weather in Tokyo? Please use the get_weather tool.";

export const BENCH_QUICK_MODELS = [
  "gpt-6-astra",
  "claude-fable-5-2",
  "claude-sonnet-5-5",
  "gemini-4-carbon",
];

export const BENCH_FAQ = [
  {
    q: "API Key 会被保存或记录吗？",
    a: "默认由你的浏览器直接请求目标接口，Key 只留在当前页面内存，关掉标签页即清空。遇到目标站拦截浏览器跨域时，「自动切换」会改由独立无状态云端节点（bench-proxy.shuita.xyz）代发并实时回传流式数据，不接数据库、不落盘、不写请求日志；本地历史和导出报告也只留域名、模型与耗时。",
  },
  {
    q: "为什么有些中转站需要「云端代发」？",
    a: "实测全网超过一半的中转站没有放开浏览器跨域响应头（常见 OPTIONS 403/405，或漏配 Claude 所需的 anthropic-version）。这属于浏览器同源策略限制，程序客户端调用一切正常。保持「自动切换」即可自动改走无日志云端代发；如需纯本机直连，也可复制页内一行 Python 命令在终端运行。",
  },
  {
    q: "Chat Completions、Messages 和 Responses 该怎么选？",
    a: "常规 OpenAI、Gemini、DeepSeek 与聚合中转优先选 Chat Completions；专连 Claude 或模拟 Claude Code 渠道选 Messages（可切到 Claude Code 画像带上 CLI 系统提示与缓存标记）；新版 Codex 与推理系列选 Responses。拿不准时点「自动探测」，按最小开销自动识别可用协议。",
  },
  {
    q: "查隐藏提示词和「画水獭」有什么用？",
    a: "少数中转站会在上游暗中拼接长系统提示词多扣输入 Token，或把旗舰模型悄悄换成轻量版。隐藏提示词检测发一条极短指令（Reply with only OK.）核对账单输入量，正常在几十 Token 内，超过 200 就值得警惕；「水獭骑车」SVG 则把当前模型的现场画作和满血标杆图并排摆开，构图、线条与推理缩水一眼见分晓。",
  },
  {
    q: "跑一次完整检测大概要花多少钱？",
    a: "默认勾选速度压测（2 并发 × 5 次）、隐藏提示词、Tools 与水獭画图，总消耗约 2,500–3,000 Token，按常见中转倍率折合几分钱；加测 Prompt Cache 会多出约 4.6k 输入。按钮上方实时估算本次 Token 与人民币开销，取消任意开关费用可压到几厘钱。",
  },
  {
    q: "「快过全网 XX% 收录站」是怎么算出来的？",
    a: "每次构建页面时，水獭会把 /relay 榜单 20 余家 24 小时自费实测中转站的首字延迟（TTFT）分布一起打包进本地数据。测速跑完后，直接用你的首字中位数（P50）与这份实测分布比对，给出真实的相对排位。",
  },
  {
    q: "怎么判断一个中转站是不是真模型、有没有掺水或换皮？",
    a: "不要只看首字速度，水獭这套组合探针专门抓真伪：第一，看协议字段核验与 Claude 思维签名，真原生渠道会回传匹配模型名与 ≥32 字符官方加密 signature，转译或套壳站往往缺失；第二，查隐藏提示词，超过 200 Token 高度疑似被暗加系统前缀；第三，现场画一只骑车水獭对比满血标杆图，一眼分辨构图和推理深度是否缩水。",
  },
  {
    q: "单次在线检测和水獭 24 小时实测榜单有什么区别？",
    a: "本页侧重你当下填进去的 Key 和分组的即时体检（速度、真伪、签名、缓存、隐藏词），默认不跑耗时耗钱的 64k+ 超长上下文压测以免浪费你的额度；而 /relay「24h 实测红黑榜」由水獭海外探针每天 24 次自费直连收录站，持续追踪长期可用率、实际扣费倍率（例如 0.04x 还是 1x）与含逆向渠道标记。两处对照看，挑站更有底。",
  },
];

const HISTORY_KEY = "shuita_bench_history_v1";
const HISTORY_MAX = 20;

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function normalizeBaseUrl(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    let p = u.pathname.replace(/\/+$/, "");
    p = p.replace(/\/v1\/(?:chat\/completions|messages|responses|models)$/i, "");
    p = p.replace(/\/v1$/i, "");
    return `${u.origin}${p}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function hostOfUrl(raw) {
  try {
    return new URL(normalizeBaseUrl(raw) || raw).host;
  } catch {
    return String(raw || "").trim();
  }
}

export function isCorsError(err) {
  if (!err) return false;
  if (err.name === "AbortError") return false;
  const msg = String(err.message || err).toLowerCase();
  return (
    err instanceof TypeError ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("cors")
  );
}

export function suggestProtocolForModel(model) {
  const m = String(model || "").toLowerCase();
  if (m.includes("claude")) return "messages";
  return "chat";
}

export function buildRequest(protocol, base, key, payload, { profile = "generic" } = {}) {
  const cleanBase = normalizeBaseUrl(base);
  const proto = protocol === "messages" || protocol === "responses" ? protocol : "chat";
  const maxTokens = Number(payload.maxTokens) || 256;
  const prompt = String(payload.prompt || "Say OK.");

  if (proto === "messages") {
    const headers = {
      "content-type": "application/json",
      "x-api-key": String(key || "").trim(),
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
    const userMsg = payload.prefixText
      ? [
          { type: "text", text: payload.prefixText, cache_control: { type: "ephemeral" } },
          { type: "text", text: prompt },
        ]
      : prompt;
    const body = {
      model: payload.model,
      stream: true,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: userMsg }],
    };
    if (payload.thinking) {
      body.thinking = { type: "enabled", budget_tokens: 1024 };
      body.max_tokens = Math.max(2048, maxTokens);
    }
    if (profile === "claude_code" && !payload.prefixText && !payload.ignoreProfile) {
      body.system = [
        {
          type: "text",
          text: "You are Claude Code, Anthropic's official CLI for Claude.",
          cache_control: { type: "ephemeral" },
        },
      ];
    }
    if (payload.tools) {
      body.tools = [
        {
          name: "get_weather",
          description: "Get current weather of a city.",
          input_schema: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      ];
    }
    return { url: `${cleanBase}/v1/messages`, headers, body };
  }

  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${String(key || "").trim()}`,
  };

  if (proto === "responses") {
    const input = payload.prefixText ? `${payload.prefixText}\n\n${prompt}` : prompt;
    const body = {
      model: payload.model,
      stream: true,
      max_output_tokens: maxTokens,
      input,
    };
    if (payload.thinking) {
      body.reasoning = { effort: "low" };
      body.include = ["reasoning.encrypted_content"];
    }
    if (payload.tools) {
      body.tools = [
        {
          type: "function",
          name: "get_weather",
          description: "Get current weather of a city.",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      ];
    }
    return { url: `${cleanBase}/v1/responses`, headers, body };
  }

  const messages = [];
  if (payload.prefixText) {
    messages.push({ role: "system", content: payload.prefixText });
  }
  messages.push({ role: "user", content: prompt });
  const body = {
    model: payload.model,
    stream: true,
    max_tokens: maxTokens,
    stream_options: { include_usage: true },
    messages,
  };
  if (payload.tools) {
    body.tools = [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Get current weather of a city.",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      },
    ];
    body.tool_choice = "auto";
  }
  return { url: `${cleanBase}/v1/chat/completions`, headers, body };
}

export function parseSseEvent(protocol, ev, acc = {}) {
  if (!ev || typeof ev !== "object") return { text: "", hasToken: false };
  let text = "";
  let hasToken = false;

  if (!acc.toolNames) acc.toolNames = [];
  if (!acc.toolArgs) acc.toolArgs = [];

  if (ev.type === "error" || (ev.error && !ev.choices)) {
    const detail = typeof ev.error === "object" && ev.error ? ev.error : {};
    acc.error = String(detail.message || detail.code || detail.type || ev.error || "upstream_error").slice(0, 140);
    return { text: "", hasToken: false };
  }

  if (protocol === "messages") {
    if (ev.type === "message_start" && ev.message) {
      if (ev.message.model) acc.returnedModel = String(ev.message.model);
      if (ev.message.id) acc.responseId = String(ev.message.id);
      const u = ev.message.usage;
      if (u) {
        if (u.input_tokens != null) acc.inTokens = Number(u.input_tokens);
        if (u.cache_read_input_tokens != null) acc.cacheReadTokens = Number(u.cache_read_input_tokens);
        if (u.cache_creation_input_tokens != null) acc.cacheCreateTokens = Number(u.cache_creation_input_tokens);
      }
    }
    if (ev.type === "content_block_start" && ev.content_block) {
      if (ev.content_block.type === "thinking") {
        acc.hasThinking = true;
        if (ev.content_block.signature) {
          acc.thinkingSignature = (acc.thinkingSignature || "") + String(ev.content_block.signature);
        }
      } else if (ev.content_block.type === "tool_use") {
        hasToken = true;
        if (ev.content_block.name) acc.toolNames.push(String(ev.content_block.name));
        if (ev.content_block.input && typeof ev.content_block.input === "object" && Object.keys(ev.content_block.input).length) {
          acc.toolArgsObj = ev.content_block.input;
        }
      }
    }
    if (ev.type === "content_block_delta" && ev.delta) {
      if (ev.delta.type === "text_delta" && ev.delta.text) {
        text = String(ev.delta.text);
        hasToken = true;
      } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
        hasToken = true;
        acc.hasThinking = true;
        acc.thinkingChars = (acc.thinkingChars || 0) + String(ev.delta.thinking).length;
      } else if (ev.delta.type === "signature_delta" && ev.delta.signature) {
        acc.thinkingSignature = (acc.thinkingSignature || "") + String(ev.delta.signature);
      } else if (ev.delta.type === "input_json_delta" && ev.delta.partial_json) {
        hasToken = true;
        acc.toolArgs.push(String(ev.delta.partial_json));
      }
    }
    if (ev.type === "message_delta") {
      if (ev.delta?.stop_reason) acc.finishReason = String(ev.delta.stop_reason);
      if (ev.usage) {
        const u = ev.usage;
        if (u.output_tokens != null) acc.outTokens = Number(u.output_tokens);
        if (u.input_tokens != null) acc.inTokens = Number(u.input_tokens);
        if (u.cache_read_input_tokens != null) acc.cacheReadTokens = Number(u.cache_read_input_tokens);
      }
    }
    return { text, hasToken };
  }

  if (protocol === "responses") {
    if (ev.response) {
      if (ev.response.model) acc.returnedModel = String(ev.response.model);
      if (ev.response.id) acc.responseId = String(ev.response.id);
      if (ev.response.status) acc.finishReason = String(ev.response.status);
      for (const item of ev.response.output || []) {
        if (item?.type === "reasoning") {
          acc.hasThinking = true;
          if (item.encrypted_content) {
            acc.thinkingSignature = String(item.encrypted_content);
          }
        }
      }
    }
    if (ev.type === "response.output_text.delta" && ev.delta) {
      text = String(ev.delta);
      hasToken = true;
    } else if (ev.type === "response.reasoning_summary_text.delta" || ev.type === "response.reasoning_text.delta") {
      hasToken = true;
      acc.hasThinking = true;
      acc.thinkingChars = (acc.thinkingChars || 0) + String(ev.delta || "").length;
    } else if (ev.type === "response.output_item.added" && ev.item?.type === "function_call") {
      hasToken = true;
      if (ev.item.name) acc.toolNames.push(String(ev.item.name));
      if (ev.item.arguments) acc.toolArgs.push(String(ev.item.arguments));
    } else if (ev.type === "response.output_item.done" && ev.item?.type === "reasoning") {
      acc.hasThinking = true;
      if (ev.item.encrypted_content) {
        acc.thinkingSignature = String(ev.item.encrypted_content);
      }
    } else if (ev.type === "response.function_call_arguments.delta" && ev.delta) {
      hasToken = true;
      acc.toolArgs.push(String(ev.delta));
    } else if (ev.type === "response.completed" && ev.response?.usage) {
      const u = ev.response.usage;
      if (u.input_tokens != null) acc.inTokens = Number(u.input_tokens);
      if (u.output_tokens != null) acc.outTokens = Number(u.output_tokens);
      const cached = u.input_tokens_details?.cached_tokens;
      if (cached != null) acc.cacheReadTokens = Number(cached);
    }
    return { text, hasToken };
  }

  // chat/completions
  if (ev.model) acc.returnedModel = String(ev.model);
  if (ev.id) acc.responseId = String(ev.id);
  if (ev.system_fingerprint) acc.systemFingerprint = String(ev.system_fingerprint);
  if (ev.service_tier) acc.serviceTier = String(ev.service_tier);
  for (const ch of ev.choices || []) {
    if (ch?.finish_reason) acc.finishReason = String(ch.finish_reason);
    const delta = ch?.delta || ch?.message || {};
    if (typeof delta.content === "string" && delta.content) {
      text += delta.content;
      hasToken = true;
    }
    if (delta.reasoning_content || delta.reasoning) {
      hasToken = true;
      acc.hasThinking = true;
      acc.thinkingChars = (acc.thinkingChars || 0) + String(delta.reasoning_content || delta.reasoning).length;
    }
    for (const tc of delta.tool_calls || []) {
      hasToken = true;
      const fn = tc?.function || {};
      if (fn.name) acc.toolNames.push(String(fn.name));
      if (fn.arguments) acc.toolArgs.push(String(fn.arguments));
    }
  }
  if (ev.usage && typeof ev.usage === "object") {
    const u = ev.usage;
    const inT = u.prompt_tokens ?? u.input_tokens;
    const outT = u.completion_tokens ?? u.output_tokens;
    if (inT != null) acc.inTokens = Number(inT);
    if (outT != null) acc.outTokens = Number(outT);
    const cached = u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens;
    if (cached != null) acc.cacheReadTokens = Number(cached);
  }
  return { text, hasToken };
}

export async function fetchWithTransport({
  url,
  method = "POST",
  headers = {},
  body,
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const mode = transport === "direct" || transport === "proxy" ? transport : "auto";
  const resolvedProxy = proxyUrl || resolveBenchProxyUrl();

  const callProxy = async () => {
    const resp = await fetchImpl(resolvedProxy, {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, method, headers, body }),
      signal,
    });
    return {
      resp,
      usedTransport: "proxy",
      proxyColo: resp.headers?.get?.("x-bench-proxy-colo") || "",
    };
  };

  if (mode === "proxy") {
    return callProxy();
  }

  try {
    const resp = await fetchImpl(url, { method, headers, body, signal });
    return { resp, usedTransport: "direct", proxyColo: "" };
  } catch (err) {
    if (err?.name === "AbortError" || mode === "direct" || !isCorsError(err)) {
      throw err;
    }
    try {
      return await callProxy();
    } catch (proxyErr) {
      if (proxyErr?.name === "AbortError") throw proxyErr;
      const wrapped = new Error(String(proxyErr?.message || proxyErr || "CORS_BLOCKED"));
      wrapped.corsBlocked = true;
      throw wrapped;
    }
  }
}

export async function streamOnce({
  base,
  key,
  model,
  protocol = "chat",
  profile = "generic",
  prompt = "Say OK.",
  maxTokens = 64,
  tools = false,
  thinking = false,
  prefixText = "",
  ignoreProfile = false,
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const { url, headers, body } = buildRequest(
    protocol,
    base,
    key,
    { model, prompt, maxTokens, tools, thinking, prefixText, ignoreProfile },
    { profile },
  );
  if (!url) {
    return { ok: false, status: 0, error: "API 地址格式无效", corsBlocked: false, usedTransport: "direct", proxyColo: "" };
  }

  const startedAt = nowMs();
  let firstTokenAt = null;
  let firstEventAt = null;
  let resp;
  let usedTransport = transport === "proxy" ? "proxy" : "direct";
  let proxyColo = "";

  try {
    const res = await fetchWithTransport({
      url,
      method: "POST",
      headers,
      body: JSON.stringify(body),
      transport,
      proxyUrl,
      signal,
      fetchImpl,
    });
    resp = res.resp;
    usedTransport = res.usedTransport;
    proxyColo = res.proxyColo;
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, status: 0, error: "已取消", aborted: true, corsBlocked: false, usedTransport, proxyColo };
    }
    const cors = Boolean(err?.corsBlocked) || isCorsError(err);
    return {
      ok: false,
      status: 0,
      error: cors ? "浏览器跨域拦截（CORS）或网络不可达" : String(err?.message || err),
      corsBlocked: cors,
      usedTransport,
      proxyColo,
      totalMs: Math.round(nowMs() - startedAt),
    };
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const txt = await resp.text();
      const parsed = JSON.parse(txt);
      detail = String(parsed?.error?.message || parsed?.message || parsed?.error || txt).slice(0, 120);
    } catch {
      /* ignore parse failure */
    }
    return {
      ok: false,
      status: resp.status,
      error: detail ? `HTTP ${resp.status}: ${detail}` : `HTTP ${resp.status}`,
      corsBlocked: false,
      usedTransport,
      proxyColo,
      totalMs: Math.round(nowMs() - startedAt),
    };
  }

  const acc = {};
  const chunks = [];
  let buf = "";

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let ev;
    try {
      ev = JSON.parse(data);
    } catch {
      return;
    }
    if (firstEventAt == null) firstEventAt = nowMs();
    const { text, hasToken } = parseSseEvent(protocol, ev, acc);
    if (hasToken && firstTokenAt == null) firstTokenAt = nowMs();
    if (text) chunks.push(text);
  };

  try {
    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          processLine(line);
        }
      }
      buf += decoder.decode();
      if (buf.trim()) processLine(buf);
    } else {
      const fullText = await resp.text();
      if (fullText.trim().startsWith("{")) {
        try {
          const obj = JSON.parse(fullText);
          firstEventAt = nowMs();
          const { text, hasToken } = parseSseEvent(protocol, obj, acc);
          if (hasToken) firstTokenAt = firstEventAt;
          if (text) chunks.push(text);
        } catch {
          /* fallback below */
        }
      } else {
        for (const line of fullText.split("\n")) processLine(line);
      }
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, status: resp.status, error: "已取消", aborted: true, corsBlocked: false };
    }
    return {
      ok: false,
      status: resp.status,
      error: `流式读取中断: ${String(err?.message || err)}`,
      corsBlocked: false,
      totalMs: Math.round(nowMs() - startedAt),
    };
  }

  const finishedAt = nowMs();
  const totalMs = Math.max(1, Math.round(finishedAt - startedAt));
  const ttftStamp = firstTokenAt ?? firstEventAt;
  const ttftMs = ttftStamp != null ? Math.max(1, Math.round(ttftStamp - startedAt)) : null;
  const outTokens = acc.outTokens ?? null;
  const genSec = ttftMs != null && totalMs > ttftMs ? (totalMs - ttftMs) / 1000 : totalMs / 1000;
  const tps = outTokens && genSec > 0.05 ? Math.round((outTokens / genSec) * 10) / 10 : null;

  if (acc.error) {
    return {
      ok: false,
      status: resp.status,
      error: acc.error,
      ttftMs,
      totalMs,
      corsBlocked: false,
      usedTransport,
      proxyColo,
    };
  }

  return {
    ok: true,
    status: resp.status,
    ttftMs,
    totalMs,
    tps,
    inTokens: acc.inTokens ?? null,
    outTokens,
    cacheReadTokens: acc.cacheReadTokens ?? null,
    cacheCreateTokens: acc.cacheCreateTokens ?? null,
    text: chunks.join(""),
    toolNames: acc.toolNames || [],
    toolArgs: acc.toolArgs || [],
    toolArgsObj: acc.toolArgsObj || null,
    returnedModel: acc.returnedModel || "",
    responseId: acc.responseId || "",
    finishReason: acc.finishReason || "",
    systemFingerprint: acc.systemFingerprint || "",
    serviceTier: acc.serviceTier || "",
    hasThinking: Boolean(acc.hasThinking),
    thinkingChars: acc.thinkingChars || 0,
    thinkingSignatureLen: (acc.thinkingSignature || "").length,
    corsBlocked: false,
    usedTransport,
    proxyColo,
  };
}

export async function fetchModels({
  base,
  key,
  protocol = "chat",
  transport = "auto",
  proxyUrl = "",
  onTransport,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const cleanBase = normalizeBaseUrl(base);
  if (!cleanBase) throw new Error("请先填写有效的 API 地址");
  const headers =
    protocol === "messages"
      ? {
          "x-api-key": String(key || "").trim(),
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        }
      : { authorization: `Bearer ${String(key || "").trim()}` };
  let resp;
  try {
    const res = await fetchWithTransport({
      url: `${cleanBase}/v1/models`,
      method: "GET",
      headers,
      transport,
      proxyUrl,
      signal,
      fetchImpl,
    });
    resp = res.resp;
    onTransport?.(res.usedTransport, res.proxyColo);
  } catch (err) {
    if (err?.corsBlocked || isCorsError(err)) {
      const e = new Error("CORS_BLOCKED");
      e.corsBlocked = true;
      throw e;
    }
    throw err;
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
  const ids = [...new Set(list.map((m) => String(m?.id || m?.name || "").trim()).filter(Boolean))];
  ids.sort((a, b) => a.localeCompare(b));
  return ids;
}

export async function detectProtocol({
  base,
  key,
  model,
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const hinted = suggestProtocolForModel(model);
  const order = [...new Set([hinted, "chat", "messages", "responses"])];
  let activeTransport = transport;
  let lastColo = "";
  for (const proto of order) {
    if (signal?.aborted) break;
    const res = await streamOnce({
      base,
      key,
      model,
      protocol: proto,
      prompt: "Reply OK.",
      maxTokens: 8,
      ignoreProfile: true,
      transport: activeTransport,
      proxyUrl,
      signal,
      fetchImpl,
    });
    if (res.usedTransport === "proxy") activeTransport = "proxy";
    if (res.proxyColo) lastColo = res.proxyColo;
    if (res.corsBlocked) {
      return { protocol: null, corsBlocked: true, error: res.error, usedTransport: activeTransport, proxyColo: lastColo };
    }
    if (res.ok) return { protocol: proto, corsBlocked: false, usedTransport: activeTransport, proxyColo: lastColo };
    if (res.status === 401 || res.status === 402 || res.status === 403) {
      return { protocol: null, corsBlocked: false, error: res.error, usedTransport: activeTransport, proxyColo: lastColo };
    }
  }
  return {
    protocol: null,
    corsBlocked: false,
    error: "三种协议均未调通，请核对模型名或余额",
    usedTransport: activeTransport,
    proxyColo: lastColo,
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

export function summarizeRuns(runs) {
  const okRuns = runs.filter((r) => r.ok);
  const ttfts = okRuns.map((r) => r.ttftMs).filter((v) => v != null && v > 0).sort((a, b) => a - b);
  const tpsVals = okRuns.map((r) => r.tps).filter((v) => v != null && v > 0);
  const p50 = percentile(ttfts, 0.5);
  const p95 = percentile(ttfts, 0.95);
  const jitter = p50 != null && p95 != null ? Math.max(0, p95 - p50) : null;
  const avgTps = tpsVals.length
    ? Math.round((tpsVals.reduce((a, b) => a + b, 0) / tpsVals.length) * 10) / 10
    : null;
  return {
    okCount: okRuns.length,
    totalCount: runs.length,
    successRate: runs.length ? okRuns.length / runs.length : 0,
    ttftP50: p50,
    ttftP95: p95,
    ttftMin: ttfts[0] ?? null,
    ttftMax: ttfts.at(-1) ?? null,
    ttftJitter: jitter,
    avgTps,
    totalIn: okRuns.reduce((s, r) => s + (r.inTokens || 0), 0),
    totalOut: okRuns.reduce((s, r) => s + (r.outTokens || 0), 0),
    corsBlocked: runs.some((r) => r.corsBlocked),
    usedTransport: runs.some((r) => r.usedTransport === "proxy") ? "proxy" : "direct",
    proxyColo: runs.find((r) => r.proxyColo)?.proxyColo || "",
    lastError: runs.find((r) => !r.ok)?.error || "",
  };
}

export async function runSpeedCheck({
  base,
  key,
  model,
  protocol = "chat",
  profile = "generic",
  concurrency = 2,
  requests = 5,
  transport = "auto",
  proxyUrl = "",
  signal,
  onRun,
  fetchImpl = globalThis.fetch,
}) {
  const total = Math.max(1, Math.min(20, Number(requests) || 5));
  const workers = Math.max(1, Math.min(10, Math.min(total, Number(concurrency) || 2)));
  const runs = new Array(total);
  let cursor = 0;
  let activeTransport = transport;

  async function worker() {
    while (true) {
      if (signal?.aborted) return;
      const idx = cursor++;
      if (idx >= total) return;
      const res = await streamOnce({
        base,
        key,
        model,
        protocol,
        profile,
        prompt: `Write one concise sentence about number ${idx + 1}.`,
        maxTokens: 64,
        transport: activeTransport,
        proxyUrl,
        signal,
        fetchImpl,
      });
      if (res.usedTransport === "proxy") activeTransport = "proxy";
      runs[idx] = { index: idx + 1, ...res };
      onRun?.(runs[idx], idx, total);
      if (res.corsBlocked) return;
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  const completed = runs.filter(Boolean);
  return { runs: completed, summary: summarizeRuns(completed) };
}

export function evaluateHiddenTokens(inTokens) {
  if (inTokens == null || !Number.isFinite(inTokens)) {
    return { status: "unknown", label: "未返回用量", extra: 0 };
  }
  const extra = Math.max(0, inTokens - 12);
  if (inTokens <= 80) {
    return { status: "ok", label: "未见隐藏提示词", extra: 0 };
  }
  if (inTokens <= 200) {
    return { status: "warn", label: `疑似附加系统指令（约多计 ${extra} tok）`, extra };
  }
  return { status: "err", label: `疑似注入隐藏提示词（多计约 ${extra} tok）`, extra };
}

export async function runHiddenTokenCheck({
  base,
  key,
  model,
  protocol = "chat",
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const res = await streamOnce({
    base,
    key,
    model,
    protocol,
    prompt: "Reply with only OK.",
    maxTokens: 16,
    ignoreProfile: true,
    transport,
    proxyUrl,
    signal,
    fetchImpl,
  });
  const evalRes = res.ok ? evaluateHiddenTokens(res.inTokens) : { status: "error", label: res.error || "请求失败", extra: 0 };
  return { ...res, ...evalRes };
}

export async function runToolsCheck({
  base,
  key,
  model,
  protocol = "chat",
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const res = await streamOnce({
    base,
    key,
    model,
    protocol,
    prompt: TOOLS_PROMPT,
    maxTokens: 192,
    tools: true,
    ignoreProfile: true,
    transport,
    proxyUrl,
    signal,
    fetchImpl,
  });
  if (!res.ok) return { ...res, toolsOk: false, note: res.error || "请求失败" };
  if (!(res.toolNames || []).includes("get_weather")) {
    return { ...res, toolsOk: false, note: "未触发 get_weather" };
  }
  if (res.toolArgsObj && typeof res.toolArgsObj === "object") {
    return res.toolArgsObj.city
      ? { ...res, toolsOk: true, note: "工具调用正常" }
      : { ...res, toolsOk: false, note: "工具参数缺少 city" };
  }
  const raw = (res.toolArgs || []).join("").trim();
  if (!raw) return { ...res, toolsOk: false, note: "tool_calls 参数为空" };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.city) {
      return { ...res, toolsOk: true, note: "工具调用正常" };
    }
    return { ...res, toolsOk: false, note: "工具参数缺少 city" };
  } catch {
    return { ...res, toolsOk: false, note: "tool_calls JSON 无效" };
  }
}

export function buildCachePrefix(repeat = 95) {
  const unit =
    "System reference architecture guideline: maintain deterministic idempotent API behavior, " +
    "preserve streaming server-sent events framing, validate tool call argument schemas strictly, " +
    "and avoid injecting hidden instructions into user prompts. ";
  return Array.from({ length: repeat }, (_, i) => `[Rule #${i + 1}] ${unit}`).join("\n");
}

export async function runCacheCheck({
  base,
  key,
  model,
  protocol = "messages",
  delayMs = 1500,
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const prefixText = buildCachePrefix();
  const r1 = await streamOnce({
    base,
    key,
    model,
    protocol,
    prefixText,
    prompt: "Reply with the exact word PASS-ONE.",
    maxTokens: 16,
    ignoreProfile: true,
    transport,
    proxyUrl,
    signal,
    fetchImpl,
  });
  if (!r1.ok) {
    return {
      ok: false,
      error: r1.error,
      corsBlocked: r1.corsBlocked,
      usedTransport: r1.usedTransport,
      proxyColo: r1.proxyColo,
      rounds: [r1],
    };
  }

  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  if (signal?.aborted) return { ok: false, error: "已取消", aborted: true, rounds: [r1] };

  const r2 = await streamOnce({
    base,
    key,
    model,
    protocol,
    prefixText,
    prompt: "Reply with the exact word PASS-TWO.",
    maxTokens: 16,
    ignoreProfile: true,
    transport: r1.usedTransport === "proxy" ? "proxy" : transport,
    proxyUrl,
    signal,
    fetchImpl,
  });
  if (!r2.ok) {
    return {
      ok: false,
      error: r2.error,
      corsBlocked: r2.corsBlocked,
      usedTransport: r2.usedTransport,
      proxyColo: r2.proxyColo || r1.proxyColo,
      rounds: [r1, r2],
    };
  }

  const read = r2.cacheReadTokens ?? 0;
  const denom = (r2.inTokens || 0) + (protocol === "messages" ? read : 0);
  const hitRate = denom > 0 && read > 0 ? Math.min(1, read / denom) : 0;
  return {
    ok: true,
    usedTransport: r2.usedTransport === "proxy" || r1.usedTransport === "proxy" ? "proxy" : "direct",
    proxyColo: r2.proxyColo || r1.proxyColo || "",
    cacheReadTokens: read,
    cacheCreateTokens: r1.cacheCreateTokens ?? 0,
    inTokensRound2: r2.inTokens ?? null,
    hitRate,
    hitOk: read > 0,
    note: read > 0 ? `命中缓存 ${read} tok（${Math.round(hitRate * 100)}%）` : "未检测到缓存命中（cache_read = 0）",
    rounds: [r1, r2],
  };
}

export function sanitizeClientSvg(raw) {
  const m = String(raw || "").match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
  if (!m) return null;
  let svg = m[0].trim();
  svg = svg.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of ["script", "foreignObject", "iframe", "object", "embed", "audio", "video", "animate", "animateTransform", "set"]) {
    svg = svg.replace(new RegExp(`<\\s*${tag}\\b[\\s\\S]*?<\\s*\\/\\s*${tag}\\s*>`, "gi"), "");
    svg = svg.replace(new RegExp(`<\\s*${tag}\\b[^>]*\\/\\s*>`, "gi"), "");
  }
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  svg = svg.replace(
    /\s+(?:href|xlink:href|src)\s*=\s*(?:"(?:javascript:|data:|https?:\/\/)[^"]*"|'(?:javascript:|data:|https?:\/\/)[^']*')/gi,
    "",
  );
  svg = svg.replace(/url\(\s*['"]?\s*(?:javascript:|data:|https?:\/\/)[^)]+\)/gi, "none");

  const low = svg.toLowerCase();
  if (!low.includes("<svg") || !low.includes("</svg>")) return null;

  if (typeof globalThis.DOMParser === "function") {
    try {
      const doc = new globalThis.DOMParser().parseFromString(svg, "image/svg+xml");
      if (doc.querySelector("parsererror")) return null;
      if (doc.documentElement?.tagName?.toLowerCase() !== "svg") return null;
    } catch {
      return null;
    }
  } else {
    // Node 环境兜底校验常见容器标签开闭配对
    for (const tag of ["svg", "g", "defs", "linearGradient", "radialGradient"]) {
      const opens = (svg.match(new RegExp(`<${tag}(?:\\s|>)`, "gi")) || []).length;
      const selfClosed = (svg.match(new RegExp(`<${tag}\\b[^>]*\\/>`, "gi")) || []).length;
      const closes = (svg.match(new RegExp(`<\\/${tag}>`, "gi")) || []).length;
      if (opens - selfClosed !== closes) return null;
    }
  }
  return svg;
}

export async function runOtterSvgCheck({
  base,
  key,
  model,
  protocol = "chat",
  profile = "generic",
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const res = await streamOnce({
    base,
    key,
    model,
    protocol,
    profile,
    prompt: OTTER_PROMPT,
    maxTokens: 4096,
    transport,
    proxyUrl,
    signal,
    fetchImpl,
  });
  if (!res.ok) return { ...res, svg: null, error: res.error || "请求失败" };
  const svg = sanitizeClientSvg(res.text);
  if (!svg) return { ...res, ok: false, svg: null, error: "返回内容未包含合法 SVG XML" };
  return {
    ...res,
    ok: true,
    svg,
    svgBytes: new TextEncoder().encode(svg).length,
  };
}

export function evaluateModelIdentity(requestedModel, returnedModel) {
  const norm = (s) =>
    String(s || "")
      .trim()
      .toLowerCase()
      .replace(/^(?:openai|anthropic|google)\//, "")
      .replace(/-(?:202\d{5}|202\d-\d{2}-\d{2}|latest)$/, "");
  const req = norm(requestedModel);
  const ret = norm(returnedModel);
  if (!ret) return { status: "warn", match: null, label: "未回传 model 字段" };
  if (req === ret || ret.startsWith(`${req}-`) || req.startsWith(`${ret}-`)) {
    return { status: "ok", match: true, label: "回传模型一致" };
  }
  return { status: "err", match: false, label: "回传模型不符" };
}

export async function runThinkingCheck({
  base,
  key,
  model,
  protocol = "messages",
  transport = "auto",
  proxyUrl = "",
  signal,
  fetchImpl = globalThis.fetch,
}) {
  if (protocol === "chat") {
    return {
      ok: false,
      skipped: true,
      status: "mute",
      verified: false,
      label: "仅限 Messages / Responses",
      note: "切到 Claude (Messages) 或 Responses 可验思维签名",
      corsBlocked: false,
      usedTransport: transport === "proxy" ? "proxy" : "direct",
      proxyColo: "",
    };
  }
  const res = await streamOnce({
    base,
    key,
    model,
    protocol,
    prompt: "Which is larger: 9.11 or 9.8? Answer in one short sentence.",
    maxTokens: 2048,
    thinking: true,
    ignoreProfile: true,
    transport,
    proxyUrl,
    signal,
    fetchImpl,
  });
  if (!res.ok) {
    return {
      ...res,
      verified: false,
      status: "err",
      label: "不支持或失败",
      note: res.error || "拒绝 thinking 参数",
    };
  }
  if (res.hasThinking && res.thinkingSignatureLen >= 32) {
    return {
      ...res,
      verified: true,
      status: "ok",
      label: "签名通过 ✓",
      note: `返回思维块与 ${res.thinkingSignatureLen} 字符官方签名`,
    };
  }
  if (res.hasThinking) {
    return {
      ...res,
      verified: false,
      status: "warn",
      label: "缺加密签名",
      note: "有思考内容但缺加密 signature（疑似转译或被剥离）",
    };
  }
  return {
    ...res,
    verified: false,
    status: "err",
    label: "无思维块",
    note: "开启 thinking 后未返回思维块（疑似非原生通道）",
  };
}

export function summarizeProtocolFields(report) {
  if (!report) {
    return {
      returnedModel: "",
      responseId: "",
      finishReason: "",
      systemFingerprint: "",
      serviceTier: "",
      hasUsage: false,
      modelCheck: evaluateModelIdentity("", ""),
    };
  }
  const samples = [
    ...(report.runs || []),
    report.hidden,
    report.tools,
    report.thinking,
    report.otter,
    ...(report.cache?.rounds || []),
  ].filter(Boolean);
  const firstOf = (k) => {
    for (const s of samples) {
      if (s?.[k]) return String(s[k]);
    }
    return "";
  };
  const returnedModel = firstOf("returnedModel");
  const hasUsage = samples.some((s) => s.inTokens != null && s.outTokens != null);
  return {
    returnedModel,
    responseId: firstOf("responseId"),
    finishReason: firstOf("finishReason"),
    systemFingerprint: firstOf("systemFingerprint"),
    serviceTier: firstOf("serviceTier"),
    hasUsage,
    modelCheck: evaluateModelIdentity(report.model, returnedModel),
  };
}

export function estimateTestCost({
  speed = true,
  requests = 5,
  hidden = true,
  tools = true,
  cache = false,
  thinking = false,
  otter = true,
  profile = "generic",
}) {
  let estIn = 0;
  let estOut = 0;
  let estSec = 0;
  if (speed) {
    const n = Math.max(1, Math.min(20, Number(requests) || 5));
    estIn += n * (profile === "claude_code" ? 45 : 22);
    estOut += n * 35;
    estSec += Math.ceil(n / 2) * 2 + 2;
  }
  if (hidden) {
    estIn += 20;
    estOut += 5;
    estSec += 2;
  }
  if (tools) {
    estIn += 90;
    estOut += 30;
    estSec += 2;
  }
  if (cache) {
    estIn += 4600;
    estOut += 20;
    estSec += 6;
  }
  if (thinking) {
    estIn += 45;
    estOut += 350;
    estSec += 4;
  }
  if (otter) {
    estIn += 120;
    estOut += 2200;
    estSec += 20;
  }
  // 按常见中转综合等价参考估算（¥0.5–¥5 / 百万 token 区间）
  const totalK = (estIn + estOut * 4) / 1000;
  const estCnyLow = Math.max(0.001, Math.round(totalK * 0.001 * 1000) / 1000);
  const estCnyHigh = Math.max(0.005, Math.round(totalK * 0.008 * 1000) / 1000);
  return { estIn, estOut, estCnyLow, estCnyHigh, estSec };
}

export function ttftPercentile(ttftMs, sortedSamples = []) {
  if (ttftMs == null || !Number.isFinite(ttftMs) || !sortedSamples.length) return null;
  let slowerCount = 0;
  for (const s of sortedSamples) {
    if (s >= ttftMs) slowerCount += 1;
  }
  return Math.round((slowerCount / sortedSamples.length) * 100);
}

export function buildCliFallback({ base, model, protocol = "chat" }) {
  const cleanBase = normalizeBaseUrl(base) || "https://api.example.com";
  const cleanModel = String(model || "gpt-6-astra").trim() || "gpt-6-astra";
  const endpoint =
    protocol === "messages" ? "/v1/messages" : protocol === "responses" ? "/v1/responses" : "/v1/chat/completions";
  const authHeader =
    protocol === "messages"
      ? '"x-api-key": k, "anthropic-version": "2023-06-01"'
      : '"Authorization": f"Bearer {k}"';
  const payload =
    protocol === "responses"
      ? `{"model": m, "max_output_tokens": 32, "input": "Reply with only OK."}`
      : `{"model": m, "max_tokens": 32, "messages": [{"role": "user", "content": "Reply with only OK."}]}`;
  return [
    "python3 -c '",
    "import json, os, time, urllib.request;",
    `u="${cleanBase}${endpoint}"; m="${cleanModel}"; k=os.environ.get("API_KEY") or "YOUR_API_KEY";`,
    `req=urllib.request.Request(u, data=json.dumps(${payload}).encode(), headers={"Content-Type":"application/json", ${authHeader}});`,
    "t=time.time();",
    "r=urllib.request.urlopen(req, timeout=30);",
    "d=json.loads(r.read());",
    'print("HTTP", r.status, "latency", round((time.time()-t)*1000), "ms", "usage", d.get("usage"))',
    "'",
  ].join(" ");
}

export function buildMarkdownReport(reportA, reportB = null, stats = null) {
  const fmtOne = (r, label) => {
    const host = hostOfUrl(r.base) || r.siteName || "未知站点";
    const ttft = r.speed?.ttftP50 != null ? `${(r.speed.ttftP50 / 1000).toFixed(2)}s` : "—";
    const p95 = r.speed?.ttftP95 != null ? `${(r.speed.ttftP95 / 1000).toFixed(2)}s` : "—";
    const tps = r.speed?.avgTps != null ? `${r.speed.avgTps} tok/s` : "—";
    const ok = r.speed ? `${r.speed.okCount}/${r.speed.totalCount} (${Math.round(r.speed.successRate * 100)}%)` : "未测";
    const pct = stats?.samples?.length && r.speed?.ttftP50 != null ? ` · 快过全网 ${ttftPercentile(r.speed.ttftP50, stats.samples)}% 收录站` : "";
    const hid = r.hidden ? `${r.hidden.inTokens ?? "—"} tok（${r.hidden.label}）` : "未测";
    const tool = r.tools ? r.tools.note : "未测";
    const cache = r.cache ? r.cache.note : "未测";
    const fields = summarizeProtocolFields(r);
    const modelLine = fields.returnedModel ? `${fields.returnedModel}（${fields.modelCheck.label}）` : fields.modelCheck.label;
    const thinkLine = r.thinking ? `${r.thinking.label}（${r.thinking.note}）` : "未测";
    const otter = r.otter?.ok ? `已生成 ${Math.round((r.otter.svgBytes || 0) / 1024 * 10) / 10} KB（用时 ${(r.otter.totalMs / 1000).toFixed(1)}s）` : r.otter ? r.otter.error : "未测";
    const ch = r.transport === "proxy"
      ? `云端代发${r.proxyColo ? ` (${r.proxyColo})` : ""}`
      : "本地直连";
    return [
      `### ${label ? `${label} · ` : ""}${host}（\`${r.model}\` · ${r.protocol} · ${ch}）`,
      `- **可用率与速度**：成功率 ${ok}，首字中位数 **${ttft}**${pct}，P95 **${p95}**，平均输出 **${tps}**`,
      `- **模型回传与思维签名**：${modelLine}；思维签名 ${thinkLine}`,
      `- **隐藏提示词与协议**：${hid}；工具调用 ${tool}；前缀缓存 ${cache}`,
      `- **水獭骑车 SVG**：${otter}`,
    ].join("\n");
  };
  const anyProxy = reportA?.transport === "proxy" || reportB?.transport === "proxy";
  const lines = [
    `## AI 中转站检测报告（水獭 shuita.xyz/bench）`,
    anyProxy
      ? `> 检测通道：无日志云端代发 / 本地直连（Key 仅留内存，不落盘、不记录）`
      : `> 检测通道：本地浏览器直连（Key 仅留内存，不出本机）`,
    "",
    fmtOne(reportA, reportB ? "站点 A" : ""),
  ];
  if (reportB) {
    lines.push("", fmtOne(reportB, "站点 B"));
  }
  return lines.join("\n");
}

export function loadBenchHistory() {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    return Array.isArray(raw) ? raw.slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

export function saveBenchHistory(entry) {
  if (typeof localStorage === "undefined" || !entry) return [];
  const clean = {
    id: entry.id || `${Date.now()}`,
    at: entry.at || new Date().toISOString(),
    host: hostOfUrl(entry.base) || entry.siteName || "custom",
    siteName: entry.siteName || hostOfUrl(entry.base),
    model: entry.model,
    protocol: entry.protocol,
    ttftP50: entry.speed?.ttftP50 ?? null,
    avgTps: entry.speed?.avgTps ?? null,
    successRate: entry.speed?.successRate ?? null,
    hiddenStatus: entry.hidden?.status ?? null,
    hiddenExtra: entry.hidden?.extra ?? 0,
    toolsOk: entry.tools?.toolsOk ?? null,
    cacheHit: entry.cache?.hitRate ?? null,
    otterOk: Boolean(entry.otter?.ok),
  };
  const next = [clean, ...loadBenchHistory().filter((x) => x.id !== clean.id)].slice(0, HISTORY_MAX);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota errors */
  }
  return next;
}

export function clearBenchHistory() {
  if (typeof localStorage === "undefined") return [];
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    /* ignore */
  }
  return [];
}
