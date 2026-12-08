// 打包：扩展宿主入口（CJS，undici 内联，vscode 外部）+ Webview 脚本（IIFE）+ 样式。
import { context, build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");
const common = { bundle: true, sourcemap: false, minify: !watch, logLevel: "info", legalComments: "none" };
const targets = [
  { ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", platform: "node", format: "cjs", target: "node20", external: ["vscode"] },
  { ...common, entryPoints: ["webview/main.ts"], outfile: "dist/webview.js", platform: "browser", format: "iife", target: "es2022" },
];
mkdirSync("dist", { recursive: true });
copyFileSync("webview/style.css", "dist/webview.css");
if (watch) {
  for (const t of targets) await (await context(t)).watch();
} else {
  await Promise.all(targets.map((t) => build(t)));
}
