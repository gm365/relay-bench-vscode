import test from "node:test";
import assert from "node:assert/strict";
import { checkTarget, cleanBaseForDisplay, isLocalHost } from "../src/url.ts";
import { noProxyMatches, resolveProxy } from "../src/proxy.ts";

test("目标地址校验：协议、内嵌凭据、明文 http 与畸形输入", () => {
  assert.equal(checkTarget("https://api.example.com/v1/messages").ok, true);
  assert.equal(checkTarget("http://127.0.0.1:3000/v1/models").ok, true);
  assert.equal(checkTarget("http://192.168.1.8/v1").ok, true);
  assert.equal(checkTarget("http://[::1]:8080/v1").ok, true);
  assert.match((checkTarget("http://api.example.com/v1") as any).error, /明文 http/);
  assert.equal(checkTarget("http://api.example.com/v1", { allowInsecureHttp: true }).ok, true);
  assert.match((checkTarget("https://user:pass@api.example.com") as any).error, /账号密码/);
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "ftp://x.y", "not a url", "", "https://"]) {
    assert.equal(checkTarget(bad).ok, false, bad);
  }
  assert.equal(isLocalHost("172.20.0.1"), true);
  assert.equal(isLocalHost("172.32.0.1"), false);
  assert.equal(isLocalHost("8.8.8.8"), false);
  assert.equal(cleanBaseForDisplay("https://u:p@relay.example/api/?token=x#y"), "https://relay.example/api");
  assert.equal(cleanBaseForDisplay("javascript:alert(1)"), "");
});

test("代理决策：http.proxy 优先、环境变量回落、NO_PROXY、SOCKS 不支持、直连模式", () => {
  const env = { HTTPS_PROXY: "http://user:secret@127.0.0.1:6152", NO_PROXY: "localhost,.internal.corp" };
  const fromEnv = resolveProxy({ mode: "system", env }, "https://relay.example");
  assert.equal(fromEnv.kind, "proxy");
  assert.equal(fromEnv.display, "http://127.0.0.1:6152");
  assert.ok(!fromEnv.display.includes("secret"));
  assert.equal(fromEnv.source, "HTTPS_PROXY");

  const fromSetting = resolveProxy({ mode: "system", setting: "127.0.0.1:7890", env }, "https://relay.example");
  assert.equal(fromSetting.source, "http.proxy");
  assert.equal(fromSetting.display, "http://127.0.0.1:7890");

  assert.equal(resolveProxy({ mode: "system", env }, "https://api.internal.corp").kind, "direct");
  assert.equal(resolveProxy({ mode: "system", env, settingNoProxy: ["relay.example"] }, "https://relay.example").bypassed, true);
  assert.equal(resolveProxy({ mode: "system", env: { ALL_PROXY: "socks5://1.2.3.4:1080" } }, "https://relay.example").kind, "direct");
  assert.equal(resolveProxy({ mode: "system", env: { https_proxy: "socks5://127.0.0.1:1080" } }, "https://relay.example").kind, "unsupported");
  assert.equal(resolveProxy({ mode: "direct", env }, "https://relay.example").kind, "direct");
  assert.equal(resolveProxy({ mode: "system", env: { HTTP_PROXY: "http://127.0.0.1:1" } }, "http://10.0.0.2/v1").kind, "proxy");
  assert.equal(noProxyMatches(["*"], "x.y"), true);
  assert.equal(noProxyMatches([""], "x.y"), false);
});
