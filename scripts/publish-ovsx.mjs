#!/usr/bin/env node
// 发布到 Open VSX：令牌只从仓库根目录的 .env 读取，经子进程环境变量 OVSX_PAT 传给 ovsx（不进命令行参数、不打印），
// 发布前用 verify-pat 确认令牌对命名空间有发布权限，避免用错账号。
// 用法：npm run publish:ovsx            发布 dist/relay-bench-<版本>.vsix
//       npm run publish:ovsx -- --check 只校验令牌与命名空间
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OVSX = "ovsx@1.4.0";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseDotenv(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const ovsx = (args, pat) => spawnSync("npx", ["-y", OVSX, ...args], { cwd: root, stdio: "inherit", env: { ...process.env, OVSX_PAT: pat } }).status ?? 1;

function main() {
  const file = path.join(root, ".env");
  if (!fs.existsSync(file)) throw new Error("缺少 .env：复制 .env.example 为 .env 并填写 OVSX_PAT");
  if (fs.statSync(file).mode & 0o077) console.warn("提示：.env 对其他用户可读，建议运行 chmod 600 .env");
  const env = parseDotenv(fs.readFileSync(file, "utf8"));
  const pat = env.OVSX_PAT || "";
  if (!pat) throw new Error(".env 里的 OVSX_PAT 为空");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  console.log(`令牌：已读取（${pat.length} 个字符）· 命名空间：${pkg.publisher}`);
  if (ovsx(["verify-pat", pkg.publisher], pat) !== 0) throw new Error(`令牌不能发布到命名空间 ${pkg.publisher}，请确认令牌所属账号`);
  if (process.argv.includes("--check")) return;
  const vsix = path.join(root, "dist", `${pkg.name}-${pkg.version}.vsix`);
  if (!fs.existsSync(vsix)) throw new Error(`缺少 ${path.relative(root, vsix)}：先运行 npm run package`);
  process.exitCode = ovsx(["publish", vsix], pat);
}

try {
  main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
