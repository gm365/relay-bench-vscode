import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url));

test("引擎是主站 relay-bench.js 的原样副本（只能经 npm run sync-engine 更新）", () => {
  const meta = JSON.parse(read("../engine/SOURCE.json").toString());
  const sha = createHash("sha256").update(read("../engine/relay-bench.js")).digest("hex");
  assert.equal(sha, meta.sha256, "engine/relay-bench.js 被就地改动，请改上游后重新同步");
});

test("引擎可在 Node 扩展宿主里直接加载，模块顶层不碰浏览器 API", async () => {
  const engine = await import("../engine/relay-bench.js");
  for (const fn of ["streamOnce", "runSpeedCheck", "runHiddenTokenCheck", "runToolsCheck", "runCacheCheck", "runThinkingCheck", "runOtterSvgCheck", "buildMarkdownReport", "detectProtocol", "fetchModels"]) {
    assert.equal(typeof (engine as any)[fn], "function", fn);
  }
  assert.deepEqual(engine.loadBenchHistory(), [], "Node 里没有 localStorage，历史应安全返回空");
  assert.ok(engine.sanitizeClientSvg('<svg xmlns="http://www.w3.org/2000/svg"><g></g></svg>'), "无 DOMParser 时走 Node 兜底校验");
});

test("插件源码不启用引擎的云端代发（transport 固定 direct，不出现 bench-proxy）", () => {
  for (const f of ["../src/runner.ts", "../src/extension.ts", "../src/transport.ts", "../webview/main.ts"]) {
    const src = read(f).toString();
    assert.ok(!/bench-proxy|DEFAULT_BENCH_PROXY_URL|resolveBenchProxyUrl/.test(src), `${f} 不应引用云端代发`);
    assert.ok(!/transport:\s*"(?:auto|proxy)"/.test(src), `${f} 不应使用 auto / proxy 传输`);
  }
});
