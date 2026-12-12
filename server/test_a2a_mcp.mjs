/**
 * Antigravity A2A 雙向多代理 MCP Server 端到端測試套件（18 項測試）
 *
 * 涵蓋：
 * - Outbound A2A v1.0 與 v0.3 legacy fallback
 * - Inbound A2A Server（Agent Card、Bearer Token 401 驗證）
 * - 雙向同步模式與雙向非同步模式（SendMessage / GetTask / CancelTask）
 * - 自動產生共用 Token（舊 Token 失效、新 Token 通過、無明文洩漏）
 * - 本機 Web 設定介面（GET /setup、GET /api/setup、POST /api/setup）
 * - 生命週期自動關閉（stdin EOF 後自動退出並釋放 Port）
 * - agy ACP 常駐自動即時回覆（自動回覆、多輪 session 複用、設定 API 讀寫）
 * - 多 Peer 獨立 Inbound Token 認證與 fromPeer 識別（hermes 與 sharedToken 共存）
 * - Web 管理控制台多 Peer CRUD API（GET / 導向、新增、測試、產生 Token、刪除）
 * - MCP App 輔助側邊欄即時看板（resources/list、resources/read、a2a_dashboard、a2a_app_*）
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_SCRIPT = path.join(__dirname, "a2a_mcp_server.mjs");

const INITIAL_TOKEN = "test_shared_token_9876543210_abcdef";

/**
 * 啟動模擬 OpenClaw 的遠端 Mock A2A HTTP Server。
 */
function startMockOpenClawServer() {
  const receivedAuthHeaders = [];
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");

    if (req.method === "GET" && reqUrl.pathname === "/.well-known/agent-card.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          name: "Mock OpenClaw Agent",
          description: "測試用 OpenClaw A2A Gateway",
          url: `http://127.0.0.1:${server.address().port}/a2a/v1`,
          version: "1.0.0",
          skills: [{ id: "summarize", name: "摘要整理", description: "整理任務摘要", tags: ["text"] }],
        })
      );
      return;
    }

    if (req.method === "POST" && (reqUrl.pathname === "/a2a/v1" || reqUrl.pathname === "/legacy/a2a")) {
      const auth = req.headers.authorization || "";
      receivedAuthHeaders.push({ path: reqUrl.pathname, auth });
      if (auth !== `Bearer ${INITIAL_TOKEN}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }));
        return;
      }

      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const rpc = JSON.parse(body);

        if (reqUrl.pathname === "/legacy/a2a" && rpc.method === "SendMessage") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Method not found" } }));
          return;
        }
        if (reqUrl.pathname === "/legacy/a2a" && rpc.method === "message/send") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              id: "task-legacy-001",
              contextId: "ctx-legacy-001",
              status: { state: "completed" },
              artifacts: [{ parts: [{ kind: "text", text: "來自 v0.3 legacy 的回覆" }] }],
            },
          }));
          return;
        }
        if (rpc.method === "SendMessage") {
          const text = rpc.params?.message?.parts?.[0]?.text || "";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              id: "task-v1-001",
              contextId: "ctx-v1-001",
              status: { state: "TASK_STATE_COMPLETED" },
              artifacts: [{ parts: [{ text: `已收到：${text}` }] }],
            },
          }));
          return;
        }
        if (rpc.method === "GetTask") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              id: rpc.params.id,
              contextId: "ctx-v1-001",
              status: { state: "TASK_STATE_COMPLETED", message: { parts: [{ text: "任務已完成" }] } },
            },
          }));
          return;
        }
        if (rpc.method === "CancelTask") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { id: rpc.params.id, contextId: "ctx-v1-001", status: { state: "TASK_STATE_CANCELED" } },
          }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Method not found" } }));
      });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, receivedAuthHeaders });
    });
  });
}

/**
 * 取得一個本機暫時可用的隨機 Port。
 */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/**
 * 建立 stdio MCP Client。
 */
function createMcpClient(configPath, inboxPath, inboundPort, extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER_SCRIPT], {
    env: {
      ...process.env,
      OPENCLAW_A2A_CONFIG: configPath,
      OPENCLAW_A2A_INBOX: inboxPath,
      OPENCLAW_A2A_PORT: String(inboundPort),
      A2A_ANTIGRAVITY_TOKEN: "",
      AGY_A2A_ALLOW_SCRIPT_ACP: "1",
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let nextId = 1;
  const pending = new Map();
  let stderrBuf = "";

  child.stderr.on("data", (chunk) => { stderrBuf += chunk.toString(); });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  function send(method, params) {
    const id = nextId++;
    return new Promise((resolve) => {
      pending.set(id, { resolve });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async function callTool(name, args = {}) {
    const resp = await send("tools/call", { name, arguments: args });
    assert.ok(resp.result, `tools/call ${name} 缺少 result: ${JSON.stringify(resp)}`);
    const text = resp.result.content[0].text;
    return { isError: resp.result.isError, text, json: resp.result.isError ? null : JSON.parse(text) };
  }

  function close() {
    rl.close();
    child.kill();
  }

  function closeStdinAndWaitExit(timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`子程序於 stdin 關閉後 ${timeoutMs}ms 內未自動退出`));
      }, timeoutMs);
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
      rl.close();
      child.stdin.end();
    });
  }

  return { send, callTool, close, closeStdinAndWaitExit, getStderr: () => stderrBuf };
}

function extractCsrfToken(htmlText) {
  const m = /const SETUP_CSRF_TOKEN = "([0-9a-f]+)";/.exec(htmlText);
  assert.ok(m && m[1], "GET /setup HTML 必須注入 SETUP_CSRF_TOKEN");
  return m[1];
}

function sendRawHttpRequest({ port, method = "GET", path: reqPath = "/", headers = {}, body = "" }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function waitForHealth(port, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Inbound Server 於 ${timeoutMs}ms 內未就緒（port ${port}）`);
}

