// VS Code 入口：命令、状态栏、Webview 消息桥、Base URL 只读发现、SecretStorage。
// vscode API 只在本文件使用；检测、传输、扫描逻辑都在可单测的纯模块里。
import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { KeyStore } from "./keystore.ts";
import type { HostMessage, ProxyInfo, RunConfig, WebviewMessage } from "./messages.ts";
import { renderHtml } from "./panel.ts";
import { resolveProxy, type ProxyInputs, type ProxyMode } from "./proxy.ts";
import { listModels, markdownReport, plannedSteps, probeProtocol, runSlot } from "./runner.ts";
import { discoverBaseUrls } from "./scanner.ts";
import { createTransport } from "./transport.ts";
import { hostOfUrl, normalizeBaseUrl } from "../engine/relay-bench.js";

const LINKS = { relay: "https://shuita.xyz/relay", bench: "https://shuita.xyz/bench" } as const;
const PROXY_ENV = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "no_proxy", "NO_PROXY"];

let panel: vscode.WebviewPanel | null = null;
let statusItem: vscode.StatusBarItem | null = null;
let running: AbortController | null = null;
let lastReports: Record<string, unknown>[] = [];
let wantCompare = false;
const testLog: HostMessage[] | null = process.env.RELAYBENCH_TEST === "1" ? [] : null;

function cfg() {
  return vscode.workspace.getConfiguration("relaybench");
}

function proxyInputs(): ProxyInputs {
  const http = vscode.workspace.getConfiguration("http");
  const env: Record<string, string | undefined> = {};
  for (const k of PROXY_ENV) env[k] = process.env[k];
  return {
    mode: cfg().get<ProxyMode>("proxy", "system"),
    setting: http.get<string>("proxy", ""),
    settingNoProxy: http.get<string[]>("noProxy", []),
    env,
  };
}

function proxyInfo(): ProxyInfo {
  const inputs = proxyInputs();
  const d = resolveProxy(inputs, "https://relay.example");
  return { mode: inputs.mode, display: d.display, source: d.source, kind: d.kind };
}

function transport(onChunk?: (n: number) => void) {
  const inputs = proxyInputs();
  return createTransport({
    decide: (u) => resolveProxy(inputs, u),
    strictSSL: vscode.workspace.getConfiguration("http").get<boolean>("proxyStrictSSL", true),
    allowInsecureHttp: cfg().get<boolean>("allowInsecureHttp", false),
    onChunk,
  });
}

function post(msg: HostMessage) {
  testLog?.push(msg);
  void panel?.webview.postMessage(msg);
}

function loadJson<T>(ctx: vscode.ExtensionContext, rel: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(vscode.Uri.joinPath(ctx.extensionUri, rel).fsPath, "utf8"));
  } catch {
    return fallback;
  }
}

async function initMessage(ctx: vscode.ExtensionContext): Promise<HostMessage> {
  const discovered = await discoverBaseUrls({ workspaceFolders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath) });
  const baseline = loadJson(ctx, "assets/baseline.json", { updated: "", samples: [] as number[] });
  const ref = loadJson(ctx, "assets/reference-otter.json", { model: "", at: "" });
  const refUri = panel ? panel.webview.asWebviewUri(vscode.Uri.joinPath(ctx.extensionUri, "assets", "reference-otter.svg")).toString() : "";
  return {
    type: "init",
    discovered,
    proxy: proxyInfo(),
    baseline: { updated: baseline.updated, samples: baseline.samples },
    refOtter: { uri: refUri, model: ref.model, at: ref.at },
    compare: wantCompare,
  };
}

