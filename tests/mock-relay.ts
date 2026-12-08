// 本地假中转站：按三种协议回放 SSE，供传输层与编排测试使用（只监听 127.0.0.1）。
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";

export const FAKE_KEY = "sk-fake-never-read-123";
const SVG = readFileSync(new URL("../assets/reference-otter.svg", import.meta.url), "utf8");

export interface MockRelay {
  base: string;
  hits: { path: string; auth: string }[];
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readBody(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const c of req) raw += c;
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function promptOf(body: any): string {
  if (typeof body.input === "string") return body.input;
  const last = body.messages?.at(-1)?.content;
  if (typeof last === "string") return last;
  if (Array.isArray(last)) return last.map((p: any) => p.text || "").join("\n");
  return "";
}

export async function startMockRelay(opts: { key?: string; model?: string; echoKeyOn401?: boolean; hiddenTokens?: number; ttftMs?: [number, number]; chunkMs?: number } = {}): Promise<MockRelay> {
  const key = opts.key ?? FAKE_KEY;
  const model = opts.model ?? "gpt-6-astra";
  const hits: MockRelay["hits"] = [];
  const seenPrefix = new Set<string>();
  const server: Server = createServer(async (req, res) => {
    const auth = String(req.headers["x-api-key"] || req.headers.authorization || "").replace(/^Bearer /, "");
    hits.push({ path: req.url || "", auth });
    const body = await readBody(req);
    if (auth !== key) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: opts.echoKeyOn401 ? `invalid api key: ${auth}` : "invalid api key" } }));
    }
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: model }, { id: "claude-sonnet-5-5" }] }));
    }
    const prompt = promptOf(body);
    const system = body.messages?.find((m: any) => m.role === "system")?.content || "";
    const prefix = system || (Array.isArray(body.messages?.at(-1)?.content) ? body.messages.at(-1).content[0].text : "") || (body.input?.includes("[Rule #1]") ? body.input.split("\n\n")[0] : "");
    const cached = prefix && seenPrefix.has(prefix) ? 3800 : 0;
    if (prefix) seenPrefix.add(prefix);
    const inTokens = (opts.hiddenTokens ?? 0) + 12 + (prefix ? 4000 : 0);
    const text = prompt.includes("<svg") ? SVG : "OK";
    const wantsTools = Array.isArray(body.tools);
    const events: any[] = [];
    if (req.url === "/v1/chat/completions") {
      if (wantsTools) events.push({ model, choices: [{ delta: { tool_calls: [{ function: { name: "get_weather", arguments: '{"city":' } }] } }] }, { choices: [{ delta: { tool_calls: [{ function: { arguments: '"Tokyo"}' } }] } }] });
      else for (let i = 0; i < text.length; i += 400) events.push({ id: "chatcmpl-1", model, system_fingerprint: "fp_test", choices: [{ delta: { content: text.slice(i, i + 400) } }] });
      events.push({ choices: [{ finish_reason: wantsTools ? "tool_calls" : "stop", delta: {} }] }, { usage: { prompt_tokens: inTokens, completion_tokens: 5, prompt_tokens_details: { cached_tokens: cached } } });
    } else if (req.url === "/v1/messages") {
      events.push({ type: "message_start", message: { id: "msg_1", model, usage: { input_tokens: inTokens, cache_read_input_tokens: cached } } });
      if (body.thinking) {
        events.push({ type: "content_block_start", content_block: { type: "thinking" } }, { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "9.8 is larger" } }, { type: "content_block_delta", delta: { type: "signature_delta", signature: "E".repeat(48) } });
      }
      if (wantsTools) events.push({ type: "content_block_start", content_block: { type: "tool_use", name: "get_weather", input: {} } }, { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '{"city":"Tokyo"}' } });
      else for (let i = 0; i < text.length; i += 400) events.push({ type: "content_block_delta", delta: { type: "text_delta", text: text.slice(i, i + 400) } });
      events.push({ type: "message_delta", delta: { stop_reason: wantsTools ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } });
    } else if (req.url === "/v1/responses") {
      events.push({ type: "response.created", response: { id: "resp_1", model, status: "in_progress", output: [] } });
      if (body.reasoning) events.push({ type: "response.output_item.done", item: { type: "reasoning", encrypted_content: "gAAAA".repeat(12) } });
      if (wantsTools) events.push({ type: "response.output_item.added", item: { type: "function_call", name: "get_weather" } }, { type: "response.function_call_arguments.delta", delta: '{"city":"Tokyo"}' });
      else for (let i = 0; i < text.length; i += 400) events.push({ type: "response.output_text.delta", delta: text.slice(i, i + 400) });
      events.push({ type: "response.completed", response: { model, status: "completed", usage: { input_tokens: inTokens, output_tokens: 5, input_tokens_details: { cached_tokens: cached } } } });
    } else {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const [lo, hi] = opts.ttftMs ?? [15, 15];
    await sleep(lo + Math.random() * (hi - lo));
    for (const ev of events) {
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
      await sleep(opts.chunkMs ?? 2);
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
