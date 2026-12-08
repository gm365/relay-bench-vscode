// Webview：诊断表单与报告。所有第三方文本都走 textContent；模型画的 SVG 已在宿主侧消毒，
// 这里只以 <img src="data:"> 展示（图片上下文不执行脚本）。API Key 只留在本页内存，不进 setState。
// 注意 CSP 禁止 style 属性：动态尺寸一律经 CSSOM（el.style.setProperty）设置。
import {
  BENCH_QUICK_MODELS,
  estimateTestCost,
  hostOfUrl,
  suggestProtocolForModel,
  summarizeProtocolFields,
  ttftPercentile,
} from "../engine/relay-bench.js";
import type { Checks, HostMessage, Profile, ProxyInfo, RunSample, StepId, StepState, WebviewMessage } from "../src/messages.ts";
import type { Discovered, Protocol } from "../src/scanner.ts";
import { icon, type IconName } from "./icons.ts";

declare function acquireVsCodeApi(): { postMessage(m: WebviewMessage): void; getState(): any; setState(s: any): void };
const vscode = acquireVsCodeApi();
const send = (m: WebviewMessage) => vscode.postMessage(m);

interface SlotState {
  base: string;
  key: string;
  model: string;
  protocol: Protocol;
  profile: Profile;
  remember: boolean;
  stored: boolean;
  showKey: boolean;
  models: string[];
  modelsMsg: string;
  modelsBusy: boolean;
  detectMsg: string;
  detectBusy: boolean;
}
interface Progress {
  stage: string;
  activeStep: StepId | "";
  stepDone: Partial<Record<StepId, StepState>>;
  bytes: number;
  startedAt: number;
  finishedAt: number;
}

const STEPS: { id: StepId; label: string; hint: string; weight: number }[] = [
  { id: "speed", label: "速度压测", hint: "并发流式请求，测首字延迟、TPS 与成功率", weight: 40 },
  { id: "hidden", label: "隐藏提示词", hint: "极短指令核对输入 Token，揪出暗加的系统前缀", weight: 10 },
  { id: "tools", label: "Tools 调用", hint: "原生 get_weather 工具调用与参数完整性", weight: 10 },
  { id: "cache", label: "Prompt Cache", hint: "两轮相同长前缀，看第二轮是否命中缓存", weight: 20 },
  { id: "thinking", label: "思维签名", hint: "Messages / Responses 官方加密签名核验", weight: 12 },
  { id: "otter", label: "水獭 SVG", hint: "现场画一只骑车水獭，与满血标杆图并排对比", weight: 30 },
];
const PROTOCOLS: { value: Protocol; label: string }[] = [
  { value: "chat", label: "Chat" },
  { value: "messages", label: "Messages" },
  { value: "responses", label: "Responses" },
];

const saved = vscode.getState() || {};
const blankSlot = (s: Partial<SlotState> = {}): SlotState => ({
  base: s.base || "",
  key: "",
  model: s.model || "",
  protocol: s.protocol || "chat",
  profile: s.profile || "generic",
  remember: false,
  stored: false,
  showKey: false,
  models: [],
  modelsMsg: "",
  modelsBusy: false,
  detectMsg: "",
  detectBusy: false,
});
const state = {
  compare: Boolean(saved.compare),
  slots: [blankSlot(saved.slots?.[0]), blankSlot(saved.slots?.[1])],
  checks: { speed: true, hidden: true, tools: true, cache: false, thinking: false, otter: true, ...(saved.checks || {}) } as Checks,
  concurrency: Number(saved.concurrency) || 2,
  requests: Number(saved.requests) || 5,
  running: false,
  activeSlots: 1,
  discovered: [] as Discovered[],
  proxy: null as ProxyInfo | null,
  baseline: { updated: "", samples: [] as number[] },
  refOtter: { uri: "", model: "", at: "" },
  planned: [] as StepId[],
  reports: [null, null] as (Record<string, any> | null)[],
  runs: [[], []] as RunSample[][],
  progress: [null, null] as (Progress | null)[],
  banner: null as null | { kind: "ok" | "warn" | "err"; title: string; text: string },
  error: "",
  editSlot: 0,
};

function persist() {
  vscode.setState({
    compare: state.compare,
    slots: state.slots.map(({ base, model, protocol, profile }) => ({ base, model, protocol, profile })),
    checks: state.checks,
    concurrency: state.concurrency,
    requests: state.requests,
  });
}

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "css") for (const [p, val] of Object.entries(v as Record<string, string>)) el.style.setProperty(p, val);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") (el as any).value = v;
    else if (k === "checked" || k === "disabled" || k === "hidden") (el as any)[k] = Boolean(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c != null && c !== false) el.append(c);
  return el;
}
const btn = (label: string, opts: { cls?: string; ic?: IconName; onclick: (e: Event) => void; disabled?: boolean; title?: string }) =>
  h("button", { type: "button", class: opts.cls || "btn", onclick: opts.onclick, disabled: opts.disabled, title: opts.title }, opts.ic ? icon(opts.ic) : null, label ? h("span", {}, label) : null);

const fmtSec = (ms: number | null | undefined) => (ms == null ? "—" : `${(ms / 1000).toFixed(2)}s`);
const fmtPct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const fmtInt = (n: number) => n.toLocaleString("en-US");

