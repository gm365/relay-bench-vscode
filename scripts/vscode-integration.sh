#!/usr/bin/env bash
# 在本机已安装的 VS Code 里跑集成测试（临时用户目录、扩展目录与配置夹具，不影响日常配置）。
# 要求：VS Code 未在运行；会短暂弹出一个窗口。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CODE="${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/user" "$TMP/ext" "$TMP/claude" "$TMP/codex"
# 夹具：带明显标记的假 Key，验收它不出现在任何输出里
cat >"$TMP/claude/settings.json" <<JSON
{"env":{"ANTHROPIC_API_KEY":"sk-fake-never-read-123","ANTHROPIC_AUTH_TOKEN":"sk-fake-never-read-123","ANTHROPIC_BASE_URL":"https://fixture-relay.example/api"}}
JSON
printf 'model_provider = "x"\nexperimental_bearer_token = "sk-fake-never-read-123"\n[model_providers.x]\nbase_url = "https://fixture-codex.example/v1"\n' >"$TMP/codex/config.toml"
# 在 Electron 应用（如 IDE 内置终端）里运行时会继承 ELECTRON_RUN_AS_NODE，导致 VS Code 以纯 Node 方式启动
env -u ELECTRON_RUN_AS_NODE RELAYBENCH_TEST=1 CLAUDE_CONFIG_DIR="$TMP/claude" CODEX_HOME="$TMP/codex" \
  "$CODE" --user-data-dir="$TMP/user" --extensions-dir="$TMP/ext" --disable-extensions \
  --disable-workspace-trust --skip-welcome --skip-release-notes \
  --extensionDevelopmentPath="$ROOT" --extensionTestsPath="$ROOT/test/integration.cjs" >"$TMP/log" 2>&1 || { tail -40 "$TMP/log"; exit 1; }
grep "RELAYBENCH_REPORT" "$TMP/log"
if grep -q "sk-fake-never-read-123" "$TMP/log"; then echo "FAIL: 假 Key 出现在 VS Code 日志里"; exit 1; fi
