// Webview ↔ 扩展宿主消息协议。约定：宿主发往 Webview 的任何消息都不含 API Key。
import type { Discovered, Protocol } from "./scanner.ts";

export type Profile = "generic" | "claude_code";
export type StepId = "speed" | "hidden" | "tools" | "cache" | "thinking" | "otter";
export type StepState = "ok" | "err";

export interface SlotInput {
  base: string;
  /** 留空时宿主改用 SecretStorage 里已记住的 Key */
  key: string;
  model: string;
  protocol: Protocol;
  profile: Profile;
  remember?: boolean;
}

export interface Checks {
  speed: boolean;
  hidden: boolean;
  tools: boolean;
  cache: boolean;
  thinking: boolean;
  otter: boolean;
}

export interface RunConfig {
  slots: SlotInput[];
  checks: Checks;
  concurrency: number;
  requests: number;
}

export interface RunSample {
  index: number;
  ok: boolean;
  status: number;
  ttftMs: number | null;
  totalMs: number | null;
  tps: number | null;
  outTokens: number | null;
  error: string;
}

export interface ProxyInfo {
  mode: "system" | "direct";
  /** 不含账号密码 */
  display: string;
  source: string;
  kind: "direct" | "proxy" | "unsupported";
}

export type WebviewMessage =
  | { type: "ready" }
  | { type: "run"; config: RunConfig }
  | { type: "stop" }
  | { type: "models"; slot: number; base: string; key: string; protocol: Protocol }
  | { type: "detect"; slot: number; base: string; key: string; model: string }
  | { type: "keyStatus"; slot: number; base: string }
  | { type: "forgetKeys" }
  | { type: "setProxyMode"; mode: "system" | "direct" }
  | { type: "copyMarkdown" }
  | { type: "exportMarkdown" }
  | { type: "openLink"; which: "relay" | "bench" };

export type HostMessage =
  | {
      type: "init";
      discovered: Discovered[];
      proxy: ProxyInfo;
      baseline: { updated: string; samples: number[] };
      refOtter: { uri: string; model: string; at: string };
      compare: boolean;
    }
  | { type: "mode"; compare: boolean }
  | { type: "proxy"; proxy: ProxyInfo }
  | { type: "keyStatus"; slot: number; stored: boolean }
  | { type: "models"; slot: number; models: string[]; error: string }
  | { type: "detect"; slot: number; protocol: Protocol | null; message: string }
  | { type: "start"; slots: number; planned: StepId[] }
  | { type: "progress"; slot: number; stage: string; activeStep: StepId | ""; stepDone: Partial<Record<StepId, StepState>>; bytes: number; run?: RunSample }
  | { type: "report"; slot: number; report: Record<string, unknown> }
  | { type: "done"; aborted: boolean }
  | { type: "error"; slot: number | null; message: string }
  | { type: "toast"; text: string };