const app = document.getElementById("app")!;
const proxyBox = h("div", { class: "netpill" });
const rail = h("aside", { class: "rail" });
const stage = h("section", { class: "stage", "aria-live": "polite" });
const toastEl = h("div", { class: "toast", role: "status" });

app.append(
  h(
    "header",
    { class: "hero" },
    h(
      "div",
      { class: "hero-main" },
      h("span", { class: "brand-tile" }, icon("scan", 18)),
      h(
        "div",
        {},
        h("h1", {}, "AI 中转站检测", h("span", { class: "tag" }, "RelayBench")),
        h("p", { class: "sub" }, "测速、查降智、验真伪", h("span", { class: "trust" }, icon("shield", 12, "ic ok"), "本机直连 · Key 只在内存 · 不经云端代发")),
      ),
    ),
    proxyBox,
  ),
  h("main", { class: "workbench" }, rail, stage),
  toastEl,
);

function renderProxy() {
  proxyBox.replaceChildren();
  const p = state.proxy;
  if (!p) return;
  const sel = h(
    "select",
    { "aria-label": "网络路径", disabled: state.running, onchange: (e: Event) => send({ type: "setProxyMode", mode: (e.target as HTMLSelectElement).value as "system" | "direct" }) },
    h("option", { value: "system" }, "跟随系统代理"),
    h("option", { value: "direct" }, "直连"),
  );
  sel.value = p.mode;
  const tone = p.kind === "unsupported" ? "err" : p.kind === "proxy" ? "ok" : "mute";
  const desc =
    p.mode === "direct" ? "忽略代理设置" : p.kind === "proxy" ? p.display : p.kind === "unsupported" ? `不支持 ${p.display}` : "未检测到代理";
  proxyBox.append(h("span", { class: `dot ${tone}` }), sel, h("span", { class: "mono mute", title: p.source ? `来源：${p.source}` : "" }, desc));
}

// ---------- 模型选择器（可搜索下拉） ----------
let closeOpenCombo: (() => void) | null = null;
document.addEventListener("mousedown", (e) => {
  if (closeOpenCombo && !(e.target as HTMLElement).closest(".combo")) closeOpenCombo();
});

function modelCombo(i: number, onPicked: () => void) {
  const s = state.slots[i];
  const input = h("input", { class: "mono", value: s.model, placeholder: "选择或输入模型名", spellcheck: "false", autocomplete: "off", role: "combobox", "aria-expanded": "false" });
  const list = h("div", { class: "pop", role: "listbox", hidden: true });
  let filter = "";
  let active = -1;
  let items: string[] = [];
  const close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    if (closeOpenCombo === close) closeOpenCombo = null;
  };
  const pick = (m: string) => {
    s.model = m;
    input.value = m;
    persist();
    close();
    onPicked();
  };
  const paint = () => {
    const q = filter.trim().toLowerCase();
    const match = (m: string) => !q || m.toLowerCase().includes(q);
    const site = s.models.filter(match);
    const quick = BENCH_QUICK_MODELS.filter((m: string) => !s.models.includes(m) && match(m));
    items = [...site, ...quick];
    if (active >= items.length) active = items.length - 1;
    const row = (m: string, idx: number) =>
      h(
        "div",
        { class: `opt${idx === active ? " active" : ""}${m === s.model ? " on" : ""}`, role: "option", "aria-selected": String(m === s.model), onmousedown: (e: Event) => (e.preventDefault(), pick(m)), onmousemove: () => active !== idx && ((active = idx), paint()) },
        h("span", { class: "mono" }, m),
        m === s.model ? icon("check", 13) : null,
      );
    const groups: Node[] = [];
    if (site.length) groups.push(h("div", { class: "grp" }, `站点模型 · ${site.length}`), ...site.map((m, k) => row(m, k)));
    if (quick.length) groups.push(h("div", { class: "grp" }, "常用"), ...quick.map((m, k) => row(m, site.length + k)));
    if (!items.length) groups.push(h("div", { class: "grp empty" }, q ? `没有匹配「${filter}」的模型，回车直接使用` : "暂无模型"));
    if (!s.models.length && !q) groups.push(h("div", { class: "pop-foot" }, "填好地址和 Key 后点「拉取模型」获取站点模型列表"));
    list.replaceChildren(...groups);
    list.querySelector(".opt.active")?.scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    if (!list.hidden) return;
    closeOpenCombo?.();
    filter = "";
    active = Math.max(-1, [...s.models, ...BENCH_QUICK_MODELS].indexOf(s.model));
    paint();
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    closeOpenCombo = close;
  };
  input.addEventListener("focus", () => (input.select(), open()));
  input.addEventListener("click", open);
  input.addEventListener("input", () => {
    s.model = input.value;
    filter = input.value;
    active = -1;
    persist();
    if (list.hidden) open();
    paint();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
      active = items.length ? (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length : -1;
      paint();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(active >= 0 && items[active] ? items[active] : input.value.trim());
    } else if (e.key === "Escape") close();
  });
  input.addEventListener("blur", () => setTimeout(close, 120));
  const toggle = h("button", { type: "button", class: "combo-btn", tabindex: "-1", "aria-label": "展开模型列表", onmousedown: (e: Event) => (e.preventDefault(), list.hidden ? (input.focus(), open()) : close()) });
  toggle.append(chevron());
  return { el: h("div", { class: "combo" }, input, toggle, list), repaint: () => !list.hidden && paint(), openList: () => (input.focus(), open()) };
}

