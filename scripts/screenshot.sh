#!/usr/bin/env bash
# 用本机 Chrome 无头模式截取 dist/preview-*.html（scripts/preview.ts 生成）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHROME="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$ROOT/media"
for theme in dark light; do
  TMP="$(mktemp -d)"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --user-data-dir="$TMP" \
    --virtual-time-budget=3000 --window-size="${WIDTH:-1280},${HEIGHT:-2000}" --screenshot="$ROOT/media/report-$theme.png" "file://$ROOT/dist/preview-$theme.html" >/dev/null 2>&1
  rm -rf "$TMP"
  echo "media/report-$theme.png"
done
