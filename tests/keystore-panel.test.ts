import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KeyStore, originOf } from "../src/keystore.ts";
import { renderHtml } from "../src/panel.ts";

class MemSecrets {
  data = new Map<string, string>();
  async get(k: string) {
    return this.data.get(k);
  }
  async store(k: string, v: string) {
    this.data.set(k, v);
  }
  async delete(k: string) {
    this.data.delete(k);
  }
}

test("SecretStorage：按 origin 记住、读取与一键清空", async () => {
  const mem = new MemSecrets();
  const s = new KeyStore(mem);
  assert.equal(await s.has("https://a.example/v1"), false);
  await s.set("https://a.example/v1", "sk-a");
  await s.set("b.example", "sk-b");
  assert.equal(await s.get("https://a.example/api"), "sk-a");
  assert.equal(await s.has("https://b.example"), true);
  assert.equal(originOf("not a url at all"), "");
  assert.equal(originOf("javascript:alert(1)"), "");
  assert.equal(await s.clearAll(), 2);
  assert.equal(mem.data.size, 0);
});

test("Webview CSP：仅 nonce 脚本，不允许内联与远程资源", () => {
  const html = renderHtml({ cspSource: "vscode-resource:", nonce: "abc", scriptUri: "s.js", styleUri: "s.css" });
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'nonce-abc'/);
  assert.ok(!/unsafe-inline|unsafe-eval|https?:\/\/\*/.test(html));
});

test("清单与外链：homepage 指向 /bench，外链不带参数，不自动探测", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.homepage, "https://shuita.xyz/bench");
  assert.deepEqual(pkg.activationEvents, ["onStartupFinished"]);
  const ext = readFileSync(new URL("../src/extension.ts", import.meta.url), "utf8");
  const links = [...ext.matchAll(/https:\/\/shuita\.xyz[^"'`\s]*/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(links)].sort(), ["https://shuita.xyz/bench", "https://shuita.xyz/relay"]);
  const web = readFileSync(new URL("../webview/main.ts", import.meta.url), "utf8");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(web), "Webview 只用 textContent 渲染");
  // CSP 不含 'unsafe-inline'，style 属性会被静默丢弃（0.1.0 的瀑布图与进度条因此空白），动态尺寸只能走 CSSOM
  assert.ok(!/\bstyle:\s*[`"']|setAttribute\(\s*["']style/.test(web), "不要用 style 属性，改用 css: {...}");
  assert.ok(!/setState\([^)]*key\b/.test(web) && /slots\.map\(\(\{ base, model, protocol, profile \}\)/.test(web), "setState 不保存 Key");
});