function chevron() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: "14", height: "14", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", "m6 9 6 6 6-6");
  svg.append(p);
  return svg;
}

function segmented<T extends string>(options: { value: T; label: string }[], value: T, onPick: (v: T) => void, label: string) {
  const wrap = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
  const paint = (v: T) => {
    for (const b of wrap.children) {
      const on = (b as HTMLElement).dataset.v === v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    }
  };
  for (const o of options) wrap.append(h("button", { type: "button", role: "radio", "data-v": o.value, onclick: () => (paint(o.value), onPick(o.value)) }, o.label));
  paint(value);
  return { el: wrap, set: paint };
}

// ---------- 表单 ----------
const refs: { hint: HTMLElement; modelsMsg: HTMLElement; detectMsg: HTMLElement; protoSet: (p: Protocol) => void; profileRow: HTMLElement; combo: ReturnType<typeof modelCombo>; modelsBtn: HTMLButtonElement; detectBtn: HTMLButtonElement }[] = [];

function field(label: string, control: Node, opts: { action?: Node | null; msg?: Node | null } = {}) {
  return h("div", { class: "field" }, h("div", { class: "label-row" }, h("label", {}, label), opts.msg || h("span", { class: "inline-msg" }), opts.action || null), control);
}

const setMsg = (el: HTMLElement, text: string, tone: "" | "good" | "bad" = "") => {
  el.textContent = text;
  el.title = text;
  el.className = `inline-msg ${tone}`;
};

function slotBlock(i: number) {
  const s = state.slots[i];
  const hint = h("span", { class: "inline-msg" });
  const modelsMsg = h("span", { class: "inline-msg", title: s.modelsMsg }, s.modelsMsg);
  const detectMsg = h("span", { class: "inline-msg", title: s.detectMsg }, s.detectMsg);
  const profileSeg = segmented(
    [
      { value: "generic" as Profile, label: "通用请求" },
      { value: "claude_code" as Profile, label: "Claude Code" },
    ],
    s.profile,
    (v) => ((s.profile = v), persist(), updateCost()),
    "请求画像",
  );
  const profileRow = h("div", { class: "profile", title: "Claude Code 画像：带上 CLI 系统提示与缓存标记，模拟真实 Claude Code 渠道" }, h("span", { class: "mute small" }, "画像"), profileSeg.el);
  const syncProfile = () => (profileRow.hidden = s.protocol !== "messages");
  const protoSeg = segmented(PROTOCOLS, s.protocol, (v) => ((s.protocol = v), syncProfile(), persist()), "协议");
  syncProfile();
  const combo = modelCombo(i, () => {
    const hinted = suggestProtocolForModel(s.model) as Protocol;
    if (hinted === "messages" && s.protocol === "chat") ((s.protocol = hinted), protoSeg.set(hinted), syncProfile(), persist());
  });

  const keyInput = h("input", {
    class: "mono",
    type: s.showKey ? "text" : "password",
    value: s.key,
    placeholder: s.stored ? "留空即用凭据库里已保存的 Key" : "sk-…",
    autocomplete: "off",
    spellcheck: "false",
    oninput: (e: Event) => ((s.key = (e.target as HTMLInputElement).value), updateKeyHint(i)),
  });
  const eye = h("button", { type: "button", class: "in-btn", "aria-label": "显示或隐藏 Key" }, icon(s.showKey ? "eyeOff" : "eye"));
  eye.addEventListener("click", () => {
    s.showKey = !s.showKey;
    keyInput.type = s.showKey ? "text" : "password";
    eye.replaceChildren(icon(s.showKey ? "eyeOff" : "eye"));
  });

  const modelsBtn = btn(s.modelsBusy ? "拉取中…" : "拉取模型", {
    cls: "mini",
    ic: "refresh",
    disabled: s.modelsBusy,
    onclick: () => {
      s.modelsBusy = true;
      modelsBtn.disabled = true;
      setMsg(modelsMsg, "请求 /v1/models…");
      send({ type: "models", slot: i, base: s.base, key: s.key, protocol: s.protocol });
    },
  });
  const detectBtn = btn(s.detectBusy ? "探测中…" : "自动探测", {
    cls: "mini",
    ic: "zap",
    disabled: s.detectBusy,
    onclick: () => {
      s.detectBusy = true;
      detectBtn.disabled = true;
      setMsg(detectMsg, "依次尝试三种协议…");
      send({ type: "detect", slot: i, base: s.base, key: s.key, model: s.model });
    },
  });
  refs[i] = { hint, modelsMsg, detectMsg, protoSet: protoSeg.set, profileRow, combo, modelsBtn, detectBtn };
  updateKeyHint(i);

  const presets = state.discovered.length
    ? h(
        "div",
        { class: "presets" },
        h("span", { class: "mute small" }, "本机已配置"),
        ...state.discovered.map((d) =>
          h(
            "button",
            {
              type: "button",
              class: `preset${s.base === d.base ? " on" : ""}`,
              title: `${d.source}\n${d.base}`,
              onclick: () => {
                s.base = d.base;
                s.protocol = d.protocol;
                if (d.model) s.model = d.model;
                s.models = [];
                s.modelsMsg = "";
                s.detectMsg = "";
                persist();
                renderRail();
                send({ type: "keyStatus", slot: i, base: s.base });
              },
            },
            h("b", {}, d.source.replace(/（.*$/, "").replace(/\s*(用户设置|项目本地设置|项目设置|配置)$/, "")),
            h("span", { class: "mono" }, hostOfUrl(d.base)),
          ),
        ),
      )
    : null;

  return h(
    "div",
    { class: "slot" },
    presets,
    field(
      "API 地址",
      h("input", {
        class: "mono",
        type: "url",
        value: s.base,
        placeholder: "https://api.example.com",
        spellcheck: "false",
        oninput: (e: Event) => ((s.base = (e.target as HTMLInputElement).value), persist()),
        onchange: () => send({ type: "keyStatus", slot: i, base: s.base }),
      }),
    ),
    field("API Key", h("div", { class: "with-btn" }, keyInput, eye), {
      msg: hint,
      action: h(
        "label",
        { class: "switch", title: "勾选后开测时写入 VS Code SecretStorage（系统钥匙串）" },
        h("input", { type: "checkbox", checked: s.remember, onchange: (e: Event) => ((s.remember = (e.target as HTMLInputElement).checked), updateKeyHint(i)) }),
        h("span", { class: "track" }),
        "记住",
      ),
    }),
    field("模型", combo.el, { action: modelsBtn, msg: modelsMsg }),
    field("协议", h("div", { class: "proto-row" }, protoSeg.el, profileRow), { action: detectBtn, msg: detectMsg }),
  );
}

