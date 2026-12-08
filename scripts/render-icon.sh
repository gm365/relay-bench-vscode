#!/usr/bin/env bash
# 用本机 Chrome 无头模式把 media/icon.svg 渲染成 icon.png（256×256，商店要求 ≥128px）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHROME="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cat >"$TMP/i.html" <<HTML
<html><body style="margin:0;background:transparent">$(sed 1d "$ROOT/media/icon.svg")</body></html>
HTML
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 \
  --user-data-dir="$TMP/profile" --window-size=256,256 --screenshot="$ROOT/icon.png" "file://$TMP/i.html" >/dev/null 2>&1
file "$ROOT/icon.png"