async function main() {
  const mockOpenClaw = await startMockOpenClawServer();
  const inboundPort = await findFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-a2a-v11-test-"));
  const tmpConfigPath = path.join(tmpDir, "peers.json");
  const tmpInboxPath = path.join(tmpDir, "inbox.json");

  fs.writeFileSync(
    tmpConfigPath,
    JSON.stringify(
      {
        defaultPeer: "openclaw",
        sharedTokenEnv: "A2A_ANTIGRAVITY_TOKEN",
        sharedToken: INITIAL_TOKEN,
        inbound: {
          enabled: true,
          host: "127.0.0.1",
          port: inboundPort,
          advertisedUrl: `http://127.0.0.1:${inboundPort}`,
          agentName: "TestAntigravity",
          blockingWaitMs: 5000,
        },
        autoReply: {
          enabled: false,
          engine: "acp",
        },
        peers: {
          openclaw: {
            url: `http://127.0.0.1:${mockOpenClaw.port}`,
            rpcPath: "/a2a/v1",
            cardPath: "/.well-known/agent-card.json",
            tokenEnv: "A2A_ANTIGRAVITY_TOKEN",
            token: "",
          },
          legacy: {
            url: `http://127.0.0.1:${mockOpenClaw.port}`,
            rpcPath: "/legacy/a2a",
            cardPath: "/.well-known/agent-card.json",
            tokenEnv: "A2A_ANTIGRAVITY_TOKEN",
            token: "",
          },
        },
      },
      null,
      2
    )
  );

  const client = createMcpClient(tmpConfigPath, tmpInboxPath, inboundPort);

  try {
    await waitForHealth(inboundPort);

    // 1. initialize 與 ping
    const initResp = await client.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "0.0.1" },
    });
    assert.equal(initResp.result.serverInfo.name, "antigravity-a2a");
    assert.equal(initResp.result.serverInfo.version, "1.4.0");
    assert.ok(initResp.result.capabilities.resources, "initialize 必須宣告 resources capability");
    assert.deepEqual((await client.send("ping", {})).result, {});
    console.log("PASS 1/20: initialize 與 ping");

    // 2. tools/list（16 個工具齊全：11 核心 + 1 看板 + 4 App 專用）
    const listResp = await client.send("tools/list", {});
    const toolNames = listResp.result.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      "a2a_app_ping_peer",
      "a2a_app_reply",
      "a2a_app_send",
      "a2a_app_state",
      "a2a_cancel_task",
      "a2a_configure_peer",
      "a2a_dashboard",
      "a2a_discover",
      "a2a_generate_token",
      "a2a_get_task",
      "a2a_inbox_list",
      "a2a_inbox_reply",
      "a2a_inbox_wait",
      "a2a_list_peers",
      "a2a_send_message",
      "a2a_server_status",
    ]);
    console.log("PASS 2/20: tools/list（16 個工具齊全）");

    // 3. a2a_list_peers 與 a2a_server_status（無明文洩漏 + Port 資訊完整）
    const peersRes = await client.callTool("a2a_list_peers");
    assert.equal(peersRes.isError, false);
    assert.equal(peersRes.text.includes(INITIAL_TOKEN), false);
    assert.equal(peersRes.json.hasSharedToken, true);
    assert.equal(peersRes.json.inboundPort, inboundPort);

    const statusRes = await client.callTool("a2a_server_status");
    assert.equal(statusRes.isError, false);
    assert.equal(statusRes.json.listening, true);
    assert.equal(statusRes.json.listenPort, inboundPort);
    assert.equal(statusRes.json.rpcUrl, `http://127.0.0.1:${inboundPort}/a2a/v1`);
    assert.equal(statusRes.json.setupUrl, `http://127.0.0.1:${inboundPort}/setup`);
    console.log("PASS 3/20: a2a_list_peers 與 a2a_server_status");

    // 4. a2a_discover（Outbound）
    const discoverRes = await client.callTool("a2a_discover", { peer: "openclaw" });
    assert.equal(discoverRes.isError, false);
    assert.equal(discoverRes.json.summary.name, "Mock OpenClaw Agent");
    console.log("PASS 4/20: a2a_discover（Outbound）");

    // 5. a2a_send_message（Outbound v1.0 + sharedToken）
    const sendRes = await client.callTool("a2a_send_message", { peer: "openclaw", text: "你好 OpenClaw" });
    assert.equal(sendRes.isError, false);
    assert.equal(sendRes.json.protocol, "v1.0");
    assert.equal(sendRes.json.text, "已收到：你好 OpenClaw");
    assert.equal(mockOpenClaw.receivedAuthHeaders[0].auth, `Bearer ${INITIAL_TOKEN}`);
    console.log("PASS 5/20: a2a_send_message（Outbound v1.0 + 共用 Token）");

    // 6. a2a_get_task 與 a2a_cancel_task（Outbound）
    const getRes = await client.callTool("a2a_get_task", { peer: "openclaw", task_id: "task-v1-001" });
    assert.equal(getRes.json.state, "TASK_STATE_COMPLETED");
    const cancelRes = await client.callTool("a2a_cancel_task", { peer: "openclaw", task_id: "task-v1-001" });
    assert.equal(cancelRes.json.state, "TASK_STATE_CANCELED");
    console.log("PASS 6/20: a2a_get_task 與 a2a_cancel_task（Outbound）");

    // 7. a2a_send_message（Outbound v0.3 legacy fallback）
    const legacyRes = await client.callTool("a2a_send_message", { peer: "legacy", text: "測試 fallback" });
    assert.equal(legacyRes.json.protocol, "v0.3-legacy");
    assert.equal(legacyRes.json.text, "來自 v0.3 legacy 的回覆");
    console.log("PASS 7/20: a2a_send_message（Outbound v0.3 legacy fallback）");

    // 8. Inbound Agent Card 與 401 Token 驗證
    const cardResp = await fetch(`http://127.0.0.1:${inboundPort}/.well-known/agent-card.json`);
    assert.equal(cardResp.status, 200);
    const cardJson = await cardResp.json();
    assert.equal(cardJson.name, "TestAntigravity");

    const noAuthResp = await fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "SendMessage", params: { message: { parts: [{ text: "hi" }] } } }),
    });
    assert.equal(noAuthResp.status, 401);

    const wrongAuthResp = await fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "2", method: "SendMessage", params: { message: { parts: [{ text: "hi" }] } } }),
    });
    assert.equal(wrongAuthResp.status, 401);
    console.log("PASS 8/20: Inbound Agent Card 與 Bearer Token 401 拒絕");

    // 9. 雙向同步模式：OpenClaw SendMessage -> a2a_inbox_wait -> a2a_inbox_reply
    const waitPromise = client.callTool("a2a_inbox_wait", { timeout_ms: 4000 });
    const inboundSyncPromise = fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${INITIAL_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "sync-1",
        method: "SendMessage",
        params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "請幫忙檢查狀態" }] } },
      }),
    }).then((r) => r.json());

    const waitRes = await waitPromise;
    assert.equal(waitRes.json.timedOut, false);
    assert.equal(waitRes.json.tasks.length, 1);
    const syncTaskId = waitRes.json.tasks[0].id;
    assert.equal(waitRes.json.tasks[0].text, "請幫忙檢查狀態");

    const replyRes = await client.callTool("a2a_inbox_reply", {
      task_id: syncTaskId,
      text: "Antigravity 收到，狀態正常！",
    });
    assert.equal(replyRes.json.replied, true);

    const inboundSyncJson = await inboundSyncPromise;
    assert.equal(inboundSyncJson.result.status.state, "TASK_STATE_COMPLETED");
    assert.equal(inboundSyncJson.result.artifacts[0].parts[0].text, "Antigravity 收到，狀態正常！");
    console.log("PASS 9/20: 雙向同步模式（SendMessage → wait → reply）");

    // 10. 雙向非同步模式：returnImmediately -> inbox_list + reply -> GetTask
    const asyncSendJson = await fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${INITIAL_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "async-1",
        method: "SendMessage",
        params: {
          message: { messageId: "m2", role: "ROLE_USER", parts: [{ text: "非同步任務" }] },
          configuration: { returnImmediately: true },
        },
      }),
    }).then((r) => r.json());
    assert.equal(asyncSendJson.result.status.state, "TASK_STATE_WORKING");
    const asyncTaskId = asyncSendJson.result.id;

    const inboxListRes = await client.callTool("a2a_inbox_list", { status: "working" });
    assert.ok(inboxListRes.json.tasks.some((t) => t.id === asyncTaskId));

    await client.callTool("a2a_inbox_reply", { task_id: asyncTaskId, text: "非同步已完成" });

    const asyncGetJson = await fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${INITIAL_TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: "async-get", method: "GetTask", params: { id: asyncTaskId } }),
    }).then((r) => r.json());
    assert.equal(asyncGetJson.result.status.state, "TASK_STATE_COMPLETED");
    assert.equal(asyncGetJson.result.artifacts[0].parts[0].text, "非同步已完成");
    console.log("PASS 10/20: 雙向非同步模式（returnImmediately → list/reply → GetTask）");

    // 11. a2a_generate_token（舊 Token 401、新 Token 通過、無明文洩漏）
    const genRes = await client.callTool("a2a_generate_token");
    assert.equal(genRes.isError, false);
    const savedAfterGen = JSON.parse(fs.readFileSync(tmpConfigPath, "utf8"));
    const newToken = savedAfterGen.sharedToken;
    assert.ok(newToken && newToken !== INITIAL_TOKEN);
    assert.equal(genRes.text.includes(newToken), false, "a2a_generate_token 不可洩漏新 Token 明文");

    const oldTokenResp = await fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${INITIAL_TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: "old", method: "GetTask", params: { id: asyncTaskId } }),
    });
    assert.equal(oldTokenResp.status, 401);

    const newTokenResp = await fetch(`http://127.0.0.1:${inboundPort}/a2a/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${newToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: "new", method: "GetTask", params: { id: asyncTaskId } }),
    });
    assert.equal(newTokenResp.status, 200);
    console.log("PASS 11/20: a2a_generate_token（舊 Token 401、新 Token 通過、無明文洩漏）");

    // 12. 本機設定頁 GET /setup、GET /api/setup、POST /api/setup（含 CSRF 標頭）
    const htmlResp = await fetch(`http://127.0.0.1:${inboundPort}/setup`);
    assert.equal(htmlResp.status, 200);
    const htmlText = await htmlResp.text();
    assert.ok(htmlText.includes("Antigravity A2A 管理控制台"));
    const csrfToken = extractCsrfToken(htmlText);

    const apiGetResp = await fetch(`http://127.0.0.1:${inboundPort}/api/setup`, {
      headers: { "X-AGY-Setup-Token": csrfToken },
    });
    assert.equal(apiGetResp.status, 200);
    const apiGetJson = await apiGetResp.json();
    assert.equal(apiGetJson.sharedToken, newToken);

    const customToken = "custom_ui_token_1234567890_abcdef";
    const apiPostResp = await fetch(`http://127.0.0.1:${inboundPort}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AGY-Setup-Token": csrfToken },
      body: JSON.stringify({
        sharedToken: customToken,
        peerUrl: "http://192.168.10.99:18789",
        agentName: "UpdatedAntigravity",
        inboundPort,
      }),
    });
    assert.equal(apiPostResp.status, 200);
    const apiPostJson = await apiPostResp.json();
    assert.equal(apiPostJson.sharedToken, customToken);
    assert.equal(apiPostJson.peer.url, "http://192.168.10.99:18789");
    assert.equal(apiPostJson.inbound.agentName, "UpdatedAntigravity");
    console.log("PASS 12/26: 本機設定頁 /setup 與 /api/setup");

    // 13. 模擬 Antigravity 關閉 MCP stdin：子程序應自動退出（code 0）且立即釋放 Port
    const exitInfo = await client.closeStdinAndWaitExit(2000);
    assert.equal(exitInfo.code, 0, `預期正常退出碼 0，實際為 ${exitInfo.code} (${exitInfo.signal})`);

    await new Promise((resolve, reject) => {
      const probe = http.createServer();
      probe.on("error", reject);
      probe.listen(inboundPort, "127.0.0.1", () => probe.close(resolve));
    });
    console.log("PASS 13/20: stdin EOF 自動優雅關閉並釋放 Port");

    // ===== 以下測試啟用 mock agy ACP 常駐自動即時回覆（第 14~16 項） =====
    const acpPort = await findFreePort();
    const mockAcpPath = path.join(tmpDir, "mock_acp.mjs");
    const mockAcpStatsPath = path.join(tmpDir, "mock_acp_stats.json");
    const acpConfigPath = path.join(tmpDir, "peers_acp.json");
    const acpInboxPath = path.join(tmpDir, "inbox_acp.json");
    const ACP_TOKEN = "acp_test_token_1122334455667788";

    fs.writeFileSync(
      mockAcpPath,
      `import fs from "node:fs";
import readline from "node:readline";
const statsPath = ${JSON.stringify(mockAcpStatsPath)};
const stats = { initCount: 0, newSessionCount: 0, promptCount: 0, configOptions: [], envDisabled: process.env.OPENCLAW_A2A_INBOUND_DISABLED, sessionIds: [] };
function save() { fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2)); }
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    stats.initCount++;
    save();
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
  } else if (msg.method === "session/new") {
    stats.newSessionCount++;
    const sid = "mock-acp-session-" + stats.newSessionCount;
    stats.sessionIds.push(sid);
    save();
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: sid } }) + "\\n");
  } else if (msg.method === "session/set_config_option") {
    stats.configOptions.push({ configId: msg.params.configId, value: msg.params.value });
    save();
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  } else if (msg.method === "session/prompt") {
    stats.promptCount++;
    save();
    const sid = msg.params.sessionId;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP自動回覆#" + stats.promptCount + ":" } } }
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: sid } } }
    }) + "\\n");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\\n");
  }
});
`
    );

    fs.writeFileSync(
      acpConfigPath,
      JSON.stringify({
        defaultPeer: "openclaw",
        sharedTokenEnv: "A2A_ANTIGRAVITY_TOKEN",
        sharedToken: ACP_TOKEN,
        inbound: {
          enabled: true,
          host: "127.0.0.1",
          port: acpPort,
          advertisedUrl: `http://127.0.0.1:${acpPort}`,
          agentName: "AcpTestAgent",
          blockingWaitMs: 10000,
        },
        autoReply: {
          enabled: true,
          engine: "acp",
          agyPath: mockAcpPath,
          workspace: tmpDir,
          model: "",
          effort: "low",
          mode: "auto",
          sandbox: true,
          timeoutSec: 30,
          continueContext: true,
        },
        peers: {
          openclaw: {
            url: `http://127.0.0.1:${mockOpenClaw.port}`,
            rpcPath: "/a2a/v1",
            cardPath: "/.well-known/agent-card.json",
            tokenEnv: "A2A_ANTIGRAVITY_TOKEN",
            token: "",
          },
        },
      }, null, 2)
    );

    const acpClient = createMcpClient(acpConfigPath, acpInboxPath, acpPort);
    try {
      await waitForHealth(acpPort);

      // 14. ACP 自動即時回覆（單次同步 SendMessage 直接取得 COMPLETED 與串流回覆）
      const acpRes1 = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ACP_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "acp-sync-1",
          method: "SendMessage",
          params: {
            message: {
              messageId: "m-acp-1",
              contextId: "ctx-shared-1",
              role: "ROLE_USER",
              parts: [{ text: "第一則測試訊息" }],
            },
          },
        }),
      }).then((r) => r.json());
      assert.equal(acpRes1.result.status.state, "TASK_STATE_COMPLETED");
      assert.equal(acpRes1.result.artifacts[0].parts[0].text, "ACP自動回覆#1:mock-acp-session-1");

      const stats1 = JSON.parse(fs.readFileSync(mockAcpStatsPath, "utf8"));
      assert.equal(stats1.envDisabled, "1", "ACP 子程序必須收到 OPENCLAW_A2A_INBOUND_DISABLED=1");
      assert.ok(stats1.configOptions.some((o) => o.configId === "thought_level" && o.value === "low"));
      assert.ok(stats1.configOptions.some((o) => o.configId === "mode" && o.value === "auto"));
      console.log("PASS 14/20: agy ACP 自動即時回覆與防遞迴環境變數");

      // 15. 同一 contextId 第二則訊息複用同一常駐 ACP 子程序與 sessionId
      const acpRes2 = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ACP_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "acp-sync-2",
          method: "SendMessage",
          params: {
            message: {
              messageId: "m-acp-2",
              contextId: "ctx-shared-1",
              role: "ROLE_USER",
              parts: [{ text: "第二則延續對話" }],
            },
          },
        }),
      }).then((r) => r.json());
      assert.equal(acpRes2.result.status.state, "TASK_STATE_COMPLETED");
      assert.equal(acpRes2.result.artifacts[0].parts[0].text, "ACP自動回覆#2:mock-acp-session-1");

      const stats2 = JSON.parse(fs.readFileSync(mockAcpStatsPath, "utf8"));
      assert.equal(stats2.initCount, 1, "應複用同一常駐 ACP 子程序");
      assert.equal(stats2.newSessionCount, 1, "同一 contextId 應複用同一 sessionId");
      assert.equal(stats2.promptCount, 2);
      console.log("PASS 15/20: agy ACP 常駐複用與多輪 session 延續");

      // 16. /setup 與 /api/setup 支援讀寫 autoReply 與 blockingWaitMs
      const acpHtmlResp = await fetch(`http://127.0.0.1:${acpPort}/setup`);
      const acpHtml = await acpHtmlResp.text();
      assert.ok(acpHtml.includes("ACP 自動即時回覆"));
      const acpCsrf = extractCsrfToken(acpHtml);

      const acpApiPost = await fetch(`http://127.0.0.1:${acpPort}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AGY-Setup-Token": acpCsrf },
        body: JSON.stringify({
          blockingWaitMs: 45000,
          autoReply: { enabled: true, effort: "medium", mode: "plan", sandbox: true, timeoutSec: 90 },
        }),
      }).then((r) => r.json());
      assert.equal(acpApiPost.inbound.blockingWaitMs, 45000);
      assert.equal(acpApiPost.autoReply.effort, "medium");
      assert.equal(acpApiPost.autoReply.mode, "plan");
      assert.equal(acpApiPost.autoReply.timeoutSec, 90);
      console.log("PASS 16/26: /setup 與 /api/setup 支援 autoReply 與 blockingWaitMs");

      // 17. 多 Peer 獨立 Inbound Token 認證與 fromPeer 識別
      const HERMES_TEST_TOKEN = "hermes_independent_token_9988776655";
      const addHermesRes = await acpClient.callTool("a2a_configure_peer", {
        peer: "hermes",
        url: `http://127.0.0.1:${mockOpenClaw.port}`,
        rpc_path: "/",
        token_env: "HERMES_A2A_TOKEN",
        token: HERMES_TEST_TOKEN,
        sync_shared_token: false,
        set_default: false,
      });
      assert.equal(addHermesRes.isError, false);
      assert.equal(addHermesRes.json.peer.isDefault, false);

      // Hermes 以專屬 Token 呼叫 Inbound 成功，且 fromPeer === "hermes"
      const hermesInboundRes = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${HERMES_TEST_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "hermes-in-1",
          method: "SendMessage",
          params: {
            message: { messageId: "m-h1", role: "ROLE_USER", parts: [{ text: "來自 Hermes 的測試" }] },
            configuration: { returnImmediately: true },
          },
        }),
      });
      assert.equal(hermesInboundRes.status, 200);
      const hermesInboundJson = await hermesInboundRes.json();
      const inboxAfterHermes = JSON.parse(fs.readFileSync(acpInboxPath, "utf8"));
      const hermesTask = inboxAfterHermes.tasks.find((t) => t.id === hermesInboundJson.result.id);
      assert.equal(hermesTask.fromPeer, "hermes");

      // 原本 sharedToken 仍可通過；錯誤 Token 仍回 401
      const wrongResp = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer totally_wrong_token" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "bad", method: "GetTask", params: { id: hermesTask.id } }),
      });
      assert.equal(wrongResp.status, 401);

      // 產生新 sharedToken 後，hermes 專屬 Token 不應被清空且仍可通過驗證
      await acpClient.callTool("a2a_generate_token");
      const savedAfterGen = JSON.parse(fs.readFileSync(acpConfigPath, "utf8"));
      assert.equal(savedAfterGen.peers.hermes.token, HERMES_TEST_TOKEN, "a2a_generate_token 不得清空獨立 peer token");

      const hermesStillOk = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${HERMES_TEST_TOKEN}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: "hermes-in-2", method: "GetTask", params: { id: hermesTask.id } }),
      });
      assert.equal(hermesStillOk.status, 200);
      console.log("PASS 17/20: 多 Peer 獨立 Inbound Token 認證與 fromPeer 識別");

      // 18. Web 管理控制台多 Peer CRUD API（GET / 導向、新增、測試、產生 Token、刪除）
      const rootResp = await fetch(`http://127.0.0.1:${acpPort}/`, { redirect: "manual" });
      assert.equal(rootResp.status, 302);
      assert.equal(rootResp.headers.get("location"), "/setup");

      const genPeerTokResp = await fetch(`http://127.0.0.1:${acpPort}/api/generate-peer-token`, {
        method: "POST",
        headers: { "X-AGY-Setup-Token": acpCsrf },
      });
      assert.equal(genPeerTokResp.status, 200);
      const genPeerTokJson = await genPeerTokResp.json();
      assert.ok(genPeerTokJson.token && genPeerTokJson.token.startsWith("agy_a2a_"));

      const createPeerResp = await fetch(`http://127.0.0.1:${acpPort}/api/peers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AGY-Setup-Token": acpCsrf },
        body: JSON.stringify({
          name: "hermes2",
          url: `http://127.0.0.1:${mockOpenClaw.port}`,
          rpcPath: "/",
          cardPath: "/.well-known/agent-card.json",
          useSharedToken: false,
          tokenEnv: "HERMES2_A2A_TOKEN",
          token: genPeerTokJson.token,
          description: "Web UI 測試新增",
        }),
      }).then((r) => r.json());
      assert.ok(createPeerResp.peers.some((p) => p.name === "hermes2" && !p.useSharedToken));
      assert.ok(Array.isArray(createPeerResp.localAddresses));

      const testPeerResp = await fetch(`http://127.0.0.1:${acpPort}/api/peers/hermes2/test`, {
        method: "POST",
        headers: { "X-AGY-Setup-Token": acpCsrf },
      }).then((r) => r.json());
      assert.equal(testPeerResp.ok, true);
      assert.equal(testPeerResp.summary.name, "Mock OpenClaw Agent");

      const delPeerResp = await fetch(`http://127.0.0.1:${acpPort}/api/peers/hermes2`, {
        method: "DELETE",
        headers: { "X-AGY-Setup-Token": acpCsrf },
      }).then((r) => r.json());
      assert.equal(delPeerResp.peers.some((p) => p.name === "hermes2"), false);
      assert.equal(delPeerResp.peers.some((p) => p.name === "openclaw"), true);
      console.log("PASS 18/26: Web 管理控制台多 Peer CRUD API 與 / 導向");

      // 19. MCP App 資源宣告與工具 _meta 驗證
      const resListResp = await acpClient.send("resources/list", {});
      const dashRes = resListResp.result.resources.find((r) => r.uri === "ui://antigravity-a2a/dashboard.html");
      assert.ok(dashRes, "resources/list 必須包含 ui://antigravity-a2a/dashboard.html");
      assert.equal(dashRes.mimeType, "text/html;profile=mcp-app");

      const resReadResp = await acpClient.send("resources/read", { uri: "ui://antigravity-a2a/dashboard.html" });
      assert.equal(resReadResp.result.contents[0].mimeType, "text/html;profile=mcp-app");
      assert.ok(resReadResp.result.contents[0].text.includes("Antigravity A2A 看板"));

      const acpToolsResp = await acpClient.send("tools/list", {});
      const dashTool = acpToolsResp.result.tools.find((t) => t.name === "a2a_dashboard");
      assert.equal(dashTool._meta.ui.resourceUri, "ui://antigravity-a2a/dashboard.html");
      const entryTypes = dashTool._meta["com.google.antigravity/ui"].entrypoints.map((e) => e.type).sort();
      assert.deepEqual(entryTypes, ["aux_pane", "global"]);

      const stateTool = acpToolsResp.result.tools.find((t) => t.name === "a2a_app_state");
      assert.deepEqual(stateTool._meta.ui.visibility, ["app"]);
      console.log("PASS 19/20: MCP App 資源與輔助側邊欄 entrypoints 驗證");

      // 20. a2a_dashboard、a2a_app_ping_peer 與 Outbound 紀錄驗證（無 Token 明文）
      const dashCallResp = await acpClient.send("tools/call", { name: "a2a_dashboard", arguments: {} });
      const dashSc = dashCallResp.result.structuredContent;
      assert.ok(dashSc, "a2a_dashboard 必須回傳 structuredContent");
      assert.equal(dashSc.version, "1.4.0");
      assert.ok(Array.isArray(dashSc.messages) && dashSc.messages.length >= 2);
      assert.equal(JSON.stringify(dashSc).includes(ACP_TOKEN), false, "看板快照絕不可包含 Token 明文");

      const pingResp = await acpClient.send("tools/call", { name: "a2a_app_ping_peer", arguments: { peer: "openclaw" } });
      assert.equal(pingResp.result.structuredContent.ok, true);
      assert.equal(pingResp.result.structuredContent.summary.name, "Mock OpenClaw Agent");

      // 送出一筆 app_send，確認失敗/成功皆有紀錄至 outbound（這裡 mock 會因 token 不同回 401，驗證有寫入紀錄且不崩潰）
      const appSendResp = await acpClient.send("tools/call", {
        name: "a2a_app_send",
        arguments: { peer: "openclaw", text: "看板發送測試" },
      });
      const outMsgs = appSendResp.result.structuredContent.snapshot.messages.filter((m) => m.direction === "outbound");
      assert.ok(outMsgs.some((m) => m.text === "看板發送測試"), "a2a_app_send 必須寫入 outbound 紀錄");
      console.log("PASS 20/26: a2a_dashboard、a2a_app_ping_peer 與 Outbound 紀錄");

      // 21. DNS Rebinding（非本機 Host Header）與安全回應標頭驗證
      assert.equal(acpHtmlResp.headers.get("x-frame-options"), "DENY");
      assert.equal(acpHtmlResp.headers.get("x-content-type-options"), "nosniff");
      assert.ok((acpHtmlResp.headers.get("content-security-policy") || "").includes("frame-ancestors 'none'"));

      const rebindSetup = await sendRawHttpRequest({
        port: acpPort,
        path: "/setup",
        headers: { Host: "evil.rebind.example" },
      });
      assert.equal(rebindSetup.status, 403, "DNS Rebinding Host 必須被拒絕");
      const rebindApi = await sendRawHttpRequest({
        port: acpPort,
        path: "/api/setup",
        headers: { Host: "evil.rebind.example", "X-AGY-Setup-Token": acpCsrf },
      });
      assert.equal(rebindApi.status, 403, "DNS Rebinding /api/setup 必須被拒絕");
      console.log("PASS 21/26: DNS Rebinding Host 驗證與安全標頭");

      // 22. CSRF 防護（缺少 Token / 跨站 Origin / 非 JSON Content-Type）
      const noCsrfResp = await fetch(`http://127.0.0.1:${acpPort}/api/setup`);
      assert.equal(noCsrfResp.status, 403, "缺少 X-AGY-Setup-Token 必須回 403");

      const badOriginResp = await fetch(`http://127.0.0.1:${acpPort}/api/setup`, {
        headers: {
          "X-AGY-Setup-Token": acpCsrf,
          Origin: "https://evil.example",
        },
      });
      assert.equal(badOriginResp.status, 403, "跨站 Origin 必須回 403");

      const badTypeResp = await fetch(`http://127.0.0.1:${acpPort}/api/setup`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          "X-AGY-Setup-Token": acpCsrf,
        },
        body: JSON.stringify({ agentName: "Hack" }),
      });
      assert.equal(badTypeResp.status, 415, "非 application/json POST 必須回 415");
      console.log("PASS 22/26: CSRF 防護（Token / Origin / Content-Type）");

      // 23. Web API 禁止修改 agyPath + 預設拒絕將 agyPath 指向 Node 腳本
      const changeAgyPathResp = await fetch(`http://127.0.0.1:${acpPort}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AGY-Setup-Token": acpCsrf },
        body: JSON.stringify({ autoReply: { agyPath: "C:\\evil\\pwn.exe" } }),
      });
      assert.equal(changeAgyPathResp.status, 403, "透過 Web API 修改 agyPath 必須回 403");

      const { AgyAcpClient } = await import("./acp_client.mjs");
      const prevAllow = process.env.AGY_A2A_ALLOW_SCRIPT_ACP;
      delete process.env.AGY_A2A_ALLOW_SCRIPT_ACP;
      const guardedClient = new AgyAcpClient();
      assert.throws(() => guardedClient._buildSpawnSpec({ agyPath: mockAcpPath }), /禁止/);
      if (prevAllow !== undefined) process.env.AGY_A2A_ALLOW_SCRIPT_ACP = prevAllow;
      console.log("PASS 23/26: 禁止 Web API 修改 agyPath 與腳本執行防護");

      // 24. 多 Peer 任務與 ACP Session 隔離驗證
      const crossGet = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${savedAfterGen.sharedToken}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: "cross-get", method: "GetTask", params: { id: hermesTask.id } }),
      }).then((r) => r.json());
      assert.equal(crossGet.error?.code, -32004, "不同 Peer 不可讀取他方任務");

      const crossCancel = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${savedAfterGen.sharedToken}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: "cross-cancel", method: "CancelTask", params: { id: hermesTask.id } }),
      }).then((r) => r.json());
      assert.equal(crossCancel.error?.code, -32004, "不同 Peer 不可取消他方任務");

      const hermesCtxRes = await fetch(`http://127.0.0.1:${acpPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${HERMES_TEST_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "hermes-same-ctx",
          method: "SendMessage",
          params: {
            message: { messageId: "m-hc-1", contextId: "ctx-shared-1", role: "ROLE_USER", parts: [{ text: "同名 contextId 隔離測試" }] },
          },
        }),
      }).then((r) => r.json());
      assert.equal(hermesCtxRes.result.status.state, "TASK_STATE_COMPLETED");
      const hermesReplyText = hermesCtxRes.result.artifacts[0].parts[0].text;
      assert.equal(
        hermesReplyText.includes("mock-acp-session-1"),
        false,
        `不同 Peer 使用相同 contextId 不得複用 openclaw 的 session（收到 ${hermesReplyText}）`
      );
      const statsIso = JSON.parse(fs.readFileSync(mockAcpStatsPath, "utf8"));
      assert.ok(statsIso.newSessionCount >= 3, "應為 openclaw、hermes(自動ctx)、hermes(同名ctx) 各自建立獨立 ACP session");
      console.log("PASS 24/26: 多 Peer 任務歸屬與 ACP Session 隔離");

      // 25. SSRF 防護（封鎖雲端 metadata 位址與非 http/https 協定）
      const ssrfMetaResp = await fetch(`http://127.0.0.1:${acpPort}/api/peers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AGY-Setup-Token": acpCsrf },
        body: JSON.stringify({ name: "badmeta", url: "http://169.254.169.254/latest/meta-data" }),
      });
      assert.equal(ssrfMetaResp.status, 400, "雲端 metadata 位址必須被封鎖");

      const ssrfFileResp = await fetch(`http://127.0.0.1:${acpPort}/api/peers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AGY-Setup-Token": acpCsrf },
        body: JSON.stringify({ name: "badfile", url: "file:///etc/passwd" }),
      });
      assert.equal(ssrfFileResp.status, 400, "file:// 協定必須被封鎖");
      console.log("PASS 25/26: SSRF URL 驗證防護");
    } finally {
      await acpClient.closeStdinAndWaitExit(2000).catch(() => acpClient.close());
    }

    // 26. Inbound 401 認證失敗速率限制（429 Too Many Requests）
    const rlPort = await findFreePort();
    const rlConfigPath = path.join(tmpDir, "peers_rl.json");
    const rlInboxPath = path.join(tmpDir, "inbox_rl.json");
    fs.writeFileSync(
      rlConfigPath,
      JSON.stringify({
        defaultPeer: "openclaw",
        sharedTokenEnv: "A2A_ANTIGRAVITY_TOKEN",
        sharedToken: "rl_valid_token_1234567890",
        inbound: { enabled: true, host: "127.0.0.1", port: rlPort, agentName: "RlTest" },
        autoReply: { enabled: false },
        peers: {},
      }, null, 2)
    );
    const rlClient = createMcpClient(rlConfigPath, rlInboxPath, rlPort, { AGY_A2A_AUTH_RATE_LIMIT: "3" });
    try {
      await waitForHealth(rlPort);
      for (let i = 0; i < 3; i++) {
        const badRes = await fetch(`http://127.0.0.1:${rlPort}/a2a/v1`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
          body: JSON.stringify({ jsonrpc: "2.0", id: `rl-${i}`, method: "GetTask", params: { id: "x" } }),
        });
        assert.equal(badRes.status, 401);
      }
      const throttledRes = await fetch(`http://127.0.0.1:${rlPort}/a2a/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "rl-limit", method: "GetTask", params: { id: "x" } }),
      });
      assert.equal(throttledRes.status, 429, "超過失敗上限必須回傳 429 Too Many Requests");
      console.log("PASS 26/26: Inbound 401 認證失敗速率限制（429）");
    } finally {
      await rlClient.closeStdinAndWaitExit(2000).catch(() => rlClient.close());
    }

    console.log("\n全部 26 項 AGY A2A + 安全防護回歸測試通過！");
  } finally {
    client.close();
    mockOpenClaw.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("測試失敗:", err);
  process.exit(1);
});
