// 同步诊断引擎（单一上游：shuita.xyz/bench 的 relay-bench.js），并写入哈希供 tests/engine.test.ts 校验，防止就地改动。
// 用法：npm run sync-engine -- <上游 relay-bench.js 路径>（或设环境变量 RELAYBENCH_ENGINE_SRC）
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = process.argv[2] || process.env.RELAYBENCH_ENGINE_SRC;
if (!src) {
  console.error("usage: npm run sync-engine -- <path/to/relay-bench.js>");
  process.exit(1);
}
const target = resolve(root, "engine/relay-bench.js");
copyFileSync(resolve(src), target);
const sha256 = createHash("sha256").update(readFileSync(target)).digest("hex");
const meta = { upstream: "shuita.xyz/bench relay-bench.js", sha256, syncedAt: new Date().toISOString().slice(0, 10) };
writeFileSync(resolve(root, "engine/SOURCE.json"), `${JSON.stringify(meta, null, 2)}\n`);
console.log(`engine synced: ${sha256.slice(0, 12)}`);