function updateKeyHint(i: number) {
  const s = state.slots[i];
  const r = refs[i];
  if (!r) return;
  r.hint.textContent = s.remember ? "开测时存入钥匙串" : s.stored ? (s.key ? "本次用输入的 Key" : "已保存，留空即用") : "只在内存，关面板即清空";
}

const costEl = h("div", { class: "cost" });
function updateCost() {
  const est = estimateTestCost({ ...state.checks, requests: state.requests, profile: state.slots[0].profile });
  const n = state.compare ? 2 : 1;
  costEl.replaceChildren(
    h("span", { class: "mute" }, "预计"),
    h("b", { class: "mono" }, `${fmtInt((est.estIn + est.estOut) * n)} Token`),
    h("i", {}),
    h("b", { class: "mono" }, `¥${(est.estCnyLow * n).toFixed(2)}–${(est.estCnyHigh * n).toFixed(2)}`),
    h("i", {}),
    h("span", { class: "mono mute" }, `约 ${est.estSec} 秒`),
  );
}

function stepTokens(id: StepId) {
  const only = Object.fromEntries(STEPS.map((s) => [s.id, s.id === id]));
  const e = estimateTestCost({ ...only, requests: state.requests, profile: state.slots[0].profile } as any);
  const t = e.estIn + e.estOut;
  return t >= 1000 ? `~${(t / 1000).toFixed(1)}k` : `~${t}`;
}

function stepper(label: string, key: "concurrency" | "requests", min: number, max: number) {
  const val = h("span", { class: "mono val" }, String(state[key]));
  const set = (d: number) => {
    state[key] = Math.max(min, Math.min(max, state[key] + d));
    val.textContent = String(state[key]);
    persist();
    updateCost();
  };
  return h(
    "div",
    { class: "stepper" },
    h("span", { class: "mute" }, label),
    h("div", { class: "stepper-ctl" }, btn("", { cls: "icon-btn", ic: "minus", onclick: () => set(-1), title: "减少" }), val, btn("", { cls: "icon-btn", ic: "plus", onclick: () => set(1), title: "增加" })),
  );
}

function card(no: string, title: string, right: Node | null, ...body: Child[]) {
  return h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", {}, h("span", { class: "no" }, no), title), right), ...body);
}

function renderRail() {
  const mode = segmented(
    [
      { value: "single", label: "单站" },
      { value: "compare", label: "A/B 对比" },
    ],
    state.compare ? "compare" : "single",
    (v) => ((state.compare = v === "compare"), persist(), renderRail()),
    "模式",
  );
  const tiles = h(
    "div",
    { class: "tiles" },
    ...STEPS.map((st) =>
      h(
        "label",
        { class: `tile${state.checks[st.id] ? " on" : ""}`, title: st.hint },
        h("input", {
          type: "checkbox",
          checked: state.checks[st.id],
          onchange: (e: Event) => {
            state.checks[st.id] = (e.target as HTMLInputElement).checked;
            (e.target as HTMLElement).closest(".tile")!.classList.toggle("on", state.checks[st.id]);
            persist();
            updateCost();
          },
        }),
        h("span", { class: "box" }, icon("check", 11)),
        h("b", {}, st.label),
        h("small", { class: "mono mute" }, stepTokens(st.id)),
      ),
    ),
  );
  updateCost();
  refs.length = 0;
  if (!state.compare) state.editSlot = 0;
  // A/B 对比用标签页切换编辑，表单高度与单站一致，左栏一屏放得下
  const tabs = state.compare
    ? h(
        "div",
        { class: "slot-tabs", role: "tablist" },
        ...[0, 1].map((i) => {
          const s = state.slots[i];
          const ready = Boolean(s.base.trim() && s.model.trim());
          return h(
            "button",
            { type: "button", role: "tab", class: state.editSlot === i ? "on" : "", "aria-selected": String(state.editSlot === i), onclick: () => ((state.editSlot = i), renderRail()) },
            h("span", { class: "badge" }, "AB"[i]),
            h("span", { class: "mono tab-host" }, hostOfUrl(s.base) || "未填写"),
            h("span", { class: `dot ${ready ? "ok" : ""}`, title: ready ? "地址与模型已填" : "还没填完" }),
          );
        }),
      )
    : null;
  rail.replaceChildren(
    card("01", "待测站点", mode.el, tabs, slotBlock(state.editSlot)),
    card("02", "检测项目", h("div", { class: "scale" }, stepper("并发", "concurrency", 1, 10), stepper("次数", "requests", 1, 20)), tiles),
    h(
      "div",
      { class: "actionbar" },
      state.error ? h("p", { class: "form-err", role: "alert" }, state.error) : null,
      h("div", { class: "action-row" }, costEl, h("button", { type: "button", class: state.running ? "primary stop" : "primary", onclick: start }, icon(state.running ? "stop" : "play", 14), h("span", {}, state.running ? "停止检测" : "开始检测"))),
    ),
  );
  if (state.running) {
    for (const el of rail.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, select, button")) {
      if (!el.classList.contains("stop")) el.disabled = true;
    }
  }
  renderProxy();
}

