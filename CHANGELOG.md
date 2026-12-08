# Changelog

## 0.1.2

首个公开版本。

- 单站与 A/B 对比检测：速度压测（首字延迟 P50 / P95、TPS、成功率、逐次瀑布图）、隐藏提示词、Tools 调用、Prompt Cache、思维签名、回传模型与协议字段、水獭 SVG 现场画图对比。
- 本机直连（undici）：跟随 VS Code / 系统代理或直连；不跟随跳转、分阶段超时、可随时停止。
- Base URL 只读发现（Claude Code、Codex、环境变量），可选把 Key 存入 SecretStorage，并可一键清空。
- 可搜索的模型选择器，拉取站点模型列表后自动展开。
- 检测完成后显示结果横幅；面板不在前台时弹出通知。
- Markdown 报告复制 / 导出，报告不含 Key。
