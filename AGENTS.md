# AGENTS.md

AI 中转站检测（RelayBench）VS Code 插件：TypeScript + esbuild，undici 打进 `dist/extension.cjs`。发布见 `docs/publishing.md`。

## 必须遵守

- **公开仓库**：不提交任何内部资料（私有仓库名与路径、内部表结构、运营备注、令牌）。离线基准 `assets/baseline.json` 只含匿名数字，由维护者在上游生成后覆盖。
- **引擎单一上游**：`engine/relay-bench.js` 是 shuita.xyz/bench 诊断引擎的原样副本，只能 `npm run sync-engine -- <路径>` 同步，禁止就地改（`tests/engine.test.ts` 校验哈希）。
- **禁止云端代发**：调用引擎一律 `transport: "direct"`，源码不得引用 `bench-proxy` / `resolveBenchProxyUrl`（测试守卫）。
- **Key 红线**：宿主发往 Webview 的消息、报告、Markdown、日志都不能含 Key（`runner.ts` 的 `scrub` 兜底上游回显）。Key 只在 Webview 内存或用户勾选后的 `SecretStorage`；不进 `setState`、`globalState`、设置或文件。
- **只读发现**：`src/scanner.ts` 按字节扫描，只解码白名单键（`CLAUDE_KEYS` / `CODEX_KEYS` / `ENV_KEYS`）的值；禁止 `JSON.parse` 或字符串方式读取整个配置文件、禁止遍历 `process.env`。
- **不自动探测**：激活和打开面板都不发网络请求，检测由用户点击触发。
- **外链**：只有 `homepage`（`https://shuita.xyz/bench`）和报告页两个不带参数的外链（`/relay`、`/bench`）。
- **Webview 安全**：严格 CSP（nonce 脚本，禁 style 属性，动态尺寸用 `h(..., { css: {...} })` 走 CSSOM），渲染只用 `textContent`，模型 SVG 经引擎消毒后以 `<img src="data:">` 显示。
- `vscode` API 只在 `src/extension.ts` 用，其余模块保持纯函数可单测。
- 新增依赖须选发布满 7 天的版本并锁定精确版本。

## 验证

```bash
npm run check                 # tsc + node --test（Node ≥ 22.18 直接跑 .ts）+ esbuild
npm run test:integration      # 真实 VS Code 扩展宿主（临时目录，含假 Key 夹具）
npm run package               # 产出 dist/*.vsix
node scripts/preview.ts && bash scripts/screenshot.sh   # 深浅主题离线预览截图 → media/（带与真实 Webview 相同的 CSP）
```

在 Electron 终端里跑集成测试须 `env -u ELECTRON_RUN_AS_NODE`（脚本已处理）。SecretStorage 删除后扩展宿主缓存可能晚几百毫秒失效，测试已做轮询。
