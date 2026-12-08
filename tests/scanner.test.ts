import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverBaseUrls, extractJsonStrings, extractTomlStrings } from "../src/scanner.ts";
import { FAKE_KEY } from "./mock-relay.ts";

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "relaybench-"));
  mkdirSync(join(home, ".claude"));
  mkdirSync(join(home, ".codex"));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      env: {
        ANTHROPIC_API_KEY: FAKE_KEY,
        ANTHROPIC_AUTH_TOKEN: FAKE_KEY,
        ANTHROPIC_BASE_URL: "https://u:p@claude-relay.example/api?k=1",
        ANTHROPIC_MODEL: "claude-sonnet-5-5",
      },
      apiKeyHelper: `echo ${FAKE_KEY}`,
    }, null, 2),
  );
  writeFileSync(
    join(home, ".codex", "config.toml"),
    [
      'model = "gpt-6-astra"',
      'model_provider = "relay"',
      `experimental_bearer_token = "${FAKE_KEY}"`,
      "",
      "[model_providers.relay]",
      'name = "Relay"',
      'base_url = "https://codex-relay.example/v1"',
      'wire_api = "responses"',
      `http_headers = { "Authorization" = "Bearer ${FAKE_KEY}" }`,
      "",
      "[model_providers.old]",
      `base_url = 'https://old-relay.example/v1'   # comment ${FAKE_KEY}`,
      'wire_api = "chat"',
      "",
      "[profiles.x]",
      `inline = { base_url_hint = "${FAKE_KEY}" }`,
    ].join("\n"),
  );
  return home;
}

test("只读发现：Claude Code / Codex / 环境变量的 Base URL，结果不含任何 Key", async () => {
  const home = fixture();
  const env = { ANTHROPIC_BASE_URL: "https://env-relay.example", OPENAI_API_KEY: FAKE_KEY, OPENAI_BASE_URL: "" };
  const found = await discoverBaseUrls({ home, env });
  assert.deepEqual(
    found.map((d) => [d.base, d.protocol, d.model || ""]),
    [
      ["https://claude-relay.example/api", "messages", "claude-sonnet-5-5"],
      ["https://codex-relay.example/v1", "responses", "gpt-6-astra"],
      ["https://old-relay.example/v1", "chat", ""],
      ["https://env-relay.example", "messages", ""],
    ],
  );
  assert.ok(!JSON.stringify(found).includes(FAKE_KEY), "发现结果里出现了 Key");
  assert.ok(!JSON.stringify(found).includes("u:p@"), "地址里的账号密码应被去掉");
});

test("字节级提取只解码白名单键的值", () => {
  const buf = Buffer.from(`{"ANTHROPIC_API_KEY":"${FAKE_KEY}","x":"ANTHROPIC_BASE_URL","ANTHROPIC_BASE_URL" : "https:\\/\\/a.example"}`);
  assert.deepEqual(extractJsonStrings(buf, ["ANTHROPIC_BASE_URL"]), { ANTHROPIC_BASE_URL: "https://a.example" });
  const toml = Buffer.from(`model_provider = "a"\nmodel = "m"\nbase_url="https://b.example"\n[model_providers."a b"]\nbase_url = "https://c.example"\n`);
  assert.deepEqual(extractTomlStrings(toml, ["base_url", "model"]), [
    { section: "", key: "model", value: "m" },
    { section: "", key: "base_url", value: "https://b.example" },
    { section: "model_providers.a b", key: "base_url", value: "https://c.example" },
  ]);
});

test("扫描器源码不整体解析配置文件、不遍历环境变量", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/scanner.ts", import.meta.url), "utf8");
  assert.ok(!/JSON\.parse\(\s*(?:buf|toml|raw|text)/.test(src), "不应 JSON.parse 整个文件");
  assert.ok(!/readFile\([^)]*["']utf-?8["']/.test(src), "不应以字符串读取整个配置文件");
  assert.ok(!/Object\.(?:keys|entries)\(\s*(?:env|process\.env)/.test(src), "不应遍历环境变量");
  assert.ok(!/console\.|appendLine/.test(src), "扫描器不打日志");
});