function start() {
  if (state.running) return send({ type: "stop" });
  state.error = "";
  const n = state.compare ? 2 : 1;
  send({
    type: "run",
    config: {
      slots: state.slots.slice(0, n).map((s) => ({ base: s.base.trim(), key: s.key, model: s.model.trim(), protocol: s.protocol, profile: s.profile, remember: s.remember })),
      checks: { ...state.checks },
      concurrency: state.concurrency,
      requests: state.requests,
    },
  });
}

// ---------- 报告 ----------
let raf = 0;
const scheduleStage = () => {
  if (!raf) raf = requestAnimationFrame(() => ((raf = 0), renderStage()));
};

function progressPct(i: number): number {
  const p = state.progress[i];
  if (!p) return 0;
  const total = state.planned.reduce((a, id) => a + (STEPS.find((s) => s.id === id)?.weight || 0), 0) || 1;
  let done = 0;
  for (const id of state.planned) {
    const w = STEPS.find((s) => s.id === id)?.weight || 0;
    if (p.stepDone[id]) done += w;
    else if (id === "speed" && p.activeStep === "speed") done += (w * state.runs[i].length) / Math.max(1, state.requests);
    else if (p.activeStep === id) done += w * 0.4;
  }
  return p.finishedAt ? 100 : Math.min(99, Math.round((done / total) * 100));
}

function metric(label: string, value: string, sub: Child = "", tone = "") {
  return h("div", { class: "metric" }, h("span", { class: "m-label" }, label), h("b", { class: `mono ${tone}` }, value), sub ? h("small", {}, sub) : null);
}

function rankTrack(p50: number, pct: number) {
  const samples = state.baseline.samples;
  const max = Math.max(p50, ...samples) * 1.08;
  const track = h("div", { class: "rank-track" });
  for (const s of samples) track.append(h("span", { class: "tick", css: { left: `${(s / max) * 100}%` } }));
  track.append(h("span", { class: "you", css: { left: `${(p50 / max) * 100}%` } }));
  return h(
    "div",
    { class: "rank" },
    h("div", { class: "rank-top" }, h("span", {}, "首字中位数 ", h("b", { class: "mono" }, fmtSec(p50)), "，快过 ", h("b", { class: "mono good" }, `${pct}%`), " 的收录站"), h("span", { class: "mute small" }, `基准 ${state.baseline.updated} · ${samples.length} 家`)),
    track,
    h("div", { class: "rank-axis mono mute" }, h("span", {}, "0s"), h("span", {}, fmtSec(max))),
  );
}

function waterfall(runs: RunSample[], expected: number, running: boolean) {
  if (!runs.length && !running) return null;
  const max = Math.max(1000, ...runs.map((r) => r.totalMs || 0));
  const byIndex = new Map(runs.map((r) => [r.index, r]));
  const rows: Node[] = [];
  for (let idx = 1; idx <= Math.max(expected, runs.length); idx++) {
    const r = byIndex.get(idx);
    const bar = h("div", { class: "bar" });
    let val: Node;
    if (!r) {
      bar.classList.add("pending");
      val = h("span", { class: "val mute" }, running ? "等待中…" : "未执行");
    } else if (r.ok) {
      const ttft = r.ttftMs || 0;
      bar.append(h("span", { class: "seg ttft", css: { width: `${(ttft / max) * 100}%` } }), h("span", { class: "seg gen", css: { width: `${(Math.max(0, (r.totalMs || 0) - ttft) / max) * 100}%` } }));
      val = h("span", { class: "val mono" }, h("b", {}, fmtSec(r.ttftMs)), h("span", { class: "mute" }, ` / ${fmtSec(r.totalMs)}`), r.tps ? h("span", { class: "mute" }, ` · ${r.tps} t/s`) : null);
    } else {
      bar.append(h("span", { class: "seg fail", css: { width: `${Math.max(3, ((r.totalMs || 0) / max) * 100)}%` } }));
      val = h("span", { class: "val bad", title: r.error }, r.error.slice(0, 48) || `HTTP ${r.status}`);
    }
    rows.push(h("div", { class: "wrow" }, h("span", { class: "idx mono mute" }, `#${idx}`), bar, val));
  }
  return h(
    "div",
    { class: "block" },
    h("div", { class: "block-head" }, h("h4", {}, "逐次瀑布"), h("span", { class: "legend mute" }, h("i", { class: "sw ttft" }), "首字等待", h("i", { class: "sw gen" }), "生成输出")),
    h("div", { class: "waterfall" }, ...rows),
  );
}

