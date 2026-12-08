// 在真实 VS Code 扩展宿主里跑：激活 → 不自动发请求 → 只读发现不泄露 Key → 对本地假中转站完整检测 → SecretStorage 记住与清空。
// 用法见 scripts/vscode-integration.sh；不打包进 vsix。
const assert = require("node:assert/strict");
const http = require("node:http");
const vscode = require("vscode");

const FAKE_KEY = "sk-fake-never-read-123";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><g><rect width="400" height="300" fill="#eee"/></g></svg>';

function mockRelay() {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || "{}");
    const auth = String(req.headers.authorization || "").replace(/^Bearer /, "");
    hits.push(req.url);
    if (auth !== FAKE_KEY) return res.writeHead(401).end(JSON.stringify({ error: { message: `bad key ${auth}` } }));
    const prompt = String(body.messages?.at(-1)?.content || "");
    const ev = [];
    if (body.tools) ev.push({ model: "gpt-6-astra", choices: [{ delta: { tool_calls: [{ function: { name: "get_weather", arguments: '{"city":"Tokyo"}' } }] } }] });
    else ev.push({ model: "gpt-6-astra", choices: [{ delta: { content: prompt.includes("<svg") ? SVG : "OK" } }] });
    ev.push({ usage: { prompt_tokens: 12, completion_tokens: 5 } });
    res.writeHead(200, { "content-type": "text/event-stream" });
    setTimeout(() => res.end(ev.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n"), 20);
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, hits, base: `http://127.0.0.1:${server.address().port}` })));
}

exports.run = async function run() {
  const ext = vscode.extensions.getExtension("gm365.relay-bench");
  assert.ok(ext, "插件未加载");
  const api = await ext.activate();
  assert.ok(api.messages, "需以 RELAYBENCH_TEST=1 启动");
  assert.equal(api.messages().length, 0, "激活时不应发出任何消息或请求");
  const cmds = await vscode.commands.getCommands(true);
  for (const c of ["relaybench.open", "relaybench.compare", "relaybench.forgetKeys"]) assert.ok(cmds.includes(c), `缺少命令 ${c}`);

  await vscode.commands.executeCommand("relaybench.open");
  const init = await api.initMessage();
  assert.ok(init.discovered.some((d) => d.base === "https://fixture-relay.example/api"), JSON.stringify(init.discovered));
  assert.ok(!JSON.stringify(init).includes(FAKE_KEY), "初始化消息含 Key");

  const relay = await mockRelay();
  try {
    await api.run({
      slots: [{ base: relay.base, key: FAKE_KEY, model: "gpt-6-astra", protocol: "chat", profile: "generic", remember: true }],
      checks: { speed: true, hidden: true, tools: true, cache: false, thinking: false, otter: true },
      concurrency: 2,
      requests: 3,
    });
    const msgs = api.messages();
    const report = msgs.filter((m) => m.type === "report").at(-1)?.report;
    assert.ok(report, "没有生成报告");
    assert.equal(report.speed.okCount, 3);
    assert.equal(report.tools.toolsOk, true);
    assert.equal(report.otter.ok, true);
    assert.equal(msgs.at(-1).type, "done");
    assert.ok(!JSON.stringify(msgs).includes(FAKE_KEY), "发往 Webview 的消息含 Key");
    assert.equal(await api.store.get(relay.base), FAKE_KEY, "勾选记住后应写入 SecretStorage");

    // 留空 Key → 使用凭据库里的 Key
    await api.run({
      slots: [{ base: relay.base, key: "", model: "gpt-6-astra", protocol: "chat", profile: "generic" }],
      checks: { speed: false, hidden: true, tools: false, cache: false, thinking: false, otter: false },
      concurrency: 1,
      requests: 1,
    });
    const hidden = api.messages().filter((m) => m.type === "report").at(-1).report.hidden;
    assert.equal(hidden.status, "ok", JSON.stringify(hidden));
    await vscode.commands.executeCommand("relaybench.forgetKeys");
    // SecretStorage 的扩展宿主缓存靠事件失效，首次启动时可能晚几百毫秒
    let still = true;
    for (let i = 0; i < 20 && still; i++) (still = await api.store.has(relay.base)) && (await new Promise((r) => setTimeout(r, 100)));
    assert.equal(still, false, "清空后不应再有 Key");
    console.log(`RELAYBENCH_REPORT ${JSON.stringify({ discovered: init.discovered.length, hits: relay.hits.length, ttftP50: report.speed.ttftP50, proxy: init.proxy.kind })}`);
  } finally {
    relay.server.close();
  }
};
