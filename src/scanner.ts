// Base URL 只读发现：从 Claude Code / Codex 配置与环境变量里找中转站地址，预填表单。
//
// 红线：这些文件里通常有 API Key / Token。这里按字节扫描，只在白名单键名后解码「值」本身，
// 其他内容始终停留在 Buffer 里、从不转成 JS 字符串，也不 JSON.parse / TOML 解析整个文件；
// 环境变量只按名字取白名单键，不遍历 process.env。
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { cleanBaseForDisplay } from "./url.ts";

export type Protocol = "chat" | "messages" | "responses";

export interface Discovered {
  source: string;
  base: string;
  model?: string;
  protocol: Protocol;
}

/** 允许解码的键名，其他一律不读 */
export const CLAUDE_KEYS = ["ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL"] as const;
export const CODEX_KEYS = ["base_url", "wire_api", "model", "model_provider"] as const;
export const ENV_KEYS = ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL"] as const;

const QUOTE = 0x22;
const APOS = 0x27;
const BACKSLASH = 0x5c;
const isWs = (b: number) => b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a;

/** 从 i 开始跳过空白后期望字符 ch，返回其后位置；不符返回 -1 */
function expect(buf: Buffer, i: number, ch: number, allowNewline = true): number {
  while (i < buf.length && (allowNewline ? isWs(buf[i]) : buf[i] === 0x20 || buf[i] === 0x09)) i++;
  return buf[i] === ch ? i + 1 : -1;
}

/** 读取从 start 开始、以 quote 结束的字符串值（start 指向开引号之后），只解码这一段 */
function readQuoted(buf: Buffer, start: number, quote: number, maxLen = 2048): string | null {
  let i = start;
  while (i < buf.length && i - start <= maxLen) {
    if (buf[i] === 0x0a) return null;
    if (quote === QUOTE && buf[i] === BACKSLASH) {
      i += 2;
      continue;
    }
    if (buf[i] === quote) {
      const raw = buf.subarray(start, i).toString("utf8");
      if (quote === APOS) return raw;
      try {
        return JSON.parse(`"${raw}"`);
      } catch {
        return null;
      }
    }
    i++;
  }
  return null;
}

/** settings.json：找 "KEY" 后紧跟 : "value" 的位置，只解码 value */
export function extractJsonStrings(buf: Buffer, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const needle = Buffer.from(`"${key}"`);
    let from = 0;
    while (from < buf.length) {
      const at = buf.indexOf(needle, from);
      if (at < 0) break;
      from = at + needle.length;
      const colon = expect(buf, from, 0x3a);
      if (colon < 0) continue;
      const open = expect(buf, colon, QUOTE);
      if (open < 0) continue;
      const val = readQuoted(buf, open, QUOTE);
      if (val != null) out[key] = val.trim();
    }
  }
  return out;
}

export interface TomlHit {
  section: string;
  key: string;
  value: string;
}

/** config.toml：逐行看行首；表头行（[...]）可整行解码，键值行只在白名单键名后解码引号内的值 */
export function extractTomlStrings(buf: Buffer, keys: readonly string[]): TomlHit[] {
  const hits: TomlHit[] = [];
  const needles = keys.map((k) => ({ key: k, bytes: Buffer.from(k) }));
  let section = "";
  let start = 0;
  while (start < buf.length) {
    let end = buf.indexOf(0x0a, start);
    if (end < 0) end = buf.length;
    let i = start;
    while (i < end && (buf[i] === 0x20 || buf[i] === 0x09)) i++;
    if (buf[i] === 0x5b) {
      const header = buf.subarray(i, end).toString("utf8").match(/^\[\s*([^\]#]+?)\s*\]/);
      section = header ? header[1].replace(/["']/g, "") : section;
    } else {
      for (const n of needles) {
        if (!buf.subarray(i, i + n.bytes.length).equals(n.bytes)) continue;
        const after = buf[i + n.bytes.length];
        if (after !== 0x20 && after !== 0x09 && after !== 0x3d) continue;
        const eq = expect(buf, i + n.bytes.length, 0x3d, false);
        if (eq < 0) continue;
        let j = eq;
        while (j < end && (buf[j] === 0x20 || buf[j] === 0x09)) j++;
        if (buf[j] !== QUOTE && buf[j] !== APOS) continue;
        const val = readQuoted(buf, j + 1, buf[j]);
        if (val != null) hits.push({ section, key: n.key, value: val.trim() });
      }
    }
    start = end + 1;
  }
  return hits;
}

async function readBuf(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch {
    return null;
  }
}

export interface ScanOptions {
  home?: string;
  claudeDir?: string;
  codexHome?: string;
  workspaceFolders?: string[];
  env?: Record<string, string | undefined>;
}

export async function discoverBaseUrls(opts: ScanOptions = {}): Promise<Discovered[]> {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const claudeDir = opts.claudeDir ?? (env.CLAUDE_CONFIG_DIR || join(home, ".claude"));
  const codexHome = opts.codexHome ?? (env.CODEX_HOME || join(home, ".codex"));
  const found: Discovered[] = [];
  const push = (d: Discovered) => {
    const base = cleanBaseForDisplay(d.base);
    if (!base) return;
    if (found.some((x) => x.base === base && x.protocol === d.protocol)) return;
    found.push({ ...d, base, ...(d.model ? { model: d.model.slice(0, 120) } : {}) });
  };

  const claudeFiles = [
    { file: join(claudeDir, "settings.json"), label: "Claude Code 用户设置" },
    ...(opts.workspaceFolders || []).flatMap((f) => [
      { file: join(f, ".claude", "settings.local.json"), label: "Claude Code 项目本地设置" },
      { file: join(f, ".claude", "settings.json"), label: "Claude Code 项目设置" },
    ]),
  ];
  for (const { file, label } of claudeFiles) {
    const buf = await readBuf(file);
    if (!buf) continue;
    const v = extractJsonStrings(buf, CLAUDE_KEYS);
    buf.fill(0);
    if (v.ANTHROPIC_BASE_URL) push({ source: label, base: v.ANTHROPIC_BASE_URL, model: v.ANTHROPIC_MODEL, protocol: "messages" });
  }

  const toml = await readBuf(join(codexHome, "config.toml"));
  if (toml) {
    const hits = extractTomlStrings(toml, CODEX_KEYS);
    toml.fill(0);
    const top = (k: string) => hits.find((h) => h.section === "" && h.key === k)?.value;
    const model = top("model");
    const active = top("model_provider");
    const providers = new Map<string, { base?: string; wire?: string }>();
    for (const h of hits) {
      const m = h.section.match(/^model_providers\.(.+)$/);
      if (!m) continue;
      const p = providers.get(m[1]) || {};
      if (h.key === "base_url") p.base = h.value;
      if (h.key === "wire_api") p.wire = h.value;
      providers.set(m[1], p);
    }
    const ordered = [...providers.entries()].sort(([a], [b]) => Number(b === active) - Number(a === active));
    for (const [id, p] of ordered) {
      if (!p.base) continue;
      push({
        source: `Codex 配置（${id}${id === active ? "，当前使用" : ""}）`,
        base: p.base,
        model: id === active ? model : undefined,
        protocol: p.wire === "chat" ? "chat" : "responses",
      });
    }
  }

  for (const k of ENV_KEYS) {
    const v = String(env[k] || "").trim();
    if (v) push({ source: `环境变量 ${k}`, base: v, protocol: k === "ANTHROPIC_BASE_URL" ? "messages" : "chat" });
  }
  return found;
}