function diag(title: string, tone: string, value: string, note = "") {
  return h("div", { class: `diag ${tone}` }, h("div", { class: "diag-top" }, h("span", { class: "dot" }), h("span", {}, title)), h("b", {}, value), note ? h("small", {}, note) : null);
}
const toneOf = (s: string | undefined) => (s === "ok" ? "ok" : s === "warn" ? "warn" : s === "mute" || s === "unknown" ? "mute" : "err");

function otterBlock(r: Record<string, any>) {
  const o = r.otter;
  if (!o) return null;
  const mine =
    o.ok && o.svg
      ? h("img", { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(o.svg)}`, alt: "本次模型现场绘制的水獭骑车 SVG" })
      : h("div", { class: "empty bad" }, o.error || "未生成");
  const ref = state.refOtter.uri ? h("img", { src: state.refOtter.uri, alt: "满血标杆水獭 SVG" }) : h("div", { class: "empty" }, "无标杆图");
  return h(
    "div",
    { class: "block" },
    h("div", { class: "block-head" }, h("h4", {}, "水獭骑车 SVG"), h("span", { class: "mute small" }, "看构图、线条与细节是否缩水")),
    h(
      "div",
      { class: "otter" },
      h("figure", {}, mine, h("figcaption", {}, h("span", {}, "本次"), h("span", { class: "mono mute" }, o.ok ? `${r.model} · ${fmtSec(o.totalMs)} · ${(o.svgBytes / 1024).toFixed(1)} KB` : r.model))),
      h("figure", {}, ref, h("figcaption", {}, h("span", {}, "满血标杆"), h("span", { class: "mono mute" }, `${state.refOtter.model} · ${state.refOtter.at}`))),
    ),
  );
}

function statusPill(i: number) {
  const p = state.progress[i];
  const r = state.reports[i];
  if (!p) return null;
  if (!p.finishedAt) return h("span", { class: "pill run" }, h("span", { class: "spin" }), p.stage || "检测中…");
  const failed = p.stage.includes("跳过") || r?.speed?.okCount === 0;
  if (p.stage === "已停止") return h("span", { class: "pill mute" }, "已停止");
  return failed ? h("span", { class: "pill bad" }, icon("x", 12), "未通过") : h("span", { class: "pill good" }, icon("check", 12), "完成");
}

function reportCard(i: number) {
  const r = state.reports[i];
  const p = state.progress[i];
  if (!r && !p) return null;
  const runs = r?.runs?.length ? (r.runs as RunSample[]) : state.runs[i];
  const host = hostOfUrl(r?.base || state.slots[i].base);
  const speed = r?.speed;
  const pct = speed?.ttftP50 != null && state.baseline.samples.length ? ttftPercentile(speed.ttftP50, state.baseline.samples) : null;
  const fields = r ? summarizeProtocolFields(r) : null;
  const elapsed = r?.finishedAt ? (r.finishedAt - r.startedAt) / 1000 : p ? ((p.finishedAt || Date.now()) - p.startedAt) / 1000 : 0;
  const running = Boolean(p && !p.finishedAt);

  const timeline = h(
    "ol",
    { class: "timeline" },
    ...state.planned.map((id) => {
      const st = p?.stepDone[id] || (p?.activeStep === id ? "active" : "pending");
      return h("li", { class: st }, h("span", { class: "tl-dot" }, st === "ok" ? icon("check", 9) : st === "err" ? icon("x", 9) : null), STEPS.find((s) => s.id === id)!.label);
    }),
  );
  const diags = r
    ? [
        r.hidden ? diag("隐藏提示词", toneOf(r.hidden.status), r.hidden.inTokens != null ? `${r.hidden.inTokens} tok` : "—", r.hidden.label) : null,
        r.tools ? diag("Tools 调用", r.tools.toolsOk ? "ok" : "err", r.tools.toolsOk ? "正常" : "异常", r.tools.note) : null,
        r.cache ? diag("Prompt Cache", r.cache.hitOk ? "ok" : r.cache.ok ? "warn" : "err", r.cache.hitOk ? fmtPct(r.cache.hitRate) : "未命中", r.cache.note || r.cache.error) : null,
        r.thinking ? diag("思维签名", toneOf(r.thinking.status), r.thinking.label, r.thinking.note) : null,
        fields && (speed || r.hidden || r.tools || r.otter) ? diag("回传模型", toneOf(fields.modelCheck.status), fields.returnedModel || "—", fields.modelCheck.label) : null,
        fields && (speed || r.hidden)
          ? diag(
              "协议字段",
              fields.hasUsage ? "ok" : "warn",
              fields.hasUsage ? "usage 完整" : "缺 usage",
              [fields.finishReason && `finish: ${fields.finishReason}`, fields.responseId && "有 response id", fields.systemFingerprint && `fp: ${fields.systemFingerprint.slice(0, 18)}`, fields.serviceTier && `tier: ${fields.serviceTier}`].filter(Boolean).join(" · "),
            )
          : null,
      ].filter(Boolean)
    : [];

  return h(
    "article",
    { class: "report" },
    h(
      "header",
      { class: "report-head" },
      h(
        "div",
        { class: "report-id" },
        state.activeSlots > 1 ? h("span", { class: "badge" }, "AB"[i]) : null,
        h("div", {}, h("h3", { class: "mono" }, host || "—"), h("p", { class: "mute small mono" }, r ? `${r.model} · ${r.protocol}${r.profile === "claude_code" ? " · Claude Code 画像" : ""}` : "")),
      ),
      h("div", { class: "report-status" }, statusPill(i), h("span", { class: "mono mute small" }, `${elapsed.toFixed(1)}s${p?.bytes ? ` · ${(p.bytes / 1024).toFixed(1)} KB` : ""}`)),
    ),
    running ? h("div", { class: "progress" }, h("span", { css: { width: `${progressPct(i)}%` } })) : null,
    timeline,
    speed
      ? h(
          "div",
          { class: "metrics" },
          metric("成功率", `${speed.okCount}/${speed.totalCount}`, fmtPct(speed.successRate), speed.successRate === 1 ? "good" : speed.okCount ? "warnc" : "bad"),
          metric("首字 P50", fmtSec(speed.ttftP50), pct != null ? h("span", { class: "good" }, `快过 ${pct}%`) : ""),
          metric("首字 P95", fmtSec(speed.ttftP95), speed.ttftJitter != null ? `抖动 ${fmtSec(speed.ttftJitter)}` : ""),
          metric("平均输出", speed.avgTps != null ? `${speed.avgTps}` : "—", speed.avgTps != null ? "tok/s" : ""),
        )
      : null,
    speed?.ttftP50 != null && pct != null ? rankTrack(speed.ttftP50, pct) : null,
    speed?.okCount === 0 && speed.lastError ? h("p", { class: "callout bad" }, speed.lastError) : null,
    state.planned.includes("speed") ? waterfall(runs, Math.max(1, Math.min(20, state.requests)), running) : null,
    diags.length ? h("div", { class: "block" }, h("div", { class: "block-head" }, h("h4", {}, "真伪与协议诊断")), h("div", { class: "diags" }, ...(diags as Node[]))) : null,
    r ? otterBlock(r) : null,
  );
}

function emptyState() {
  const step = (no: string, title: string, text: string) => h("li", {}, h("span", { class: "no" }, no), h("div", {}, h("b", {}, title), h("p", { class: "mute" }, text)));
  return h(
    "div",
    { class: "card empty-state" },
    h("span", { class: "brand-tile lg" }, icon("scan", 26)),
    h("h3", {}, "还没有检测结果"),
    h("p", { class: "mute" }, "插件在 VS Code 扩展宿主里直接请求目标站，不受浏览器跨域限制，也不经过任何云端代发。"),
    h("ol", { class: "steps" }, step("1", "填地址和 Key", "本机 Claude Code / Codex 配置过的地址会自动列出"), step("2", "选模型和协议", "可拉取站点模型列表，拿不准协议就点「自动探测」"), step("3", "开始检测", "实时显示瀑布图，完成后可复制 Markdown 报告")),
  );
}

function renderStage() {
  const n = state.activeSlots;
  const cards = Array.from({ length: n }, (_, i) => reportCard(i)).filter(Boolean) as HTMLElement[];
  const hasReport = state.reports.some(Boolean) && !state.running;
  const banner = state.banner
    ? h(
        "div",
        { class: `banner ${state.banner.kind}`, role: "status" },
        icon(state.banner.kind === "ok" ? "check" : state.banner.kind === "err" ? "x" : "shield", 15),
        h("div", {}, h("b", {}, state.banner.title), h("span", { class: "mute" }, state.banner.text)),
        hasReport ? h("div", { class: "banner-actions" }, btn("复制报告", { cls: "mini", ic: "copy", onclick: () => send({ type: "copyMarkdown" }) })) : null,
      )
    : null;
  stage.replaceChildren(
    ...((cards.length ? [banner, h("div", { class: "reports" }, ...cards)] : [emptyState()]).filter(Boolean) as Node[]),
    h(
      "footer",
      { class: "stage-foot" },
      h(
        "div",
        { class: "row" },
        btn("复制 Markdown", { cls: "btn", ic: "copy", disabled: !hasReport, onclick: () => send({ type: "copyMarkdown" }) }),
        btn("导出 .md", { cls: "btn", ic: "download", disabled: !hasReport, onclick: () => send({ type: "exportMarkdown" }) }),
        btn("清空已保存的 Key", { cls: "link", ic: "trash", onclick: () => send({ type: "forgetKeys" }) }),
      ),
      h(
        "div",
        { class: "links" },
        h("a", { href: "#", onclick: (e: Event) => (e.preventDefault(), send({ type: "openLink", which: "relay" })) }, "全网中转站比价与 7 日实测榜", icon("external", 11)),
        h("a", { href: "#", onclick: (e: Event) => (e.preventDefault(), send({ type: "openLink", which: "bench" })) }, "打开网页版生成分享图", icon("external", 11)),
      ),
    ),
  );
}

function summarize(): typeof state.banner {
  const reps = state.reports.slice(0, state.activeSlots).filter(Boolean) as Record<string, any>[];
  if (!reps.length) return null;
  const secs = Math.max(...reps.map((r) => (r.finishedAt - r.startedAt) / 1000));
  const parts = reps.map((r) => {
    const host = hostOfUrl(r.base);
    const sp = r.speed;
    const bits = [sp ? `成功 ${sp.okCount}/${sp.totalCount}` : "", sp?.ttftP50 != null ? `首字 ${fmtSec(sp.ttftP50)}` : "", sp?.avgTps != null ? `${sp.avgTps} t/s` : ""].filter(Boolean);
    return `${reps.length > 1 ? `${host}：` : ""}${bits.join(" · ") || "已完成所选检测"}`;
  });
  const failed = reps.some((r) => r.speed && r.speed.okCount === 0);
  return { kind: failed ? "err" : "ok", title: failed ? `检测结束，有站点测速全部失败 · 用时 ${secs.toFixed(1)}s` : `检测完成 · 用时 ${secs.toFixed(1)}s`, text: parts.join("；") };
}

let toastTimer = 0;
function toast(text: string) {
  toastEl.textContent = text;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), 2400);
}

let ticker = 0;
window.addEventListener("message", (e: MessageEvent<HostMessage>) => {
  const m = e.data;
  switch (m?.type) {
    case "init":
      state.discovered = m.discovered;
      state.proxy = m.proxy;
      state.baseline = m.baseline;
      state.refOtter = m.refOtter;
      if (m.compare) state.compare = true;
      if (!state.slots[0].base && m.discovered[0]) {
        const d = m.discovered[0];
        Object.assign(state.slots[0], { base: d.base, protocol: d.protocol, ...(d.model ? { model: d.model } : {}) });
      }
      renderRail();
      renderStage();
      state.slots.forEach((s, i) => s.base && send({ type: "keyStatus", slot: i, base: s.base }));
      break;
    case "mode":
      state.compare = m.compare;
      persist();
      renderRail();
      break;
    case "proxy":
      state.proxy = m.proxy;
      renderProxy();
      break;
    case "keyStatus":
      state.slots[m.slot].stored = m.stored;
      updateKeyHint(m.slot);
      break;
    case "models": {
      const s = state.slots[m.slot];
      s.modelsBusy = false;
      s.models = m.models;
      s.modelsMsg = m.error || `${m.models.length} 个模型`;
      const r = refs[m.slot];
      if (r) {
        r.modelsBtn.disabled = false;
        setMsg(r.modelsMsg, s.modelsMsg, m.error ? "bad" : "good");
        if (!m.error && m.models.length) r.combo.openList();
      }
      break;
    }
    case "detect": {
      const s = state.slots[m.slot];
      s.detectBusy = false;
      s.detectMsg = m.message;
      if (m.protocol) s.protocol = m.protocol;
      persist();
      const r = refs[m.slot];
      if (r) {
        r.detectBtn.disabled = false;
        setMsg(r.detectMsg, m.message, m.protocol ? "good" : "bad");
        r.protoSet(s.protocol);
        r.profileRow.hidden = s.protocol !== "messages";
      }
      break;
    }
    case "start":
      state.running = true;
      state.error = "";
      state.banner = null;
      state.activeSlots = m.slots;
      state.planned = m.planned;
      state.reports = [null, null];
      state.runs = [[], []];
      state.progress = [null, null];
      for (let i = 0; i < m.slots; i++) state.progress[i] = { stage: "准备中…", activeStep: "", stepDone: {}, bytes: 0, startedAt: Date.now(), finishedAt: 0 };
      renderRail();
      renderStage();
      if (window.innerWidth < 980) stage.scrollIntoView({ behavior: "smooth", block: "start" });
      clearInterval(ticker);
      ticker = window.setInterval(scheduleStage, 250);
      break;
    case "progress": {
      const p = state.progress[m.slot];
      if (!p) break;
      Object.assign(p, { stage: m.stage, activeStep: m.activeStep, stepDone: m.stepDone, bytes: m.bytes });
      if (m.run) state.runs[m.slot] = [...state.runs[m.slot], m.run];
      if (!m.activeStep && (m.stage === "完成" || m.stage === "已停止" || m.stage.includes("跳过"))) p.finishedAt = Date.now();
      scheduleStage();
      break;
    }
    case "report":
      state.reports[m.slot] = m.report;
      scheduleStage();
      break;
    case "done":
      state.running = false;
      clearInterval(ticker);
      for (const p of state.progress) if (p && !p.finishedAt) p.finishedAt = Date.now();
      state.banner = m.aborted ? { kind: "warn", title: "已停止检测", text: "已完成的检测项结果保留在下方" } : summarize();
      renderRail();
      renderStage();
      if (state.banner) toast(state.banner.title);
      break;
    case "error":
      state.error = m.message;
      if (m.slot != null && state.compare) state.editSlot = m.slot;
      renderRail();
      break;
    case "toast":
      toast(m.text);
      break;
  }
});

renderRail();
renderStage();
send({ type: "ready" });
