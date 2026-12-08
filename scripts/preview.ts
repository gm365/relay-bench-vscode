// 生成 Webview 离线预览（深 / 浅主题），用于走查排版和准备商店截图：
// 对本地假中转站真实跑一遍 A/B 检测，把宿主消息回放进 Webview。
// 用法：npm run build && node scripts/preview.ts && bash scripts/screenshot.sh
import { readFileSync, writeFileSync } from "node:fs";
import { resolveProxy } from "../src/proxy.ts";
import { createTransport } from "../src/transport.ts";
import { runSlot } from "../src/runner.ts";
import type { HostMessage, RunConfig } from "../src/messages.ts";
import { FAKE_KEY, startMockRelay } from "../tests/mock-relay.ts";

const THEMES: Record<string, Record<string, string>> = {
  dark: {
    "editor-background": "#1f1f1f", foreground: "#cccccc", descriptionForeground: "#9d9d9d", "panel-border": "#2b2b2b",
    "input-background": "#313131", "input-foreground": "#cccccc", "input-border": "#3c3c3c", "dropdown-background": "#313131", "dropdown-foreground": "#cccccc",
    "button-background": "#0078d4", "button-foreground": "#ffffff", "button-secondaryBackground": "#313131", "button-secondaryForeground": "#cccccc",
    focusBorder: "#0078d4", "progressBar-background": "#0078d4", "sideBar-background": "#181818", "textLink-foreground": "#4daafc",
    "charts-yellow": "#cca700", "charts-green": "#89d185", "testing-iconPassed": "#73c991", errorForeground: "#f85149", "editorWarning-foreground": "#cca700",
    "notifications-background": "#1f1f1f", "notifications-foreground": "#cccccc", "font-family": "-apple-system, BlinkMacSystemFont, sans-serif", "font-size": "13px",
  },
  light: {
    "editor-background": "#ffffff", foreground: "#3b3b3b", descriptionForeground: "#717171", "panel-border": "#e5e5e5",
    "input-background": "#ffffff", "input-foreground": "#3b3b3b", "input-border": "#cecece", "dropdown-background": "#ffffff", "dropdown-foreground": "#3b3b3b",
    "button-background": "#005fb8", "button-foreground": "#ffffff", "button-secondaryBackground": "#e5e5e5", "button-secondaryForeground": "#3b3b3b",
    focusBorder: "#005fb8", "progressBar-background": "#005fb8", "sideBar-background": "#f8f8f8", "textLink-foreground": "#005fb8",
    "charts-yellow": "#bf8803", "charts-green": "#388a34", "testing-iconPassed": "#388a34", errorForeground: "#e51400", "editorWarning-foreground": "#bf8803",
    "notifications-background": "#ffffff", "notifications-foreground": "#3b3b3b", "font-family": "-apple-system, BlinkMacSystemFont, sans-serif", "font-size": "13px",
  },
};

const relay = await startMockRelay({ ttftMs: [700, 1900], chunkMs: 90 });
const messages: HostMessage[] = [];
const config: RunConfig = {
  slots: [
    { base: `${relay.base}/v1`, key: FAKE_KEY, model: "gpt-6-astra", protocol: "chat", profile: "generic" },
    { base: relay.base, key: FAKE_KEY, model: "claude-sonnet-5-5", protocol: "messages", profile: "claude_code" },
  ],
  checks: { speed: true, hidden: true, tools: true, cache: true, thinking: true, otter: true },
  concurrency: 2,
  requests: 5,
};
messages.push({ type: "start", slots: 2, planned: ["speed", "hidden", "tools", "cache", "thinking", "otter"] });
await Promise.all(
  config.slots.map(async (slot, index) => {
    const t = createTransport({ decide: () => resolveProxy({ mode: "direct" }, "http://x") });
    await runSlot({ index, slot, key: FAKE_KEY, config, fetchImpl: t.fetch, bytes: () => 18_432, emit: (m) => messages.push(m), signal: new AbortController().signal });
    await t.close();
  }),
);
messages.push({ type: "done", aborted: false });
await relay.close();

const init: HostMessage = {
  type: "init",
  discovered: [
    { source: "Claude Code 用户设置", base: "https://claude-relay.example/api", model: "claude-sonnet-5-5", protocol: "messages" },
    { source: "Codex 配置（relay，当前使用）", base: "https://codex-relay.example/v1", model: "gpt-6-astra", protocol: "responses" },
  ],
  proxy: { mode: "system", display: "http://127.0.0.1:7890", source: "http.proxy", kind: "proxy" },
  baseline: JSON.parse(readFileSync("assets/baseline.json", "utf8")),
  refOtter: { uri: "../assets/reference-otter.svg", model: "gpt-6-astra", at: "2026-12-06" },
  compare: true,
};
const state = { compare: true, slots: [{ base: "https://claude-relay.example/api", model: "gpt-6-astra", protocol: "chat" }, { base: "https://codex-relay.example/v1", model: "claude-sonnet-5-5", protocol: "messages", profile: "claude_code" }] };
const replay = JSON.stringify([init, ...messages]).replaceAll(relay.base.replace("http://", ""), "relay-a.example").replaceAll("<", "\\u003c");
if (replay.includes(FAKE_KEY)) throw new Error("预览数据含 Key");

for (const [name, vars] of Object.entries(THEMES)) {
  const css = Object.entries(vars).map(([k, v]) => `--vscode-${k}:${v}`).join(";");
  writeFileSync(
    `dist/preview-${name}.html`,
    // 与真实 Webview 同款 CSP（style 属性被禁），避免预览正常、装进 VS Code 才走样
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; style-src file: 'nonce-p'; script-src 'nonce-p'"><link rel="stylesheet" href="webview.css"><style nonce="p">:root{${css}}</style></head><body class="vscode-${name}"><main id="app"></main>
<script nonce="p">
const MSGS = ${replay};
const ST = ${JSON.stringify(state)};
if (location.hash === "#single") { MSGS[0].compare = false; ST.compare = false; MSGS.splice(1); }
window.acquireVsCodeApi = () => ({
  getState: () => ST,
  setState() {},
  postMessage(m) { if (m.type === "ready") MSGS.forEach((x, i) => setTimeout(() => window.postMessage(x, "*"), i)); },
});
</script><script nonce="p" src="webview.js"></script>${name === "dark" ? `<script nonce="p">location.hash === "#combo" && setTimeout(() => document.querySelector(".combo input").focus(), 400);</script>` : ""}</body></html>`,
  );
}
console.log(`preview: ${messages.length} messages → dist/preview-{dark,light}.html`);
