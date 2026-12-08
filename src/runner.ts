// 诊断编排：与主站 /bench 同口径地依次跑 6 项检测，结果经 emit 推给 Webview。
// 始终以 transport: "direct" 调用引擎（引擎的 auto / proxy 模式会改走主站云端代发，插件里禁用）。
import {
  buildMarkdownReport,
  detectProtocol,
  fetchModels,
  hostOfUrl,
  normalizeBaseUrl,
  runCacheCheck,
  runHiddenTokenCheck,
  runOtterSvgCheck,
  runSpeedCheck,
  runThinkingCheck,
  runToolsCheck,
} from "../engine/relay-bench.js";
import type { HostMessage, RunConfig, RunSample, SlotInput, StepId, StepState } from "./messages.ts";
import type { Protocol } from "./scanner.ts";

export type FetchLike = (url: string, init?: any) => Promise<any>;

const DIRECT = "direct";
const STEP_STAGE: Record<StepId, string> = {
  speed: "测速",
  hidden: "核对隐藏提示词…",
  tools: "校验 Tools 调用…",
  cache: "测 Prompt Cache 命中…",
  thinking: "验思维签名…",
  otter: "现场绘制水獭 SVG…",
};

/** 把报告里出现的 Key 原文替换掉（个别中转站会在报错里回显 Key） */
export function scrub<T>(value: T, secrets: string[]): T {
  const list = secrets.map((s) => String(s || "").trim()).filter((s) => s.length >= 6);
  if (!list.length) return value;
  const walk = (v: any): any => {
    if (typeof v === "string") return list.reduce((acc, s) => acc.split(s).join("[已隐藏 Key]"), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

/** 去掉模型原文等大字段，只留报告需要的数据 */
function slim(res: any) {
  if (!res || typeof res !== "object") return res;
  const { text, rounds, ...rest } = res;
  if (rounds) rest.rounds = rounds.map(slim);
  return rest;
}

export function plannedSteps(checks: RunConfig["checks"]): StepId[] {
  return (["speed", "hidden", "tools", "cache", "thinking", "otter"] as StepId[]).filter((s) => checks[s]);
}

function sample(r: any): RunSample {
  return {
    index: r.index,
    ok: Boolean(r.ok),
    status: r.status ?? 0,
    ttftMs: r.ttftMs ?? null,
    totalMs: r.totalMs ?? null,
    tps: r.tps ?? null,
    outTokens: r.outTokens ?? null,
    error: r.ok ? "" : String(r.error || ""),
  };
}

export interface SlotRunOptions {
  index: number;
  slot: SlotInput;
  key: string;
  config: RunConfig;
  fetchImpl: FetchLike;
  bytes: () => number;
  emit: (m: HostMessage) => void;
  signal: AbortSignal;
}

export async function runSlot(o: SlotRunOptions): Promise<Record<string, unknown>> {
  const { slot, key, config, signal } = o;
  const secrets = [key];
  const common = { base: slot.base, key, model: slot.model.trim(), protocol: slot.protocol, transport: DIRECT, signal, fetchImpl: o.fetchImpl as any };
  const planned = plannedSteps(config.checks);
  const stepDone: Partial<Record<StepId, StepState>> = {};
  let report: Record<string, any> = {
    base: normalizeBaseUrl(slot.base),
    siteName: hostOfUrl(slot.base),
    model: slot.model.trim(),
    protocol: slot.protocol,
    profile: slot.profile,
    transport: DIRECT,
    proxyColo: "",
    speed: null,
    runs: [],
    hidden: null,
    tools: null,
    cache: null,
    thinking: null,
    otter: null,
    startedAt: Date.now(),
    finishedAt: 0,
  };
  const progress = (stage: string, activeStep: StepId | "", run?: RunSample) =>
    o.emit(scrub({ type: "progress", slot: o.index, stage, activeStep, stepDone: { ...stepDone }, bytes: o.bytes(), ...(run ? { run } : {}) }, secrets) as HostMessage);
  const publish = () => o.emit({ type: "report", slot: o.index, report: scrub(report, secrets) });

  const steps: Record<StepId, () => Promise<void>> = {
    speed: async () => {
      const total = Math.max(1, Math.min(20, Number(config.requests) || 5));
      progress(`测速 0/${total}…`, "speed");
      let done = 0;
      const sp = await runSpeedCheck({
        ...common,
        profile: slot.profile,
        concurrency: config.concurrency,
        requests: config.requests,
        onRun: (r: any) => progress(`测速 ${++done}/${total}…`, "speed", sample(r)),
      });
      report = { ...report, runs: sp.runs.map(slim), speed: sp.summary };
      stepDone.speed = sp.summary.okCount > 0 ? "ok" : "err";
    },
    hidden: async () => {
      const r = await runHiddenTokenCheck(common);
      report = { ...report, hidden: slim(r) };
      stepDone.hidden = r.ok ? "ok" : "err";
    },
    tools: async () => {
      const r = await runToolsCheck(common);
      report = { ...report, tools: slim(r) };
      stepDone.tools = r.toolsOk ? "ok" : "err";
    },
    cache: async () => {
      const r = await runCacheCheck(common);
      report = { ...report, cache: slim(r) };
      stepDone.cache = r.ok ? "ok" : "err";
    },
    thinking: async () => {
      const r = await runThinkingCheck(common);
      report = { ...report, thinking: slim(r) };
      stepDone.thinking = r.verified || r.skipped ? "ok" : "err";
    },
    otter: async () => {
      const r = await runOtterSvgCheck({ ...common, profile: slot.profile });
      report = { ...report, otter: slim(r) };
      stepDone.otter = r.ok ? "ok" : "err";
    },
  };

  let stopped = "";
  for (const step of planned) {
    if (signal.aborted) break;
    if (step !== "speed") progress(STEP_STAGE[step], step);
    await steps[step]();
    publish();
    if (step === "speed" && stepDone.speed === "err" && !signal.aborted) {
      stopped = `速度压测全部失败（${report.speed?.lastError || "未知错误"}），已跳过后续检测`;
      break;
    }
  }
  report.finishedAt = Date.now();
  progress(stopped || (signal.aborted ? "已停止" : "完成"), "");
  publish();
  return scrub(report, secrets);
}

export async function listModels(o: { base: string; key: string; protocol: Protocol; fetchImpl: FetchLike; signal?: AbortSignal }) {
  try {
    const models: string[] = await fetchModels({ ...o, signal: o.signal, onTransport: undefined, fetchImpl: o.fetchImpl as any, transport: DIRECT });
    return { models, error: models.length ? "" : "接口返回空模型列表" };
  } catch (err: any) {
    return { models: [], error: scrub(`拉取失败（${err?.message || "请检查地址与 Key"}）`, [o.key]) };
  }
}

export async function probeProtocol(o: { base: string; key: string; model: string; fetchImpl: FetchLike; signal?: AbortSignal }) {
  const res = await detectProtocol({ ...o, signal: o.signal, fetchImpl: o.fetchImpl as any, transport: DIRECT });
  const protocol = (res.protocol as Protocol | null) || null;
  return { protocol, message: scrub(protocol ? `已识别：${protocol}` : res.error || "探测失败", [o.key]) };
}

/** 插件版 Markdown 报告：复用引擎格式，改写通道描述 */
export function markdownReport(reports: Record<string, unknown>[], samples: number[]): string {
  const [a, b] = reports;
  if (!a) return "";
  return buildMarkdownReport(a, (b || null) as any, (samples.length ? { samples } : null) as any)
    .replace("本地浏览器直连（Key 仅留内存，不出本机）", "VS Code 插件本机直连（Key 仅留内存，不出本机）")
    .replace(/· 本地直连）/g, "· 本机直连）");
}
