# AI 中转站检测 · RelayBench

在 VS Code、Cursor、Windsurf 里直接测试 AI API 中转站：**测速、查降智、验真伪**。支持 OpenAI、Claude、Gemini 等兼容接口（Chat Completions / Messages / Responses）。请求从编辑器本机直连目标站，不经过任何云端，API Key 不出本机。

![AI 中转站检测：首字延迟、TPS、隐藏提示词、Tools、思维签名与水獭 SVG 对比报告](https://raw.githubusercontent.com/gm365/relay-bench-vscode/main/media/report-dark.png)

## 它能帮你解决什么

- **充值前先验货**：中转站标的是 Claude、GPT，实际给的是不是同一个模型？插件核对回传的模型名和官方思维签名，再让模型现场画一张图，和满血标杆图并排比较。
- **查出多扣的 Token**：有的中转站会在你的请求前偷偷拼上一大段系统提示词，按输入 Token 多收钱。插件发一条只有几个词的请求，看账单上的输入量就知道。
- **测的就是你在用的那条线路**：自动读取本机 Claude Code、Codex 配置里的中转站地址，走 VS Code 同一套代理设置，测出来的速度就是写代码时的真实体验。
- **网页测不了的站也能测**：浏览器受跨域（CORS）限制，不少中转站在网页上调不通；插件在扩展宿主（Node.js）里发请求，没有这个限制。
- **两家站放在一起比**：A/B 对比模式同时测两个站，首字延迟、输出速度、成功率和各项诊断并排显示。

## 检测项目

| 检测项 | 怎么测 | 看什么 |
| --- | --- | --- |
| 速度压测 | 默认 2 并发 × 5 次流式请求 | 成功率、首字延迟（TTFT）P50 / P95、抖动、输出速度（tokens/s），逐次瀑布图 |
| 隐藏提示词 | 发一条 `Reply with only OK.` | 账单输入 Token：超过 80 提示，超过 200 高度疑似被暗加系统提示词 |
| Tools 调用 | 原生 `get_weather` 工具 | 能否触发工具调用、参数 JSON 是否完整 |
| Prompt Cache | 两轮请求带同一段约 4.6k Token 的长前缀 | 第二轮是否命中缓存、命中率 |
| 思维签名 | Messages / Responses 开启 thinking | 是否返回 ≥ 32 字符的官方加密签名；转译或套壳的渠道常常没有 |
| 水獭 SVG | 现场画一只骑自行车的水獭 | 和内置的满血标杆图并排对比，看构图、线条与细节有没有缩水 |

另外还会核对：

- 回传的 `model` 字段是否和请求一致；
- `usage`、`finish_reason`、`system_fingerprint` 等协议字段是否齐全。

首字延迟中位数会和内置的离线基准比较，给出你这次的成绩快过多少比例的收录站。基准取自 [shuita.xyz/relay](https://shuita.xyz/relay) 收录站的 7 日实测。

三种协议都支持：`Chat Completions`（`/v1/chat/completions`）、`Messages`（`/v1/messages`，可切换 Claude Code 请求画像）、`Responses`（`/v1/responses`）。拿不准用哪个就点「自动探测」。

## 安装

- **Cursor、Windsurf、VSCodium 等**：在扩展面板搜索「AI 中转站检测」或「RelayBench」，或从 [Open VSX](https://open-vsx.org/extension/gm365/relay-bench) 安装。
- **VS Code**：VS Code Marketplace 正在准备上架。在那之前，可以从 [Open VSX](https://open-vsx.org/extension/gm365/relay-bench) 下载 `.vsix`，在扩展面板右上角「…」→「从 VSIX 安装」。

也可以从源码打包后手动安装：

```bash
git clone https://github.com/gm365/relay-bench-vscode.git
cd relay-bench-vscode
npm ci
npm run package   # 生成 dist/relay-bench-<版本>.vsix
```

然后在 VS Code / Cursor / Windsurf 的扩展面板点右上角「…」→「从 VSIX 安装」，选中生成的文件。

要求 VS Code 1.96 或以上（以及基于同一版本的分支编辑器）；打包需要 Node.js 22.18 或以上。

## 使用方法

1. 点状态栏的「AI 中转站检测」，或在命令面板运行 **RelayBench: Open Diagnostics**。
2. 填 API 地址和 Key。本机 Claude Code / Codex 配置过的地址会列在上方，点一下就能填入。
3. 选模型（可点「拉取模型」获取站点的模型列表）和协议，勾选检测项目，点「开始检测」。按钮旁会实时估算本次大约消耗多少 Token 和费用。
4. 检测完成后可以复制或导出 Markdown 报告，报告里不含 Key。

想同时比较两家站，运行 **RelayBench: Compare Two Relays**。插件不会在后台自动发请求，每次检测都由你点击触发。

## 隐私与安全

- **Key 默认只在面板内存里**，关掉面板即清空。只有勾选「记住」时，才写入 VS Code 的 SecretStorage（系统钥匙串），不写明文文件、不进设置。命令 **RelayBench: Forget Saved API Keys** 可以一键清空。
- **只读取地址，不读 Key**：会从 `~/.claude/settings.json`（及项目 `.claude/` 设置）的 `ANTHROPIC_BASE_URL`、`~/.codex/config.toml` 的 `base_url` / `wire_api`，以及环境变量 `ANTHROPIC_BASE_URL`、`OPENAI_BASE_URL` 读取地址。扫描按字节进行，只解码这几个字段的值，从不读取、解析、记录或展示任何 `*_KEY` / `*_TOKEN`。
- **不跟随 HTTP 跳转**：`x-api-key` 这类请求头在跳转到其他域名时不会被去掉，跟随跳转可能把 Key 交给第三方，所以遇到 3xx 会直接报错，并提示你填写最终地址。
- 公网地址默认只允许 `https://`，本机和内网地址可以用 `http://`。如果上游报错里带回了 Key，会被替换成 `[已隐藏 Key]`。
- 没有遥测，不请求开发者的任何后端。界面里只有两个外链（中转站比价榜、网页版检测），都不带参数。

## 网络与代理

设置项 `relaybench.proxy`：

- `system`（默认）：先用 VS Code 的 `http.proxy`，没有再用 `HTTPS_PROXY` / `HTTP_PROXY`；遵守 `NO_PROXY` 与 `http.noProxy`，并沿用 `http.proxyStrictSSL`。
- `direct`：忽略所有代理。

支持 HTTP / HTTPS 代理（含账号密码，界面上只显示主机和端口）。SOCKS 代理会明确报错，请改用代理软件的 HTTP 端口。

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| `relaybench.proxy` | `system` | 网络路径 |
| `relaybench.allowInsecureHttp` | `false` | 允许对公网地址使用明文 http |
| `relaybench.statusBar.enabled` | `true` | 是否显示状态栏入口 |

## 常见问题

**怎么判断中转站有没有偷换模型、降智？**
综合看四项：回传的模型名是否一致；Messages / Responses 下有没有官方思维签名；隐藏提示词检测的输入 Token 是否异常偏高；现场画的水獭和满血标杆图差距有多大。单看首字速度判断不了真伪。

**跑一次要花多少钱？**
默认勾选（测速 5 次、隐藏提示词、Tools、水獭画图）一次约 2,500–3,000 Token，按常见中转倍率折合几分钱。加测 Prompt Cache 多约 4.6k 输入 Token。开测前按钮旁会显示估算。

**为什么网页版检测有些站测不了，插件可以？**
网页受浏览器同源策略限制，目标站没有放开跨域响应头时请求会被浏览器拦下。插件在扩展宿主里直接发请求，和你的程序客户端调用方式一样，没有这个限制。

**支持哪些编辑器？**
VS Code 1.96 及以上，以及 Cursor、Windsurf、VSCodium 等能安装 VS Code 扩展的编辑器（通过 Open VSX 安装）。

**单次检测和长期实测榜有什么区别？**
插件测的是你此刻这个 Key、这个分组的表现。各家中转站的长期可用率、实际扣费倍率和价格对比，可以看 [全网中转站比价与 7 日实测榜](https://shuita.xyz/relay)；网页版检测和分享图在 [shuita.xyz/bench](https://shuita.xyz/bench)。

## 反馈

问题和建议请提交到 [GitHub Issues](https://github.com/gm365/relay-bench-vscode/issues)。

---

## English

**RelayBench (AI 中转站检测)** benchmarks AI API relays and proxies that speak the OpenAI, Claude (Anthropic) or Responses protocols, right inside VS Code, Cursor, Windsurf and other editors that install VS Code extensions. Requests go straight from the extension host to the relay: no browser CORS limits, no cloud forwarding, and your API key never leaves your machine.

**Why use it**

- **Check before you top up**: verify the returned model name and official thinking signatures, and compare a live SVG drawing with a full-strength reference to spot silently downgraded models.
- **Catch hidden prompt injection**: a minimal request reveals billed input tokens, exposing relays that prepend hidden system prompts.
- **Test the route you actually use**: base URLs are prefilled from Claude Code and Codex configs, and requests follow VS Code's proxy settings.
- **Compare two relays side by side**: TTFT, tokens per second, success rate and every diagnostic in one view.

**Checks**: streaming speed test (success rate, TTFT P50/P95, jitter, tokens/s, per-run waterfall), hidden prompt detection, tool calling, prompt cache hit rate, thinking signature, returned model and protocol fields, and a live SVG drawing test. Markdown reports can be copied or exported and never include your key.

**Privacy**: keys stay in panel memory unless you tick "remember", which stores them in VS Code SecretStorage (the OS keychain). Only whitelisted base URL fields are decoded from config files; keys and tokens are never read. Redirects are not followed, so custom auth headers cannot leak to other hosts. No telemetry.

## License

MIT
