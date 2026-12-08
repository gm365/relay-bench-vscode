import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type RequestListener } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { streamOnce } from "../engine/relay-bench.js";
import { resolveProxy } from "../src/proxy.ts";
import { createTransport } from "../src/transport.ts";
import { FAKE_KEY, startMockRelay } from "./mock-relay.ts";

const directTransport = (extra = {}) => createTransport({ decide: () => resolveProxy({ mode: "direct" }, "http://x"), ...extra });
const once = (base: string, fetchImpl: any, extra = {}) =>
  streamOnce({ base, key: FAKE_KEY, model: "gpt-6-astra", protocol: "chat", transport: "direct", fetchImpl, signal: undefined, ...extra } as any);

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

test("直连流式：引擎经 undici 传输层拿到首字与用量，并统计字节", async () => {
  const relay = await startMockRelay();
  let bytes = 0;
  const t = directTransport({ onChunk: (n: number) => (bytes += n) });
  try {
    const r: any = await once(relay.base, t.fetch);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.text, "OK");
    assert.ok(r.ttftMs > 0 && r.totalMs >= r.ttftMs);
    assert.equal(r.inTokens, 12);
    assert.equal(r.returnedModel, "gpt-6-astra");
    assert.equal(r.usedTransport, "direct");
    assert.ok(bytes > 100);
  } finally {
    await t.close();
    await relay.close();
  }
});

test("不跟随跳转：Key 不会被带到跳转目标", async () => {
  const sink = await listen((req, res) => res.end("stolen"));
  const redir = await listen((req, res) => (res.writeHead(307, { location: `${sink.url}/v1/chat/completions` }), res.end()));
  let sinkHits = 0;
  sink.server.on("request", () => sinkHits++);
  const t = directTransport();
  try {
    const r: any = await once(redir.url, t.fetch);
    assert.equal(r.ok, false);
    assert.match(r.error, /307 跳转到 127\.0\.0\.1/);
    assert.equal(r.corsBlocked, false);
    assert.equal(sinkHits, 0);
  } finally {
    await t.close();
    await sink.close();
    await redir.close();
  }
});

test("网络错误改写成可读原因，不误报 CORS", async () => {
  const dead = await listen(() => {});
  const url = dead.url;
  await dead.close();
  const t = directTransport();
  try {
    const r: any = await once(url, t.fetch);
    assert.equal(r.ok, false);
    assert.equal(r.corsBlocked, false);
    assert.match(r.error, /连接被拒绝/);
    const blocked: any = await once("http://relay.example.com", t.fetch);
    assert.match(blocked.error, /明文 http/);
  } finally {
    await t.close();
  }
});

test("超时：响应头迟迟不来、流式中途卡住都会报出原因", async () => {
  const slow = await listen((req, res) => {
    if (req.url?.includes("chat")) return;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"O"}}]}\n\n');
  });
  const t = directTransport({ headersTimeoutMs: 200, bodyTimeoutMs: 200 });
  try {
    const r1: any = await once(slow.url, t.fetch);
    assert.match(r1.error, /等待响应超时/);
    const r2: any = await once(slow.url, t.fetch, { protocol: "messages" });
    assert.match(r2.error, /流式读取中断: 流式响应长时间无数据/);
  } finally {
    await t.close();
    await slow.close();
  }
});

test("中止：用户点停止后返回「已取消」", async () => {
  const relay = await startMockRelay();
  const t = directTransport();
  const ac = new AbortController();
  try {
    const p = once(relay.base, t.fetch, { signal: ac.signal });
    ac.abort();
    const r: any = await p;
    assert.equal(r.aborted, true);
  } finally {
    await t.close();
    await relay.close();
  }
});

test("经 HTTP 代理（CONNECT 隧道）请求，代理不支持时明确报错", async () => {
  const relay = await startMockRelay();
  let tunnels = 0;
  const proxy = createServer();
  proxy.on("connect", (req, socket, head) => {
    tunnels++;
    const [host, port] = String(req.url).split(":");
    const up = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
  });
  proxy.on("request", (req, res) => {
    // 部分 undici 版本对 http 目标走绝对 URI 转发
    tunnels++;
    const target = new URL(String(req.url));
    req.pipe(httpRequest({ host: target.hostname, port: target.port, path: target.pathname, method: req.method, headers: req.headers }, (up) => (res.writeHead(up.statusCode || 502, up.headers), up.pipe(res))));
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const t = createTransport({ decide: (u) => resolveProxy({ mode: "system", env: { HTTP_PROXY: proxyUrl } }, u) });
  const socks = createTransport({ decide: (u) => resolveProxy({ mode: "system", env: { http_proxy: "socks5://127.0.0.1:1080" } }, u) });
  try {
    const r: any = await once(relay.base, t.fetch);
    assert.equal(r.ok, true, r.error);
    assert.ok(tunnels >= 1, "请求没有经过代理");
    const s: any = await once(relay.base, socks.fetch);
    assert.match(s.error, /不支持的代理 socks5:\/\/127\.0\.0\.1:1080/);
  } finally {
    await t.close();
    await socks.close();
    proxy.closeAllConnections();
    await new Promise<void>((r) => proxy.close(() => r()));
    await relay.close();
  }
});
