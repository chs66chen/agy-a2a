/**
 * AGY A2A 本機 Web 管理控制台（HTML 產生器 v1.6.0）
 *
 * 僅供本機直連 loopback（127.0.0.1 / ::1，禁止反向代理存取），並驗證 Host / Origin / CSRF Token 與 CSP nonce：
 * 1. 本機 A2A Port 與所有可用網路位址（VPN / 區網）
 * 2. 安全狀態警示、來源 IP 白名單（Fail-Closed）、流量限制與遷移備份檔清理
 * 3. 多 Peer 連線管理：每個 Peer 獨立的 Inbound / Outbound Token、來源白名單、頻率上限
 * 4. 本機 Inbound 與 agy ACP 自動即時回覆設定（agyPath 唯讀）
 * 5. 即時同步的對端設定範本
 * 6. 含來源識別（fromPeer）的 Inbound 收件匣紀錄
 */

export function renderSetupHtml(csrfToken = "", cspNonce = "") {
  const safeCsrfLiteral = JSON.stringify(String(csrfToken || "")).replace(/</g, "\\u003c");
  const safeNonce = String(cspNonce || "").replace(/[^A-Za-z0-9+/=_-]/g, "");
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
  .container { max-width: 980px; margin: 0 auto; }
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
  .subpanel h3 { margin: 0 0 8px; font-size: 13px; color: var(--text); }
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
  input[readonly] { opacity: 0.7; cursor: not-allowed; }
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
    margin: 0 4px 2px 0;
  }
  .pill.default { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; }
  .pill.working { background: rgba(245, 158, 11, 0.2); color: var(--warn); }
  .pill.completed { background: rgba(34, 197, 94, 0.2); color: var(--success); }
  .pill.peer { background: rgba(167, 139, 250, 0.2); color: #c4b5fd; }
  .pill.danger { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
  .warn-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .warn-item { padding: 8px 10px; border-radius: 8px; font-size: 12.5px; border: 1px solid var(--card-border); }
  .warn-item.critical { border-color: rgba(239, 68, 68, 0.55); background: rgba(239, 68, 68, 0.12); color: #fecaca; }
  .warn-item.warn { border-color: rgba(245, 158, 11, 0.5); background: rgba(245, 158, 11, 0.1); color: #fde68a; }
  .warn-item.info { border-color: rgba(56, 189, 248, 0.4); background: rgba(56, 189, 248, 0.08); color: #bae6fd; }
  .warn-item.ok { border-color: rgba(34, 197, 94, 0.45); background: rgba(34, 197, 94, 0.1); color: #bbf7d0; }
</style>
</head>
<body>
<div class="container">
  <header>
    <div>
      <h1>Antigravity A2A 管理控制台</h1>
      <div class="hint" style="margin:2px 0 0">僅限本機（127.0.0.1 / ::1）存取 — 管理多代理連線、Token、來源白名單、Port 與 agy ACP 自動回覆</div>
    </div>
    <span id="statusBadge" class="badge">載入中...</span>
  </header>

  <section class="card">
    <h2>1. 本機 Antigravity A2A 連線資訊</h2>
    <div class="info-grid" id="localInfoGrid">
      <div class="info-label">監聽位址 / Port</div>
      <div class="mono" id="listenAddr">-</div>
      <button class="sm" data-copy-id="listenAddr">複製</button>

      <div class="info-label">預設 Agent Card</div>
      <div class="mono" id="cardUrl">-</div>
      <button class="sm" data-copy-id="cardUrl">複製</button>

      <div class="info-label">健康檢查 URL</div>
      <div class="mono" id="healthUrl">-</div>
      <button class="sm" data-copy-id="healthUrl">複製</button>
    </div>
    <div id="allAddressesBox" class="hint" style="margin-top:10px"></div>
    <div class="hint">
      Windows 防火牆放行指令（以系統管理員 PowerShell 執行，僅允許私人網路）：
      <div class="row" style="margin-top:6px">
        <div class="mono" id="fwCmd" style="flex:1;font-size:12px">-</div>
        <button class="sm" data-copy-id="fwCmd">複製指令</button>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>2. 安全狀態、來源 IP 白名單與流量限制</h2>
    <ul class="warn-list" id="securityWarnings"><li class="warn-item info">載入中...</li></ul>
    <div class="subpanel">
      <label for="allowedCidrs">全域來源 IP 白名單（CIDR，以逗號分隔；不可為空，僅允許私有內網 / VPN 網段；本機直連一律允許）</label>
      <input id="allowedCidrs" type="text" placeholder="10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, fc00::/7" />
      <div class="grid-2" style="margin-top:12px">
        <div>
          <label for="maxPendingTasks">待處理任務上限（筆）</label>
          <input id="maxPendingTasks" type="number" min="1" max="1000" placeholder="20" />
        </div>
        <div>
          <label for="maxMessageChars">單則訊息長度上限（字元）</label>
          <input id="maxMessageChars" type="number" min="256" max="1000000" placeholder="32768" />
        </div>
        <div>
          <label for="peerRateLimitPerMin">每個 Peer 每分鐘請求上限（預設值）</label>
          <input id="peerRateLimitPerMin" type="number" min="1" max="10000" placeholder="30" />
        </div>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="primary" data-action="save-security">儲存白名單與流量限制</button>
        <span class="hint" style="margin:0">白名單立即生效；非白名單來源的所有請求（含 /health）一律回傳 403。</span>
      </div>
    </div>
    <div class="subpanel" id="backupBox" style="display:none">
      <div class="row" style="justify-content:space-between">
        <div>
          <strong style="font-size:13px;color:var(--warn)">偵測到舊版遷移備份檔（內含明文 Token）</strong>
          <div class="hint" id="backupListText" style="margin:4px 0 0"></div>
        </div>
        <button class="danger sm" data-action="cleanup-backups">一鍵清除備份檔</button>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0">3. A2A 連線（Peers）管理 — 每個 Peer 獨立的收／發 Token</h2>
      <button class="sm" data-action="new-peer">+ 新增 Peer</button>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:130px">名稱</th>
          <th>目標 URL / RPC 路徑</th>
          <th style="width:220px">Token 狀態</th>
          <th style="width:270px">操作</th>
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
        <button class="sm" data-action="new-peer">清空表單</button>
      </div>
      <div class="grid-2">
        <div>
          <label for="pfName">Peer 名稱（英數 / _ / - / .）</label>
          <input id="pfName" type="text" placeholder="例如 openclaw、hermes" />
        </div>
        <div>
          <label for="pfUrl">目標基底 URL（VPN / 內網位址）</label>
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

      <div class="grid-2" style="margin-top:12px">
        <div class="subpanel" style="margin-top:0">
          <h3>Inbound Token（對方 → Antigravity）</h3>
          <div class="hint" style="margin:0 0 8px">對方呼叫本機時使用。由本機產生後提供給對方。</div>
          <label for="pfInboundToken">Inbound Bearer Token</label>
          <div class="row">
            <input id="pfInboundToken" type="password" placeholder="留空將於新增時自動產生" />
            <button class="sm" data-toggle-input="pfInboundToken">顯/隱</button>
            <button class="sm" data-copy-value="pfInboundToken">複製</button>
            <button class="sm" data-action="gen-inbound">產生</button>
          </div>
          <label for="pfInboundTokenEnv" style="margin-top:8px">Inbound 環境變數名稱（選填，優先於上方值）</label>
          <input id="pfInboundTokenEnv" type="text" placeholder="例如 HERMES_INBOUND_TOKEN" />
        </div>
        <div class="subpanel" style="margin-top:0">
          <h3>Outbound Token（Antigravity → 對方）</h3>
          <div class="hint" style="margin:0 0 8px">本機呼叫對方時使用。由對方提供，請勿與 Inbound Token 相同。</div>
          <label for="pfOutboundToken">Outbound Bearer Token</label>
          <div class="row">
            <input id="pfOutboundToken" type="password" placeholder="由對方提供" />
            <button class="sm" data-toggle-input="pfOutboundToken">顯/隱</button>
            <button class="sm" data-copy-value="pfOutboundToken">複製</button>
          </div>
          <label for="pfOutboundTokenEnv" style="margin-top:8px">Outbound 環境變數名稱（選填，優先於上方值）</label>
          <input id="pfOutboundTokenEnv" type="text" placeholder="例如 HERMES_OUTBOUND_TOKEN" />
        </div>
      </div>

      <div class="grid-2" style="margin-top:12px">
        <div>
          <label for="pfAllowedCidrs">此 Peer 專屬來源白名單（CIDR，選填，逗號分隔）</label>
          <input id="pfAllowedCidrs" type="text" placeholder="例如 100.64.0.0/10（留空 = 沿用全域白名單）" />
        </div>
        <div>
          <label for="pfRateLimit">此 Peer 每分鐘請求上限（選填）</label>
          <input id="pfRateLimit" type="number" min="1" max="10000" placeholder="留空 = 沿用全域預設" />
        </div>
      </div>

      <div class="check-row" style="margin-top:12px">
        <label><input id="pfSetDefault" type="checkbox" /> 設為預設 Peer</label>
      </div>

      <div class="row" style="margin-top:6px">
        <button class="primary" data-action="save-peer">儲存此 Peer</button>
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
        <label for="inboundHost">本機監聽 Host（建議填 VPN / 內網介面 IP）</label>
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
        <label for="arWorkspace">工作區目錄（建議使用獨立的空資料夾）</label>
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
      <div>
        <label for="arMaxConcurrency">ACP 最大並行數</label>
        <input id="arMaxConcurrency" type="number" min="1" max="16" placeholder="2" />
      </div>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="primary" data-action="save-settings">儲存本機與 ACP 設定</button>
      <span class="hint" style="margin:0">修改 Port 或 Host 後請重啟 Antigravity 套用；其餘設定立即生效。</span>
    </div>
  </section>

  <section class="card">
    <h2>5. 預設 Peer 的對端設定範本（即時同步）</h2>
    <div class="hint" style="margin:0 0 8px">Inbound Token 給對方用來呼叫本機；Outbound Token 是本機呼叫對方時送出的值。OpenClaw 各版本欄位語意可能不同，請依實際版本對應。</div>
    <div class="row" style="justify-content:space-between;margin-bottom:4px">
      <span class="info-label" style="font-size:12px"><code>~/.openclaw/.env</code></span>
      <button class="sm" data-copy-id="envSnippet">複製 .env</button>
    </div>
    <pre id="envSnippet">-</pre>

    <div class="row" style="justify-content:space-between;margin:12px 0 4px">
      <span class="info-label" style="font-size:12px"><code>~/.openclaw/openclaw.json</code>（<code>channels.a2a</code> 區塊）</span>
      <button class="sm" data-copy-id="openclawSnippet">複製 JSON</button>
    </div>
    <pre id="openclawSnippet">-</pre>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0">6. Inbound 收件匣紀錄</h2>
      <button class="sm" data-action="reload-inbox">重新整理</button>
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

<script nonce="${safeNonce}">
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

async function postJson(url, payload) {
  const res = await apiFetch(url, { method: "POST", body: JSON.stringify(payload) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "操作失敗");
  return data;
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
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function val(id) { return document.getElementById(id).value.trim(); }
function setVal(id, v) { document.getElementById(id).value = v ?? ""; }

function resetPeerForm() {
  document.getElementById("peerFormTitle").textContent = "新增 Peer 連線";
  ["pfName", "pfUrl", "pfDesc", "pfInboundToken", "pfInboundTokenEnv", "pfOutboundToken", "pfOutboundTokenEnv", "pfAllowedCidrs", "pfRateLimit"].forEach((id) => setVal(id, ""));
  setVal("pfRpcPath", "/a2a/v1");
  setVal("pfCardPath", "/.well-known/agent-card.json");
  document.getElementById("pfSetDefault").checked = false;
  document.getElementById("pfName").readOnly = false;
}

function editPeer(name) {
  if (!currentData || !currentData.peers) return;
  const p = currentData.peers.find((item) => item.name === name);
  if (!p) return;
  document.getElementById("peerFormTitle").textContent = "編輯 Peer：" + p.name;
  setVal("pfName", p.name);
  document.getElementById("pfName").readOnly = true;
  setVal("pfUrl", p.url);
  setVal("pfRpcPath", p.rpcPath || "/a2a/v1");
  setVal("pfCardPath", p.cardPath || "/.well-known/agent-card.json");
  setVal("pfDesc", p.description);
  setVal("pfInboundToken", p.inboundToken);
  setVal("pfInboundTokenEnv", p.inboundTokenEnv);
  setVal("pfOutboundToken", p.outboundToken);
  setVal("pfOutboundTokenEnv", p.outboundTokenEnv);
  setVal("pfAllowedCidrs", (p.allowedCidrs || []).join(", "));
  setVal("pfRateLimit", p.rateLimitPerMin || "");
  document.getElementById("pfSetDefault").checked = Boolean(p.isDefault);
  document.getElementById("pfName").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function generateInboundIntoInput() {
  try {
    const res = await apiFetch("/api/generate-peer-token", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "產生失敗");
    setVal("pfInboundToken", data.token);
    document.getElementById("pfInboundToken").type = "text";
    showToast("已產生新 Inbound Token（記得按「儲存此 Peer」）");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function savePeer() {
  const payload = {
    name: val("pfName"),
    url: val("pfUrl"),
    rpcPath: val("pfRpcPath"),
    cardPath: val("pfCardPath"),
    description: val("pfDesc"),
    inboundToken: val("pfInboundToken"),
    inboundTokenEnv: val("pfInboundTokenEnv"),
    outboundToken: val("pfOutboundToken"),
    outboundTokenEnv: val("pfOutboundTokenEnv"),
    allowedCidrs: val("pfAllowedCidrs"),
    rateLimitPerMin: val("pfRateLimit"),
    setDefault: document.getElementById("pfSetDefault").checked,
  };
  if (payload.inboundToken && payload.outboundToken && payload.inboundToken === payload.outboundToken) {
    if (!confirm("Inbound 與 Outbound Token 相同，任一端外洩將導致雙向失守。仍要儲存嗎？")) return;
  }
  try {
    renderData(await postJson("/api/peers", payload));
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
    renderData(await postJson("/api/peers", { name: p.name, url: p.url, setDefault: true }));
    showToast("已將「" + name + "」設為預設 Peer");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function rotateInbound(name) {
  if (!confirm("確定要輪替 Peer「" + name + "」的 Inbound Token 嗎？輪替後需將新 Token 提供給對方，舊 Token 立即失效。")) return;
  try {
    renderData(await postJson("/api/generate-token", { peer: name }));
    showToast("已輪替「" + name + "」的 Inbound Token，請至編輯表單複製新值");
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

function sourceLabel(source) {
  if (!source || source === "none") return "未設定";
  if (source === "config") return "設定檔";
  return escapeHtml(source);
}

function renderPeers(peers) {
  const tbody = document.getElementById("peersBody");
  if (!peers || peers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="info-label">尚未設定任何 Peer</td></tr>';
    return;
  }
  tbody.innerHTML = peers.map((p) => {
    const safeName = escapeHtml(p.name);
    let tokenInfo =
      '<span class="pill peer">收：' + sourceLabel(p.inboundTokenSource) + '</span>' +
      '<span class="pill peer">發：' + sourceLabel(p.outboundTokenSource) + '</span>';
    if (p.duplicateInbound) tokenInfo += '<span class="pill danger">Inbound 與其他 Peer 重複</span>';
    if (p.sameTokenBothDirections) tokenInfo += '<span class="pill danger">收發同一組</span>';
    if (p.allowedCidrs && p.allowedCidrs.length) tokenInfo += '<span class="pill">專屬白名單</span>';
    return "<tr>" +
      '<td><strong>' + safeName + "</strong>" + (p.isDefault ? ' <span class="pill default">預設</span>' : "") + "</td>" +
      '<td class="mono">' + escapeHtml(p.url) + escapeHtml(p.rpcPath) + "</td>" +
      "<td>" + tokenInfo + "</td>" +
      '<td><div class="row" style="gap:4px">' +
        '<button class="sm" data-peer-action="edit" data-peer-name="' + safeName + '">編輯</button>' +
        '<button class="sm" data-peer-action="test" data-peer-name="' + safeName + '">測試</button>' +
        '<button class="sm" data-peer-action="rotate" data-peer-name="' + safeName + '">輪替 Inbound</button>' +
        (!p.isDefault ? '<button class="sm" data-peer-action="default" data-peer-name="' + safeName + '">設預設</button>' : "") +
        '<button class="sm danger" data-peer-action="delete" data-peer-name="' + safeName + '">刪除</button>' +
      "</div></td>" +
    "</tr>";
  }).join("");
}

function renderWarnings(warnings) {
  const list = document.getElementById("securityWarnings");
  if (!warnings || warnings.length === 0) {
    list.innerHTML = '<li class="warn-item ok">✅ 目前未偵測到網路曝露或 Token 衛生問題</li>';
    return;
  }
  const icon = { critical: "⛔", warn: "⚠️", info: "ℹ️" };
  list.innerHTML = warnings.map((w) =>
    '<li class="warn-item ' + escapeHtml(w.level) + '">' + (icon[w.level] || "") + " " + escapeHtml(w.message) + "</li>"
  ).join("");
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
    'New-NetFirewallRule -DisplayName "AGY A2A Inbound (LAN/VPN)" -Direction Inbound -Protocol TCP -LocalPort ' +
    effectivePort + ' -Profile Private -Action Allow';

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

  renderWarnings(data.securityWarnings || []);
  const backupBox = document.getElementById("backupBox");
  const backupFiles = Array.isArray(data.backupFiles) ? data.backupFiles : [];
  if (backupFiles.length > 0) {
    backupBox.style.display = "block";
    document.getElementById("backupListText").textContent =
      "檔案：" + backupFiles.map((b) => b.name + " (" + b.size + " bytes)").join("、") +
      " — 確認升級正常運作後即可刪除。";
  } else {
    backupBox.style.display = "none";
  }
  setVal("allowedCidrs", (data.inbound?.allowedCidrs || []).join(", "));
  setVal("maxPendingTasks", data.inbound?.maxPendingTasks ?? 20);
  setVal("maxMessageChars", data.inbound?.maxMessageChars ?? 32768);
  setVal("peerRateLimitPerMin", data.inbound?.peerRateLimitPerMin ?? 30);

  renderPeers(data.peers || []);

  setVal("agentName", data.inbound?.agentName || "Antigravity");
  setVal("inboundHost", data.inbound?.host || "0.0.0.0");
  setVal("inboundPort", data.inbound?.port || 9999);
  setVal("advertisedUrl", data.inbound?.advertisedUrl || "");
  setVal("blockingWaitMs", data.inbound?.blockingWaitMs ?? 60000);

  const ar = data.autoReply || {};
  document.getElementById("arEnabled").checked = ar.enabled !== false;
  document.getElementById("arSandbox").checked = ar.sandbox !== false;
  document.getElementById("arContinue").checked = ar.continueContext !== false;
  setVal("arAgyPath", ar.agyPath || "");
  setVal("arWorkspace", ar.workspace || "");
  setVal("arModel", ar.model || "");
  document.getElementById("arEffort").value = ar.effort ?? "low";
  document.getElementById("arMode").value = ar.mode || "auto";
  setVal("arTimeoutSec", ar.timeoutSec || 120);
  setVal("arMaxConcurrency", ar.maxConcurrency || 2);

  const acpBadge = document.getElementById("acpBadge");
  if (ar.acpRunning) {
    acpBadge.textContent = "ACP 運作中（執行任務：" + (ar.activeJobs || 0) + "）";
    acpBadge.className = "badge";
  } else {
    acpBadge.textContent = ar.enabled !== false ? "ACP 待命中（收到訊息自動啟動）" : "ACP 已停用";
    acpBadge.className = "badge warn";
  }

  document.getElementById("envSnippet").textContent = data.snippets?.env || "-";
  document.getElementById("openclawSnippet").textContent = data.snippets?.openclawJson || "-";
}

async function loadSetup() {
  const res = await apiFetch("/api/setup");
  if (!res.ok) throw new Error("無法載入設定");
  renderData(await res.json());
}

async function cleanupBackups() {
  if (!confirm("確定要永久刪除所有舊版遷移備份檔（*.bak-* / *.corrupt-*）嗎？")) return;
  try {
    const data = await postJson("/api/cleanup-backups", {});
    renderData(data);
    showToast("已清除 " + ((data.removedBackups || []).length) + " 個備份檔");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveSecurity() {
  try {
    renderData(await postJson("/api/setup", {
      allowedCidrs: val("allowedCidrs"),
      maxPendingTasks: Number(val("maxPendingTasks")),
      maxMessageChars: Number(val("maxMessageChars")),
      peerRateLimitPerMin: Number(val("peerRateLimitPerMin")),
    }));
    showToast("來源白名單與流量限制已儲存");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveSettings() {
  const payload = {
    agentName: val("agentName"),
    inboundHost: val("inboundHost"),
    inboundPort: Number(val("inboundPort")),
    advertisedUrl: val("advertisedUrl"),
    blockingWaitMs: Number(val("blockingWaitMs")),
    autoReply: {
      enabled: document.getElementById("arEnabled").checked,
      sandbox: document.getElementById("arSandbox").checked,
      continueContext: document.getElementById("arContinue").checked,
      workspace: val("arWorkspace"),
      model: val("arModel"),
      effort: document.getElementById("arEffort").value,
      mode: document.getElementById("arMode").value,
      timeoutSec: Number(val("arTimeoutSec")),
      maxConcurrency: Number(val("arMaxConcurrency")),
    },
  };
  try {
    renderData(await postJson("/api/setup", payload));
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
    else if (action === "rotate") rotateInbound(name);
    else if (action === "default") setDefaultPeer(name);
    else if (action === "delete") deletePeer(name);
    return;
  }
  const actionBtn = e.target.closest("[data-action]");
  if (actionBtn) {
    const action = actionBtn.getAttribute("data-action");
    if (action === "new-peer") resetPeerForm();
    else if (action === "gen-inbound") generateInboundIntoInput();
    else if (action === "save-peer") savePeer();
    else if (action === "save-security") saveSecurity();
    else if (action === "cleanup-backups") cleanupBackups();
    else if (action === "save-settings") saveSettings();
    else if (action === "reload-inbox") loadInbox();
    return;
  }
  const toggleBtn = e.target.closest("[data-toggle-input]");
  if (toggleBtn) {
    const inp = document.getElementById(toggleBtn.getAttribute("data-toggle-input"));
    if (inp) inp.type = inp.type === "password" ? "text" : "password";
    return;
  }
  const copyValueBtn = e.target.closest("[data-copy-value]");
  if (copyValueBtn) {
    const inp = document.getElementById(copyValueBtn.getAttribute("data-copy-value"));
    if (inp) copyText(inp.value);
    return;
  }
  const copyIdBtn = e.target.closest("[data-copy-id]");
  if (copyIdBtn) {
    const el = document.getElementById(copyIdBtn.getAttribute("data-copy-id"));
    if (el) copyText(el.textContent.trim());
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
