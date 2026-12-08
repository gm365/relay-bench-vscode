import test from "node:test";
import assert from "node:assert/strict";
import { resolveProxy } from "../src/proxy.ts";
import { createTransport } from "../src/transport.ts";
import { listModels, markdownReport, probeProtocol, runSlot, scrub } from "../src/runner.ts";
import type { HostMessage, RunConfig } from "../src/messages.ts";
import { FAKE_KEY, startMockRelay } from "./mock-relay.ts";

const ALL = { speed: true, hidden: true, tools: true, cache: true, thinking: true, otter: true };

async function run(protocol: "chat" | "messages" | "responses", opts: { key?: string; relay?: any } = {}) {
  const relay = opts.relay || (await startMockRelay());
  const seen: string[] = [];
  const t = createTransport({ decide: () => resolveProxy({ mode: "direct" }, "http://x") });
  const fetchImpl = (url: string, init: any) => (seen.push(url), t.fetch(url, init));
  const messages: HostMessage[] = [];
  const config: RunConfig = { slots: [], checks: ALL, concurrency: 2, requests: 3 };
  try {
    const report: any = await runSlot({
      index: 0,
      slot: { base: `${relay.base}/v1`, key: "", model: "gpt-6-astra", protocol, profile: "generic" },
      key: opts.key ?? FAKE_KEY,
      config,
      fetchImpl,
      bytes: () => 0,
      emit: (m) => messages.push(m),
      signal: new AbortController().signal,
    });
    return { report, messages, seen, relay };
  } finally {
    await t.close();
    if (!opts.relay) await relay.close();
  }
}

for (const protocol of ["chat", "messages", "responses"] as const) {
  test(`${protocol}：6 项诊断全部跑通，口径与主站一致`, async () => {
    const { report, messages, seen } = await run(protocol);
    assert.equal(report.speed.okCount, 3);
    assert.equal(report.speed.successRate, 1);
    assert.ok(report.speed.ttftP50 > 0);
    assert.equal(report.hidden.status, "ok");
    assert.equal(report.tools.toolsOk, true, report.tools.note);
    assert.equal(report.cache.hitOk, true, report.cache.note);
    assert.equal(report.otter.ok, true, report.otter.error);
    assert.ok(report.otter.svg.startsWith("<svg"));
    if (protocol === "chat") assert.equal(report.thinking.skipped, true);
    else assert.equal(report.thinking.verified, true, report.thinking.note);
    assert.equal(report.transport, "direct");
    assert.ok(seen.every((u) => u.startsWith("http://127.0.0.1:")), "只请求目标站，不经云端代发");
    assert.ok(!("text" in report.otter), "报告不带模型原文");
    const steps = messages.filter((m) => m.type === "progress" && m.run).length;
    assert.equal(steps, 3, "每次测速都实时推送");
    assert.equal((messages.at(-1) as any).type, "report");
    const md = markdownReport([report], [1000, 2000]);
    assert.match(md, /VS Code 插件本机直连/);
    assert.ok(!md.includes("浏览器"));
  });
}

test("假 Key 防泄露：发往 Webview 的消息、报告与 Markdown 都不含 Key（含上游回显）", async () => {
  const relay = await startMockRelay({ echoKeyOn401: true, key: "sk-the-real-key-on-server" });
  try {
    const { report, messages } = await run("chat", { relay });
    assert.equal(report.speed.okCount, 0);
    assert.match(report.speed.lastError, /\[已隐藏 Key\]/);
    const blob = JSON.stringify({ report, messages, md: markdownReport([report], []) });
    assert.ok(!blob.includes(FAKE_KEY), "Key 出现在了输出里");
    assert.match((messages.at(-1) as any).type, /report/);
    assert.ok(messages.some((m) => m.type === "progress" && /已跳过后续检测/.test(m.stage)), "测速全挂时应停止后续付费检测");
    assert.equal(relay.hits.length, 3, "测速失败后不再继续请求");
  } finally {
    await relay.close();
  }
});

test("拉取模型与协议探测", async () => {
  const relay = await startMockRelay();
  const t = createTransport({ decide: () => resolveProxy({ mode: "direct" }, "http://x") });
  try {
    const models = await listModels({ base: relay.base, key: FAKE_KEY, protocol: "chat", fetchImpl: t.fetch });
    assert.deepEqual(models.models, ["claude-sonnet-5-5", "gpt-6-astra"]);
    const bad = await listModels({ base: relay.base, key: "sk-wrong-key-xyz", protocol: "chat", fetchImpl: t.fetch });
    assert.match(bad.error, /HTTP 401/);
    const det = await probeProtocol({ base: relay.base, key: FAKE_KEY, model: "claude-sonnet-5-5", fetchImpl: t.fetch });
    assert.equal(det.protocol, "messages");
  } finally {
    await t.close();
    await relay.close();
  }
});

test("scrub 递归替换 Key，短串不误伤", () => {
  assert.deepEqual(scrub({ a: [`x ${FAKE_KEY} y`], b: 1 }, [FAKE_KEY]), { a: ["x [已隐藏 Key] y"], b: 1 });
  assert.equal(scrub("abc", ["ab"]), "abc");
});