async function runBench(store: KeyStore, config: RunConfig) {
  if (running) return;
  const slots = config.slots.slice(0, 2);
  const keys: string[] = [];
  for (const [i, s] of slots.entries()) {
    const label = slots.length > 1 ? `站点 ${"AB"[i]}` : "站点";
    if (!normalizeBaseUrl(s.base)) return post({ type: "error", slot: i, message: `${label}：请填写有效的 API 地址` });
    if (!s.model.trim()) return post({ type: "error", slot: i, message: `${label}：请填写模型名称` });
    const key = s.key.trim() || (await store.get(s.base));
    if (!key) return post({ type: "error", slot: i, message: `${label}：请填写 API Key` });
    if (s.remember && s.key.trim()) {
      await store.set(s.base, key);
      post({ type: "keyStatus", slot: i, stored: true });
    }
    keys.push(key);
  }
  if (!plannedSteps(config.checks).length) return post({ type: "error", slot: null, message: "请至少勾选一项检测" });

  running = new AbortController();
  const signal = running.signal;
  lastReports = [];
  post({ type: "start", slots: slots.length, planned: plannedSteps(config.checks) });
  try {
    lastReports = await Promise.all(
      slots.map(async (slot, index) => {
        let bytes = 0;
        const t = transport((n) => (bytes += n));
        try {
          return await runSlot({ index, slot, key: keys[index], config, fetchImpl: t.fetch, bytes: () => bytes, emit: post, signal });
        } finally {
          await t.close();
        }
      }),
    );
  } catch (err: any) {
    post({ type: "error", slot: null, message: `检测异常：${String(err?.message || err).slice(0, 200)}` });
  } finally {
    post({ type: "done", aborted: signal.aborted });
    running = null;
    if (!signal.aborted && lastReports.length) notifyDone();
  }
}

/** 面板不在前台时用系统通知提示检测完成；面板内另有完成横幅 */
function notifyDone() {
  if (panel?.active && panel.visible) return;
  const parts = lastReports.map((r: any) => {
    const sp = r.speed;
    const bits = sp ? [`成功 ${sp.okCount}/${sp.totalCount}`, sp.ttftP50 != null ? `首字 ${(sp.ttftP50 / 1000).toFixed(2)}s` : ""].filter(Boolean).join("，") : "已完成";
    return `${hostOfUrl(String(r.base || ""))}：${bits}`;
  });
  void vscode.window.showInformationMessage(`中转站检测完成 · ${parts.join("；")}`, "查看报告").then((pick) => pick && panel?.reveal());
}

async function withKey(store: KeyStore, base: string, key: string) {
  return key.trim() || (await store.get(base));
}

async function onMessage(ctx: vscode.ExtensionContext, store: KeyStore, msg: WebviewMessage) {
  switch (msg?.type) {
    case "ready":
      return post(await initMessage(ctx));
    case "run":
      return runBench(store, msg.config);
    case "stop":
      return running?.abort();
    case "keyStatus":
      return post({ type: "keyStatus", slot: msg.slot, stored: await store.has(msg.base) });
    case "models": {
      const key = await withKey(store, msg.base, msg.key);
      if (!normalizeBaseUrl(msg.base) || !key) return post({ type: "models", slot: msg.slot, models: [], error: "请先填写 API 地址与 Key" });
      const t = transport();
      try {
        const res = await listModels({ base: msg.base, key, protocol: msg.protocol, fetchImpl: t.fetch });
        return post({ type: "models", slot: msg.slot, ...res });
      } finally {
        await t.close();
      }
    }
    case "detect": {
      const key = await withKey(store, msg.base, msg.key);
      if (!normalizeBaseUrl(msg.base) || !key || !msg.model.trim()) {
        return post({ type: "detect", slot: msg.slot, protocol: null, message: "请先填写 API 地址、Key 与模型" });
      }
      const t = transport();
      try {
        const res = await probeProtocol({ base: msg.base, key, model: msg.model.trim(), fetchImpl: t.fetch });
        return post({ type: "detect", slot: msg.slot, ...res });
      } finally {
        await t.close();
      }
    }
    case "forgetKeys":
      return forgetKeys(store);
    case "setProxyMode":
      await cfg().update("proxy", msg.mode === "direct" ? "direct" : "system", vscode.ConfigurationTarget.Global);
      return post({ type: "proxy", proxy: proxyInfo() });
    case "copyMarkdown": {
      const md = markdownReport(lastReports, loadJson(ctx, "assets/baseline.json", { samples: [] as number[] }).samples);
      if (!md) return post({ type: "toast", text: "还没有检测结果" });
      await vscode.env.clipboard.writeText(md);
      return post({ type: "toast", text: "已复制 Markdown 报告" });
    }
    case "exportMarkdown": {
      const md = markdownReport(lastReports, loadJson(ctx, "assets/baseline.json", { samples: [] as number[] }).samples);
      if (!md) return post({ type: "toast", text: "还没有检测结果" });
      const host = String(hostOfUrl(String(lastReports[0]?.base || "")) || "relay").replace(/[^a-z0-9.-]/gi, "_");
      const name = `relay-bench-${host}-${new Date().toISOString().slice(0, 10)}.md`;
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
      const uri = await vscode.window.showSaveDialog({ defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined, filters: { Markdown: ["md"] } });
      if (!uri) return;
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(`${md}\n`));
      return post({ type: "toast", text: `已导出 ${uri.fsPath.split(/[\\/]/).pop()}` });
    }
    case "openLink": {
      const url = LINKS[msg.which];
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
      return;
    }
  }
}

