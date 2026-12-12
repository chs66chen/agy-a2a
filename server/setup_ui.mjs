/**
 * Antigravity A2A 本機 Web 管理控制台（HTML 產生器 v1.3.0）
 *
 * 僅供本機 loopback（127.0.0.1 / ::1）存取，提供：
 * 1. 本機 A2A Port 與所有可用網路位址（Tailscale / 區網）
 * 2. 本機預設共用 Token 設定、複製與自動產生
 * 3. 多 Peer 連線（OpenClaw、Hermes 等）新增 / 修改 / 刪除 / 獨立 Token / 一鍵測試連線
 * 4. 本機 Inbound 與 agy ACP 自動即時回覆設定
 * 5. 即時同步的對端設定範本
 * 6. 含來源識別（fromPeer）的 Inbound 收件匣紀錄
 */

export function renderSetupHtml(csrfToken = "") {
  const safeCsrfLiteral = JSON.stringify(String(csrfToken || "")).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Antigravity A2A 管理控制台</title>
<style>
  :root {
    --bg: #0f172a;
    --card: #1e293b;
    --card-border: #334155;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --accent-hover: #0ea5e9;
    --success: #22c55e;
    --danger: #ef4444;
    --warn: #f59e0b;
    --input-bg: #0b1120;
    --code-bg: #020617;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px 16px 56px;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft JhengHei", sans-serif;
    line-height: 1.5;
  }
  .container { max-width: 960px; margin: 0 auto; }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 20px;
    flex-wrap: wrap;
  }
  h1 { margin: 0; font-size: 23px; }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    background: rgba(34, 197, 94, 0.15);
    color: var(--success);
    border: 1px solid rgba(34, 197, 94, 0.35);
  }
  .badge.warn {
    background: rgba(245, 158, 11, 0.15);
    color: var(--warn);
    border-color: rgba(245, 158, 11, 0.35);
  }
  .card {
    background: var(--card);
    border: 1px solid var(--card-border);
    border-radius: 12px;
    padding: 18px 20px;
    margin-bottom: 16px;
  }
  .card h2 {
    margin: 0 0 12px;
    font-size: 15px;
    color: var(--accent);
  }
  .info-grid {
    display: grid;
    grid-template-columns: 160px 1fr auto;
    gap: 8px 12px;
    align-items: center;
    font-size: 13px;
  }
  .info-label { color: var(--muted); }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    background: var(--code-bg);
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--card-border);
    word-break: break-all;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
  }
  .subpanel {
    margin-top: 14px;
    padding: 14px;
    border-radius: 10px;
    border: 1px solid var(--card-border);
    background: rgba(2, 6, 23, 0.45);
  }
  label {
    display: block;
    font-size: 12px;
    color: var(--muted);
    margin-bottom: 4px;
  }
  input[type="text"], input[type="password"], input[type="number"], select {
    width: 100%;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--card-border);
    background: var(--input-bg);
    color: var(--text);
    font-size: 13px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  input:focus, select:focus { outline: 1px solid var(--accent); border-color: var(--accent); }
  .check-row {
    display: flex;
    gap: 18px;
    flex-wrap: wrap;
    margin-bottom: 12px;
    font-size: 13px;
  }
  .check-row label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--text);
    cursor: pointer;
  }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .row > input { flex: 1; min-width: 200px; }
  button {
    cursor: pointer;
    border: 1px solid var(--card-border);
    background: #334155;
    color: var(--text);
    padding: 7px 12px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 500;
    transition: background 0.15s;
  }
  button:hover { background: #475569; }
  button.primary {
    background: var(--accent);
    color: #082f49;
    border-color: transparent;
    font-weight: 700;
  }
  button.primary:hover { background: var(--accent-hover); }
  button.danger { background: rgba(239, 68, 68, 0.18); border-color: rgba(239, 68, 68, 0.45); color: #fca5a5; }
  button.danger:hover { background: rgba(239, 68, 68, 0.35); }
  button.sm { padding: 4px 9px; font-size: 12px; }
  pre {
    margin: 6px 0 0;
    padding: 12px;
    background: var(--code-bg);
    border: 1px solid var(--card-border);
    border-radius: 8px;
    overflow-x: auto;
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .hint { font-size: 12px; color: var(--muted); margin-top: 8px; }
  .test-box {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 12px;
    display: none;
    border: 1px solid var(--card-border);
    background: var(--code-bg);
    white-space: pre-wrap;
  }
  .test-box.ok { border-color: rgba(34, 197, 94, 0.45); color: #86efac; }
  .test-box.err { border-color: rgba(239, 68, 68, 0.45); color: #fca5a5; }
  .toast {
    position: fixed;
    bottom: 20px;
    right: 20px;
    padding: 10px 16px;
    border-radius: 8px;
    background: #0f766e;
    color: #fff;
    font-size: 13px;
    display: none;
    box-shadow: 0 8px 24px rgba(0,0,0,0.35);
    z-index: 999;
  }
  .toast.error { background: #b91c1c; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 6px; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--card-border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .pill {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    background: #334155;
    margin-right: 4px;
  }
  .pill.default { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; }
  .pill.working { background: rgba(245, 158, 11, 0.2); color: var(--warn); }
  .pill.completed { background: rgba(34, 197, 94, 0.2); color: var(--success); }
  .pill.peer { background: rgba(167, 139, 250, 0.2); color: #c4b5fd; }
</style>
</head>
<body>
<div class="container">
  <header>
    <div>
      <h1>Antigravity A2A 管理控制台</h1>
      <div class="hint" style="margin:2px 0 0">僅限本機（127.0.0.1 / ::1）存取 — 管理多代理連線、Token、Port 與 agy ACP 自動回覆</div>
    </div>
    <span id="statusBadge" class="badge">載入中...</span>
  </header>

  <section class="card">
    <h2>1. 本機 Antigravity A2A 連線資訊</h2>
    <div class="info-grid" id="localInfoGrid">
      <div class="info-label">監聽位址 / Port</div>
      <div class="mono" id="listenAddr">-</div>
      <button class="sm" onclick="copyTextById('listenAddr')">複製</button>

      <div class="info-label">預設 Agent Card</div>
      <div class="mono" id="cardUrl">-</div>
      <button class="sm" onclick="copyTextById('cardUrl')">複製</button>

      <div class="info-label">健康檢查 URL</div>
      <div class="mono" id="healthUrl">-</div>
      <button class="sm" onclick="copyTextById('healthUrl')">複製</button>
    </div>
    <div id="allAddressesBox" class="hint" style="margin-top:10px"></div>
    <div class="hint">
      Windows 防火牆放行指令（以系統管理員 PowerShell 執行）：
      <div class="row" style="margin-top:6px">
        <div class="mono" id="fwCmd" style="flex:1;font-size:12px">-</div>
        <button class="sm" onclick="copyTextById('fwCmd')">複製指令</button>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>2. 本機預設共用 Token（供未單獨設定 Token 的連線共用，如 OpenClaw）</h2>
    <label for="sharedToken">共用 Bearer Token（<code>A2A_ANTIGRAVITY_TOKEN</code>）</label>
    <div class="row">
      <input id="sharedToken" type="password" placeholder="輸入或點擊右側自動產生" />
      <button onclick="toggleInput('sharedToken')">顯示/隱藏</button>
      <button onclick="copyValue('sharedToken')">複製</button>
      <button onclick="generateSharedToken()">自動產生新共用 Token</button>
      <button class="primary" onclick="saveSharedToken()">儲存共用 Token</button>
    </div>
    <div class="hint" id="tokenSourceHint">來源：-</div>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0">3. A2A 連線（Peers）管理 — 新增 / 修改 / 刪除 / 獨立 Token</h2>
      <button class="sm" onclick="resetPeerForm()">+ 新增 Peer</button>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:130px">名稱</th>
          <th>目標 URL / RPC 路徑</th>
          <th style="width:130px">Token 模式</th>
          <th style="width:240px">操作</th>
        </tr>
      </thead>
      <tbody id="peersBody">
        <tr><td colspan="4" class="info-label">載入中...</td></tr>
      </tbody>
    </table>
    <div id="peerTestBox" class="test-box"></div>

    <div class="subpanel">
      <div class="row" style="justify-content:space-between;margin-bottom:10px">
        <strong id="peerFormTitle" style="font-size:13px;color:var(--accent)">新增 / 編輯 Peer 連線</strong>
        <button class="sm" onclick="resetPeerForm()">清空表單</button>
      </div>
      <div class="grid-2">
        <div>
          <label for="pfName">Peer 名稱（英數 / _ / - / .）</label>
          <input id="pfName" type="text" placeholder="例如 openclaw、hermes" />
        </div>
        <div>
          <label for="pfUrl">目標基底 URL</label>
          <input id="pfUrl" type="text" placeholder="例如 http://192.0.2.10:9900" />
        </div>
        <div>
          <label for="pfRpcPath">JSON-RPC 路徑（OpenClaw 用 /a2a/v1；Hermes 用 /）</label>
          <input id="pfRpcPath" type="text" placeholder="/a2a/v1" />
        </div>
        <div>
          <label for="pfCardPath">Agent Card 路徑</label>
          <input id="pfCardPath" type="text" placeholder="/.well-known/agent-card.json" />
        </div>
        <div style="grid-column:1 / -1">
          <label for="pfDesc">備註說明</label>
          <input id="pfDesc" type="text" placeholder="例如 Hermes A2A Endpoint" />
        </div>
      </div>

      <div class="check-row" style="margin-top:12px">
        <label><input id="pfUseShared" type="checkbox" onchange="togglePeerTokenMode()" /> 使用本機共用 Token</label>
        <label><input id="pfSetDefault" type="checkbox" /> 設為預設 Peer</label>
      </div>

      <div id="pfIndependentBlock">
        <div class="grid-2">
          <div>
            <label for="pfTokenEnv">環境變數名稱（選填）</label>
            <input id="pfTokenEnv" type="text" placeholder="例如 HERMES_A2A_TOKEN" />
          </div>
          <div>
            <label for="pfToken">專屬 Bearer Token</label>
            <div class="row">
              <input id="pfToken" type="password" placeholder="輸入或點擊自動產生" />
              <button class="sm" onclick="toggleInput('pfToken')">顯/隱</button>
              <button class="sm" onclick="copyValue('pfToken')">複製</button>
              <button class="sm" onclick="generatePeerTokenIntoInput()">自動產生</button>
            </div>
          </div>
        </div>
      </div>

      <div class="row" style="margin-top:14px">
        <button class="primary" onclick="savePeer()">儲存此 Peer</button>
        <span class="hint" style="margin:0">儲存後立即寫入 <code>peers.json</code> 並生效（免重啟）。</span>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h2 style="margin:0">4. 本機 Inbound 與 agy ACP 自動即時回覆設定</h2>
      <span id="acpBadge" class="badge warn">未啟動</span>
    </div>
    <div class="check-row">
      <label><input id="arEnabled" type="checkbox" /> 啟用 ACP 自動即時回覆</label>
      <label><input id="arSandbox" type="checkbox" /> 啟用 --sandbox 安全沙盒</label>
      <label><input id="arContinue" type="checkbox" /> 啟用多輪對話延續</label>
    </div>
    <div class="grid-2">
      <div>
        <label for="agentName">本機代理名稱</label>
        <input id="agentName" type="text" placeholder="Antigravity" />
      </div>
      <div>
        <label for="inboundHost">本機監聽 Host</label>
        <input id="inboundHost" type="text" placeholder="0.0.0.0" />
      </div>
      <div>
        <label for="inboundPort">本機 A2A Port</label>
        <input id="inboundPort" type="number" min="1" max="65535" placeholder="9999" />
      </div>
      <div>
        <label for="blockingWaitMs">同步等待上限（毫秒）</label>
        <input id="blockingWaitMs" type="number" min="0" max="300000" placeholder="60000" />
      </div>
      <div style="grid-column:1 / -1">
        <label for="advertisedUrl">對外 Advertised URL（留空自動偵測）</label>
        <input id="advertisedUrl" type="text" placeholder="例如 http://192.0.2.10:9999" />
      </div>
      <div style="grid-column:1 / -1">
        <label for="arAgyPath">agy 執行檔路徑（基於安全考量唯讀，如需變更請手動編輯本機 <code>peers.json</code>）</label>
        <input id="arAgyPath" type="text" readonly placeholder="留空自動偵測 agy（或於 peers.json 手動設定完整路徑）" />
      </div>
      <div>
        <label for="arWorkspace">工作區目錄</label>
        <input id="arWorkspace" type="text" placeholder="留空則使用目前工作區目錄" />
      </div>
      <div>
        <label for="arModel">指定模型（留空使用 CLI 預設）</label>
        <input id="arModel" type="text" placeholder="例如 gemini-4-neon" />
      </div>
      <div>
        <label for="arEffort">思考強度（thought_level）</label>
        <select id="arEffort">
          <option value="low">low（快速，推薦）</option>
          <option value="medium">medium</option>
          <option value="high">high</option>
          <option value="xhigh">xhigh</option>
          <option value="">CLI 預設</option>
        </select>
      </div>
      <div>
        <label for="arMode">執行模式（mode）</label>
        <select id="arMode">
          <option value="auto">auto（自動安全模式，推薦）</option>
          <option value="default">default</option>
          <option value="accept-edits">accept-edits</option>
          <option value="plan">plan</option>
        </select>
      </div>
      <div>
        <label for="arTimeoutSec">ACP 單輪逾時（秒）</label>
        <input id="arTimeoutSec" type="number" min="5" max="600" placeholder="120" />
      </div>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="primary" onclick="saveSettings()">儲存本機與 ACP 設定</button>
      <span class="hint" style="margin:0">修改 Port 或 Host 後請重啟 Antigravity 套用；其餘設定立即生效。</span>
    </div>
  </section>

  <section class="card">
    <h2>5. 對端設定範本（即時同步）</h2>
    <div class="row" style="justify-content:space-between;margin-bottom:4px">
      <span class="info-label" style="font-size:12px"><code>~/.openclaw/.env</code></span>
      <button class="sm" onclick="copyTextById('envSnippet')">複製 .env</button>
    </div>
    <pre id="envSnippet">-</pre>

    <div class="row" style="justify-content:space-between;margin:12px 0 4px">
      <span class="info-label" style="font-size:12px"><code>~/.openclaw/openclaw.json</code>（<code>channels.a2a</code> 區塊）</span>
      <button class="sm" onclick="copyTextById('openclawSnippet')">複製 JSON</button>
    </div>
    <pre id="openclawSnippet">-</pre>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0">6. Inbound 收件匣紀錄</h2>
      <button class="sm" onclick="loadInbox()">重新整理</button>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:150px">Task ID</th>
          <th style="width:100px">來源</th>
          <th style="width:150px">狀態</th>
          <th>內容 / 回覆</th>
          <th style="width:140px">建立時間</th>
        </tr>
      </thead>
      <tbody id="inboxBody">
        <tr><td colspan="5" class="info-label">尚無傳入任務</td></tr>
      </tbody>
    </table>
  </section>
</div>

<div id="toast" class="toast"></div>

<script>
const SETUP_CSRF_TOKEN = ${safeCsrfLiteral};
let currentData = null;

async function apiFetch(url, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { ...(options.headers || {}), "X-AGY-Setup-Token": SETUP_CSRF_TOKEN };
  if (options.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  return fetch(url, { ...options, method, headers });
}

function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = "toast" + (isError ? " error" : "");
  el.style.display = "block";
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => { el.style.display = "none"; }, 2600);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast("已複製到剪貼簿");
  } catch {
    showToast("複製失敗，請手動選取", true);
  }
}
function copyTextById(id) { copyText(document.getElementById(id).textContent.trim()); }
function copyValue(id) { copyText(document.getElementById(id).value); }
function toggleInput(id) {
  const inp = document.getElementById(id);
  inp.type = inp.type === "password" ? "text" : "password";
}
function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function togglePeerTokenMode() {
  const useShared = document.getElementById("pfUseShared").checked;
  document.getElementById("pfIndependentBlock").style.display = useShared ? "none" : "block";
}

function resetPeerForm() {
  document.getElementById("peerFormTitle").textContent = "新增 Peer 連線";
  document.getElementById("pfName").value = "";
  document.getElementById("pfUrl").value = "";
  document.getElementById("pfRpcPath").value = "/a2a/v1";
  document.getElementById("pfCardPath").value = "/.well-known/agent-card.json";
  document.getElementById("pfDesc").value = "";
  document.getElementById("pfUseShared").checked = false;
  document.getElementById("pfSetDefault").checked = false;
  document.getElementById("pfTokenEnv").value = "";
  document.getElementById("pfToken").value = "";
  togglePeerTokenMode();
}

function editPeer(name) {
  if (!currentData || !currentData.peers) return;
  const p = currentData.peers.find((item) => item.name === name);
  if (!p) return;
  document.getElementById("peerFormTitle").textContent = "編輯 Peer：" + p.name;
  document.getElementById("pfName").value = p.name;
  document.getElementById("pfUrl").value = p.url || "";
  document.getElementById("pfRpcPath").value = p.rpcPath || "/a2a/v1";
  document.getElementById("pfCardPath").value = p.cardPath || "/.well-known/agent-card.json";
  document.getElementById("pfDesc").value = p.description || "";
  document.getElementById("pfUseShared").checked = Boolean(p.useSharedToken);
  document.getElementById("pfSetDefault").checked = Boolean(p.isDefault);
  document.getElementById("pfTokenEnv").value = p.tokenEnv || "";
  document.getElementById("pfToken").value = p.token || "";
  togglePeerTokenMode();
  document.getElementById("pfName").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function generatePeerTokenIntoInput() {
  try {
    const res = await apiFetch("/api/generate-peer-token", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "產生失敗");
    document.getElementById("pfToken").value = data.token;
    document.getElementById("pfToken").type = "text";
    showToast("已產生新 Token（記得按「儲存此 Peer」）");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function savePeer() {
  const payload = {
    name: document.getElementById("pfName").value.trim(),
    url: document.getElementById("pfUrl").value.trim(),
    rpcPath: document.getElementById("pfRpcPath").value.trim(),
    cardPath: document.getElementById("pfCardPath").value.trim(),
    description: document.getElementById("pfDesc").value.trim(),
    useSharedToken: document.getElementById("pfUseShared").checked,
    setDefault: document.getElementById("pfSetDefault").checked,
    tokenEnv: document.getElementById("pfTokenEnv").value.trim(),
    token: document.getElementById("pfToken").value.trim(),
  };
  try {
    const res = await apiFetch("/api/peers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "儲存失敗");
    renderData(data);
    showToast("Peer「" + payload.name + "」已儲存並生效");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function setDefaultPeer(name) {
  if (!currentData || !currentData.peers) return;
  const p = currentData.peers.find((item) => item.name === name);
  if (!p) return;
  try {
    const res = await apiFetch("/api/peers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...p, setDefault: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "設定失敗");
    renderData(data);
    showToast("已將「" + name + "」設為預設 Peer");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function testPeer(name) {
  const box = document.getElementById("peerTestBox");
  box.style.display = "block";
  box.className = "test-box";
  box.textContent = "正在測試連線至 " + name + " ...";
  try {
    const res = await apiFetch("/api/peers/" + encodeURIComponent(name) + "/test", { method: "POST" });
    const data = await res.json();
    if (data.ok) {
      box.className = "test-box ok";
      const skillCount = (data.summary && Array.isArray(data.summary.skills)) ? data.summary.skills.length : 0;
      box.textContent = "✅ 連線成功：" + name + "\\nAgent Card：" + data.cardUrl +
        "\\n名稱：" + (data.summary?.name || "-") + "（版本 " + (data.summary?.version || "-") + "，技能數 " + skillCount + "）";
    } else {
      box.className = "test-box err";
      box.textContent = "❌ 連線失敗：" + name + "\\n" + (data.error || "未知錯誤");
    }
  } catch (err) {
    box.className = "test-box err";
    box.textContent = "❌ 測試錯誤：" + err.message;
  }
}

async function deletePeer(name) {
  if (!confirm("確定要刪除 Peer「" + name + "」嗎？")) return;
  try {
    const res = await apiFetch("/api/peers/" + encodeURIComponent(name), { method: "DELETE" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "刪除失敗");
    renderData(data);
    showToast("已刪除 Peer「" + name + "」");
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderPeers(peers) {
  const tbody = document.getElementById("peersBody");
  if (!peers || peers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="info-label">尚未設定任何 Peer</td></tr>';
    return;
  }
  tbody.innerHTML = peers.map((p) => {
    const safeName = escapeHtml(p.name);
    const tokenMode = p.useSharedToken
      ? '<span class="pill default">共用 Token</span>'
      : '<span class="pill peer">' + escapeHtml(p.tokenEnv || "獨立 Token") + '</span>';
    return "<tr>" +
      '<td><strong>' + safeName + "</strong>" + (p.isDefault ? ' <span class="pill default">預設</span>' : "") + "</td>" +
      '<td class="mono">' + escapeHtml(p.url) + escapeHtml(p.rpcPath) + "</td>" +
      "<td>" + tokenMode + "</td>" +
      '<td><div class="row" style="gap:4px">' +
        '<button class="sm" data-peer-action="edit" data-peer-name="' + safeName + '">編輯</button>' +
        '<button class="sm" data-peer-action="test" data-peer-name="' + safeName + '">測試</button>' +
        (!p.isDefault ? '<button class="sm" data-peer-action="default" data-peer-name="' + safeName + '">設預設</button>' : "") +
        '<button class="sm danger" data-peer-action="delete" data-peer-name="' + safeName + '">刪除</button>' +
      "</div></td>" +
    "</tr>";
  }).join("");
}

function renderData(data) {
  currentData = data;
  const badge = document.getElementById("statusBadge");
  if (data.server && data.server.listening) {
    badge.textContent = "監聽中：" + data.server.listenHost + ":" + data.server.listenPort;
    badge.className = "badge";
  } else {
    badge.textContent = "設定埠：" + (data.inbound?.port || 9999) + "（共用模式）";
    badge.className = "badge warn";
  }

  const effectivePort = (data.server && data.server.listenPort) || data.inbound.port;
  const effectiveHost = (data.server && data.server.listenHost) || data.inbound.host;
  document.getElementById("listenAddr").textContent = effectiveHost + ":" + effectivePort;
  document.getElementById("cardUrl").textContent = data.urls.agentCardUrl;
  document.getElementById("healthUrl").textContent = data.urls.healthUrl;
  document.getElementById("fwCmd").textContent =
    'New-NetFirewallRule -DisplayName "Antigravity A2A Inbound" -Direction Inbound -Protocol TCP -LocalPort ' +
    effectivePort + ' -Action Allow';

  const addrBox = document.getElementById("allAddressesBox");
  if (Array.isArray(data.localAddresses) && data.localAddresses.length > 0) {
    addrBox.innerHTML = "<strong>本機可用 A2A RPC 端點：</strong>" +
      data.localAddresses.map((a) =>
        '<div class="row" style="margin-top:4px">' +
        '<span class="info-label" style="min-width:90px">' + escapeHtml(a.interface) + "</span>" +
        '<span class="mono" style="flex:1">' + escapeHtml(a.rpcUrl) + "</span>" +
        '<button class="sm" data-copy-text="' + escapeHtml(a.rpcUrl) + '">複製</button></div>'
      ).join("");
  } else {
    addrBox.innerHTML = "";
  }

  document.getElementById("sharedToken").value = data.sharedToken || "";
  document.getElementById("tokenSourceHint").textContent =
    "目前生效來源：" + (data.tokenSource || "unknown") +
    "（環境變數 " + (data.sharedTokenEnv || "A2A_ANTIGRAVITY_TOKEN") + " 若已設定將優先使用）";

  renderPeers(data.peers || []);

  document.getElementById("agentName").value = data.inbound?.agentName || "Antigravity";
  document.getElementById("inboundHost").value = data.inbound?.host || "0.0.0.0";
  document.getElementById("inboundPort").value = data.inbound?.port || 9999;
  document.getElementById("advertisedUrl").value = data.inbound?.advertisedUrl || "";
  document.getElementById("blockingWaitMs").value = data.inbound?.blockingWaitMs ?? 60000;

  const ar = data.autoReply || {};
  document.getElementById("arEnabled").checked = ar.enabled !== false;
  document.getElementById("arSandbox").checked = ar.sandbox !== false;
  document.getElementById("arContinue").checked = ar.continueContext !== false;
  document.getElementById("arAgyPath").value = ar.agyPath || "";
  document.getElementById("arWorkspace").value = ar.workspace || "";
  document.getElementById("arModel").value = ar.model || "";
  document.getElementById("arEffort").value = ar.effort ?? "low";
  document.getElementById("arMode").value = ar.mode || "auto";
  document.getElementById("arTimeoutSec").value = ar.timeoutSec || 120;

  const acpBadge = document.getElementById("acpBadge");
  if (ar.acpRunning) {
    acpBadge.textContent = "ACP 運作中（執行任務：" + (ar.activeJobs || 0) + "）";
    acpBadge.className = "badge";
  } else {
    acpBadge.textContent = ar.enabled !== false ? "ACP 待命中（收到訊息自動啟動）" : "ACP 已停用";
    acpBadge.className = "badge warn";
  }

  document.getElementById("envSnippet").textContent = data.snippets.env;
  document.getElementById("openclawSnippet").textContent = data.snippets.openclawJson;
}

async function loadSetup() {
  const res = await apiFetch("/api/setup");
  if (!res.ok) throw new Error("無法載入設定");
  renderData(await res.json());
}

async function generateSharedToken() {
  try {
    const res = await apiFetch("/api/generate-token", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "產生失敗");
    renderData(data);
    showToast("已自動產生新共用 Token（獨立 Peer Token 不受影響）");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveSharedToken() {
  try {
    const res = await apiFetch("/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sharedToken: document.getElementById("sharedToken").value.trim() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "儲存失敗");
    renderData(data);
    showToast("共用 Token 已儲存");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveSettings() {
  const payload = {
    agentName: document.getElementById("agentName").value.trim(),
    inboundHost: document.getElementById("inboundHost").value.trim(),
    inboundPort: Number(document.getElementById("inboundPort").value),
    advertisedUrl: document.getElementById("advertisedUrl").value.trim(),
    blockingWaitMs: Number(document.getElementById("blockingWaitMs").value),
    autoReply: {
      enabled: document.getElementById("arEnabled").checked,
      sandbox: document.getElementById("arSandbox").checked,
      continueContext: document.getElementById("arContinue").checked,
      workspace: document.getElementById("arWorkspace").value.trim(),
      model: document.getElementById("arModel").value.trim(),
      effort: document.getElementById("arEffort").value,
      mode: document.getElementById("arMode").value,
      timeoutSec: Number(document.getElementById("arTimeoutSec").value),
    },
  };
  try {
    const res = await apiFetch("/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "儲存失敗");
    renderData(data);
    showToast("本機與 ACP 設定已儲存");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadInbox() {
  try {
    const res = await apiFetch("/api/inbox");
    if (!res.ok) return;
    const data = await res.json();
    const tbody = document.getElementById("inboxBody");
    if (!data.tasks || data.tasks.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="info-label">尚無傳入任務</td></tr>';
      return;
    }
    tbody.innerHTML = data.tasks.map((t) => {
      const isWorking = t.state === "TASK_STATE_WORKING";
      const pillClass = isWorking ? "pill working" : "pill completed";
      const timeStr = t.createdAt ? new Date(t.createdAt).toLocaleString("zh-TW") : "-";
      const srcLabel = t.fromPeer ? '<span class="pill peer">' + escapeHtml(t.fromPeer) + "</span>" : escapeHtml(t.source || "-");
      return "<tr>" +
        '<td class="mono">' + escapeHtml(t.id) + "</td>" +
        "<td>" + srcLabel + "</td>" +
        '<td><span class="' + pillClass + '">' + escapeHtml(t.state) + "</span></td>" +
        "<td><div><strong>收：</strong>" + escapeHtml(t.text) + "</div>" +
        (t.replyText ? '<div style="margin-top:4px;color:#86efac"><strong>回：</strong>' + escapeHtml(t.replyText) + "</div>" : "") +
        "</td>" +
        "<td>" + escapeHtml(timeStr) + "</td>" +
      "</tr>";
    }).join("");
  } catch {}
}

document.addEventListener("click", (e) => {
  const peerBtn = e.target.closest("[data-peer-action]");
  if (peerBtn) {
    const action = peerBtn.getAttribute("data-peer-action");
    const name = peerBtn.getAttribute("data-peer-name") || "";
    if (action === "edit") editPeer(name);
    else if (action === "test") testPeer(name);
    else if (action === "default") setDefaultPeer(name);
    else if (action === "delete") deletePeer(name);
    return;
  }
  const copyBtn = e.target.closest("[data-copy-text]");
  if (copyBtn) {
    copyText(copyBtn.getAttribute("data-copy-text") || "");
  }
});

resetPeerForm();
loadSetup().catch((err) => showToast(err.message, true));
loadInbox();
setInterval(loadInbox, 5000);
</script>
</body>
</html>`;
}
