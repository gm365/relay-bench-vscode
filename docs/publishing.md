# 发布手册

同一个 `.vsix` 发布到 **VS Code Marketplace**（VS Code）和 **Open VSX**（Cursor、Windsurf、VSCodium 等）。发布者 / 命名空间：`gm365`（须与 `package.json` 的 `publisher` 一致）。

## 发布前自检

```bash
npm run check              # 类型检查 + 单元测试 + 打包脚本
npm run test:integration   # 真实 VS Code 扩展宿主（需本机安装 VS Code）
npm run package            # 输出 dist/relay-bench-<版本>.vsix
npx -y @vscode/vsce@4.1.1 ls --no-dependencies   # 核对打进包的文件
```

README 里的图片用 `raw.githubusercontent.com` 绝对地址，**仓库须先公开并推送 `main`**，否则商店详情页图片裂开。改了截图先推送再发版。

## VS Code Marketplace

1. 用 Microsoft 账号打开 <https://marketplace.visualstudio.com/manage>，确认（或创建）发布者 `gm365`。
2. 发布者页面 **New extension → Visual Studio Code**，上传 `dist/relay-bench-<版本>.vsix`。网页上传不需要 Personal Access Token；以后发新版在同一页点 **Update**。
3. 审核通过后地址：<https://marketplace.visualstudio.com/items?itemName=gm365.relay-bench>。

## Open VSX

1. 在 <https://open-vsx.org> 用 GitHub 账号 `gm365` 登录，命名空间 `gm365` 已存在且已签署发布协议时直接下一步。
2. 用户设置 → Access Tokens 生成令牌，写入本仓库 `.env` 的 `OVSX_PAT`（`chmod 600 .env`）。**令牌不要贴进对话或提交进仓库。**
3. 发布：

```bash
npm run publish:ovsx -- --check   # 只校验令牌对 gm365 有发布权限
npm run package && npm run publish:ovsx
```

已上线（2026-12-08，v0.1.2）：<https://open-vsx.org/extension/gm365/relay-bench>。发布后约 1 分钟才能在 API / 搜索里查到。

## 版本

每次发版先改 `package.json` 的 `version` 与 `CHANGELOG.md`，打 tag `v<版本>` 并推送。