async function forgetKeys(store: KeyStore) {
  const n = await store.clearAll();
  post({ type: "keyStatus", slot: 0, stored: false });
  post({ type: "keyStatus", slot: 1, stored: false });
  const text = n ? `已从系统凭据库清除 ${n} 个站点的 Key` : "系统凭据库里没有已保存的 Key";
  post({ type: "toast", text });
  if (!panel) void vscode.window.showInformationMessage(`RelayBench：${text}`);
}

function openPanel(ctx: vscode.ExtensionContext, store: KeyStore, compare = false) {
  wantCompare = compare;
  if (panel) {
    panel.reveal(vscode.ViewColumn.Active);
    post({ type: "mode", compare });
    return;
  }
  const dist = vscode.Uri.joinPath(ctx.extensionUri, "dist");
  const assets = vscode.Uri.joinPath(ctx.extensionUri, "assets");
  panel = vscode.window.createWebviewPanel("relaybench.panel", "AI 中转站检测", vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [dist, assets],
  });
  panel.iconPath = {
    light: vscode.Uri.joinPath(ctx.extensionUri, "media", "tab-light.svg"),
    dark: vscode.Uri.joinPath(ctx.extensionUri, "media", "tab-dark.svg"),
  };
  panel.onDidDispose(() => {
    running?.abort();
    panel = null;
  });
  panel.webview.onDidReceiveMessage((m: WebviewMessage) => onMessage(ctx, store, m).catch((err) => post({ type: "toast", text: `出错：${String(err?.message || err).slice(0, 160)}` })));
  panel.webview.html = renderHtml({
    cspSource: panel.webview.cspSource,
    nonce: randomBytes(16).toString("base64"),
    scriptUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js")).toString(),
    styleUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.css")).toString(),
  });
}

function updateStatus() {
  if (!statusItem) return;
  cfg().get<boolean>("statusBar.enabled", true) ? statusItem.show() : statusItem.hide();
}

export function activate(ctx: vscode.ExtensionContext) {
  const store = new KeyStore(ctx.secrets);
  statusItem = vscode.window.createStatusBarItem("relaybench.status", vscode.StatusBarAlignment.Right, 80);
  statusItem.name = "RelayBench";
  statusItem.text = "$(search) AI 中转站检测";
  statusItem.tooltip = "AI 中转站检测（RelayBench）：本机直连测速、查降智、验真伪。点击打开，不会自动发请求";
  statusItem.command = "relaybench.open";
  ctx.subscriptions.push(
    statusItem,
    vscode.commands.registerCommand("relaybench.open", () => openPanel(ctx, store)),
    vscode.commands.registerCommand("relaybench.compare", () => openPanel(ctx, store, true)),
    vscode.commands.registerCommand("relaybench.forgetKeys", () => forgetKeys(store)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("relaybench.statusBar")) updateStatus();
      if (e.affectsConfiguration("relaybench.proxy") || e.affectsConfiguration("http")) post({ type: "proxy", proxy: proxyInfo() });
    }),
    { dispose: () => running?.abort() },
  );
  updateStatus();
  if (!testLog) return {};
  // 仅集成测试（RELAYBENCH_TEST=1）暴露：读取宿主发往 Webview 的全部消息
  return {
    messages: () => testLog,
    initMessage: () => initMessage(ctx),
    run: (config: RunConfig) => runBench(store, config),
    store,
  };
}

export function deactivate() {
  running?.abort();
}
