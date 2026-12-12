/**
 * AGY A2A 本機 Web 管理控制台（HTML 產生器 v1.10.1）
 *
 * 僅供本機直連 loopback（127.0.0.1 / ::1，禁止反向代理存取），並驗證 Host / Origin / CSRF Token 與 CSP nonce：
 * 1. 本機 A2A Port 與所有可用網路位址（VPN / 區網）
 * 2. 安全狀態警示、來源 IP 白名單（Fail-Closed）、流量限制與遷移備份檔清理
 * 3. 多 Peer 連線管理：每個 Peer 獨立的 Inbound / Outbound Token、來源白名單、頻率上限
 * 4. 本機 Inbound、介面語系（auto / zh-TW / en）與 agy ACP 自動即時回覆設定（agyPath 唯讀）
 * 5. 即時同步的對端設定範本
 * 6. 含來源識別（fromPeer）的 Inbound 收件匣紀錄
 *
 * 支援繁體中文（zh-TW）與英文（en）即時切換，並支援 URL ?lang=en / ?lang=zh-TW。
 */

/**
 * 產生未解鎖狀態的 /setup 金鑰驗證頁面（絕不內嵌 CSRF Token 或任何設定/Token 資訊）。
 */
export function renderSetupUnlockHtml(cspNonce = "", initialLang = "", keyFileName = "peers.json.setup-key") {
  const safeNonce = String(cspNonce || "").replace(/[^A-Za-z0-9+/=_-]/g, "");
  const safeKeyFile = String(keyFileName || "peers.json.setup-key").replace(/[&<>"']/g, "");
  const isEn = initialLang === "en";
  return `<!DOCTYPE html>
<html lang="${isEn ? "en" : "zh-Hant"}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Antigravity A2A 管理控制台</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; background:#0f172a; color:#f1f5f9; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft JhengHei",sans-serif; }
  .box { width:100%; max-width:440px; background:#1e293b; border:1px solid #334155; border-radius:14px; padding:24px; }
  h1 { margin:0 0 8px; font-size:20px; }
  p { margin:0 0 14px; font-size:13px; color:#94a3b8; line-height:1.5; }
  input { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #334155; background:#0b1120; color:#f1f5f9; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:13px; }
  button { margin-top:12px; width:100%; padding:9px 14px; border:0; border-radius:8px; background:#38bdf8; color:#082f49; font-weight:700; font-size:13px; cursor:pointer; }
  button:hover { background:#0ea5e9; }
  .err { margin-top:10px; font-size:12.5px; color:#fca5a5; min-height:18px; }
  code { background:#020617; padding:2px 6px; border-radius:4px; }
</style>
</head>
<body>
<div class="box">
  <h1>${isEn ? "Antigravity A2A Console Locked" : "Antigravity A2A 管理控制台（已鎖定）"}</h1>
  <p>${
    isEn
      ? `Enter the local access key from <code>${safeKeyFile}</code> (or your <code>AGY_A2A_SETUP_KEY</code> env var, 32+ chars) to unlock. Both direct browser visits and links opened from the AGY A2A sidebar dashboard require this key to prevent unauthorized access via SSH/port forwarding.`
      : `請輸入本機金鑰檔 <code>${safeKeyFile}</code> 中的存取金鑰（或自訂 32 字元以上的 <code>AGY_A2A_SETUP_KEY</code> 環境變數）以解鎖。無論直接開啟網頁或從 AGY A2A 側邊欄看板點「設定頁」，皆需驗證此金鑰，以防止透過 SSH / 通訊埠轉發遠端讀取 Token。`
  }</p>
  <form id="unlockForm">
    <input id="keyInput" type="password" autocomplete="off" placeholder="${isEn ? "Paste setup access key..." : "貼上存取金鑰..."}" required />
    <button type="submit">${isEn ? "Unlock Console" : "解鎖管理控制台"}</button>
  </form>
  <div id="errBox" class="err"></div>
</div>
<script nonce="${safeNonce}">
document.getElementById("unlockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errBox = document.getElementById("errBox");
  errBox.textContent = "";
  const key = document.getElementById("keyInput").value.trim();
  try {
    const res = await fetch("/api/setup-unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      errBox.textContent = data.error || "${isEn ? "Invalid key" : "金鑰無效"}";
      return;
    }
    window.location.reload();
  } catch (err) {
    errBox.textContent = String(err && err.message ? err.message : err);
  }
});
</script>
</body>
</html>`;
}

export function renderSetupHtml(csrfToken = "", cspNonce = "", initialLang = "") {
  const safeCsrfLiteral = JSON.stringify(String(csrfToken || "")).replace(/</g, "\\u003c");
  const safeInitialLangLiteral = JSON.stringify(
    initialLang === "en" || initialLang === "zh-TW" ? initialLang : ""
  ).replace(/</g, "\\u003c");
  const safeNonce = String(cspNonce || "").replace(/[^A-Za-z0-9+/=_-]/g, "");
  return `<!DOCTYPE html>
<html lang="${initialLang === "en" ? "en" : "zh-Hant"}">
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
  .header-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .lang-switch {
    display: inline-flex;
    border: 1px solid var(--card-border);
    border-radius: 999px;
    overflow: hidden;
    background: var(--input-bg);
  }
  .lang-switch button {
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 600;
  }
  .lang-switch button:hover { background: rgba(56, 189, 248, 0.14); color: var(--text); }
  .lang-switch button.active { background: var(--accent); color: #082f49; }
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
  footer {
    margin-top: 18px;
    text-align: center;
    font-size: 12px;
    color: var(--muted);
  }
</style>
</head>
<body>
<div class="container">
  <header>
    <div>
      <h1 data-i18n="headerTitle">Antigravity A2A 管理控制台</h1>
      <div class="hint" style="margin:2px 0 0" data-i18n="headerSubtitle">僅限本機（127.0.0.1 / ::1）存取 — 管理多代理連線、Token、來源白名單、Port 與 agy ACP 自動回覆</div>
    </div>
    <div class="header-right">
      <div class="lang-switch" role="group" aria-label="Language">
        <button type="button" data-lang="zh-TW">繁中</button>
        <button type="button" data-lang="en">EN</button>
      </div>
      <span id="statusBadge" class="badge" data-i18n="loading">載入中...</span>
    </div>
  </header>

  <section class="card">
    <h2 data-i18n="sec1Title">1. 本機 Antigravity A2A 連線資訊</h2>
    <div class="info-grid" id="localInfoGrid">
      <div class="info-label" data-i18n="listenAddrLabel">監聽位址 / Port</div>
      <div class="mono" id="listenAddr">-</div>
      <button class="sm" data-copy-id="listenAddr" data-i18n="copy">複製</button>

      <div class="info-label" data-i18n="cardUrlLabel">預設 Agent Card</div>
      <div class="mono" id="cardUrl">-</div>
      <button class="sm" data-copy-id="cardUrl" data-i18n="copy">複製</button>

      <div class="info-label" data-i18n="healthUrlLabel">健康檢查 URL</div>
      <div class="mono" id="healthUrl">-</div>
      <button class="sm" data-copy-id="healthUrl" data-i18n="copy">複製</button>
    </div>
    <div id="allAddressesBox" class="hint" style="margin-top:10px"></div>
    <div class="hint">
      <span data-i18n="fwHint">Windows 防火牆放行指令（以系統管理員 PowerShell 執行，僅允許私人網路）：</span>
      <div class="row" style="margin-top:6px">
        <div class="mono" id="fwCmd" style="flex:1;font-size:12px">-</div>
        <button class="sm" data-copy-id="fwCmd" data-i18n="copyCmd">複製指令</button>
      </div>
    </div>
  </section>

  <section class="card">
    <h2 data-i18n="sec2Title">2. 安全狀態、來源 IP 白名單與流量限制</h2>
    <ul class="warn-list" id="securityWarnings"><li class="warn-item info" data-i18n="loading">載入中...</li></ul>
    <div class="subpanel">
      <label for="allowedCidrs" data-i18n="allowedCidrsLabel">全域來源 IP 白名單（CIDR，以逗號分隔；不可為空，僅允許私有內網 / VPN 網段；本機直連一律允許）</label>
      <input id="allowedCidrs" type="text" placeholder="10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, fc00::/7" />
      <div class="grid-2" style="margin-top:12px">
        <div>
          <label for="maxPendingTasks" data-i18n="maxPendingTasksLabel">待處理任務上限（筆）</label>
          <input id="maxPendingTasks" type="number" min="1" max="1000" placeholder="20" />
        </div>
        <div>
          <label for="maxMessageChars" data-i18n="maxMessageCharsLabel">單則訊息長度上限（字元）</label>
          <input id="maxMessageChars" type="number" min="256" max="1000000" placeholder="32768" />
        </div>
        <div>
          <label for="peerRateLimitPerMin" data-i18n="peerRateLimitLabel">每個 Peer 每分鐘請求上限（預設值）</label>
          <input id="peerRateLimitPerMin" type="number" min="1" max="10000" placeholder="30" />
        </div>
        <div>
          <label for="taskTtlSec" data-i18n="taskTtlSecLabel">處理中任務過期上限（秒，防止卡死 429）</label>
          <input id="taskTtlSec" type="number" min="30" max="86400" placeholder="600" />
        </div>
        <div>
          <label for="maxConnsPerIp" data-i18n="maxConnsPerIpLabel">單一來源 IP 並行連線上限（1～256）</label>
          <input id="maxConnsPerIp" type="number" min="1" max="256" placeholder="8" />
        </div>
      </div>
      <div class="check-row" style="margin-top:12px;margin-bottom:4px">
        <label><input id="rejectDuplicateTokens" type="checkbox" /> <span data-i18n="rejectDupTokensLabel">封鎖重複 Inbound Token（開啟後：執行期回傳 401、寫入端拒絕重複；預設關閉）</span></label>
        <label><input id="allowMcpPeerRegistration" type="checkbox" /> <span data-i18n="allowMcpPeerRegLabel">允許 MCP 工具新增 Peer 或變更目標 URL（預設關閉）</span></label>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="primary" data-action="save-security" data-i18n="saveSecurityBtn">儲存白名單與流量限制</button>
        <span class="hint" style="margin:0" data-i18n="allowlistImmediateHint">白名單立即生效；非白名單來源的所有請求（含 /health）一律回傳 403。</span>
      </div>
    </div>
    <div class="subpanel" id="backupBox" style="display:none">
      <div class="row" style="justify-content:space-between">
        <div>
          <strong style="font-size:13px;color:var(--warn)" data-i18n="backupTitle">偵測到舊版遷移備份檔（內含明文 Token）</strong>
          <div class="hint" id="backupListText" style="margin:4px 0 0"></div>
        </div>
        <button class="danger sm" data-action="cleanup-backups" data-i18n="cleanupBackupsBtn">一鍵清除備份檔</button>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0" data-i18n="sec3Title">3. A2A 連線（Peers）管理 — 每個 Peer 獨立的收／發 Token</h2>
      <button class="sm" data-action="new-peer" data-i18n="addPeerBtn">+ 新增 Peer</button>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:130px" data-i18n="thName">名稱</th>
          <th data-i18n="thUrl">目標 URL / RPC 路徑</th>
          <th style="width:220px" data-i18n="thTokenStatus">Token 狀態</th>
          <th style="width:270px" data-i18n="thActions">操作</th>
        </tr>
      </thead>
      <tbody id="peersBody">
        <tr><td colspan="4" class="info-label" data-i18n="loading">載入中...</td></tr>
      </tbody>
    </table>
    <div id="peerTestBox" class="test-box"></div>

    <div class="subpanel">
      <div class="row" style="justify-content:space-between;margin-bottom:10px">
        <strong id="peerFormTitle" style="font-size:13px;color:var(--accent)" data-i18n="peerFormTitleNew">新增 Peer 連線</strong>
        <button class="sm" data-action="new-peer" data-i18n="clearFormBtn">清空表單</button>
      </div>
      <div class="grid-2">
        <div>
          <label for="pfName" data-i18n="pfNameLabel">Peer 名稱（英數 / _ / - / .）</label>
          <input id="pfName" type="text" data-i18n-placeholder="pfNamePlaceholder" placeholder="例如 openclaw、hermes" />
        </div>
        <div>
          <label for="pfUrl" data-i18n="pfUrlLabel">目標基底 URL（VPN / 內網位址）</label>
          <input id="pfUrl" type="text" data-i18n-placeholder="pfUrlPlaceholder" placeholder="例如 http://192.0.2.10:9900" />
        </div>
        <div>
          <label for="pfRpcPath" data-i18n="pfRpcPathLabel">JSON-RPC 路徑（OpenClaw 用 /a2a/v1；Hermes 用 /）</label>
          <input id="pfRpcPath" type="text" placeholder="/a2a/v1" />
        </div>
        <div>
          <label for="pfCardPath" data-i18n="pfCardPathLabel">Agent Card 路徑</label>
          <input id="pfCardPath" type="text" placeholder="/.well-known/agent-card.json" />
        </div>
        <div style="grid-column:1 / -1">
          <label for="pfDesc" data-i18n="pfDescLabel">備註說明</label>
          <input id="pfDesc" type="text" data-i18n-placeholder="pfDescPlaceholder" placeholder="例如 Hermes A2A Endpoint" />
        </div>
      </div>

      <div class="grid-2" style="margin-top:12px">
        <div class="subpanel" style="margin-top:0">
          <h3 data-i18n="inboundTokenHeading">Inbound Token（對方 → Antigravity）</h3>
          <div class="hint" style="margin:0 0 8px" data-i18n="inboundTokenHint">對方呼叫本機時使用。由本機產生後提供給對方。</div>
          <label for="pfInboundToken" data-i18n="inboundTokenLabel">Inbound Bearer Token</label>
          <div class="row">
            <input id="pfInboundToken" type="password" data-i18n-placeholder="inboundTokenPlaceholder" placeholder="留空將於新增時自動產生" />
            <button class="sm" data-toggle-input="pfInboundToken" data-i18n="toggleBtn">顯/隱</button>
            <button class="sm" data-copy-value="pfInboundToken" data-i18n="copy">複製</button>
            <button class="sm" data-action="gen-inbound" data-i18n="genBtn">產生</button>
          </div>
          <label for="pfInboundTokenEnv" style="margin-top:8px" data-i18n="inboundTokenEnvLabel">Inbound 環境變數名稱（選填，優先於上方值）</label>
          <input id="pfInboundTokenEnv" type="text" data-i18n-placeholder="inboundTokenEnvPlaceholder" placeholder="例如 HERMES_INBOUND_TOKEN" />
        </div>
        <div class="subpanel" style="margin-top:0">
          <h3 data-i18n="outboundTokenHeading">Outbound Token（Antigravity → 對方）</h3>
          <div class="hint" style="margin:0 0 8px" data-i18n="outboundTokenHint">本機呼叫對方時使用。由對方提供，請勿與 Inbound Token 相同。</div>
          <label for="pfOutboundToken" data-i18n="outboundTokenLabel">Outbound Bearer Token</label>
          <div class="row">
            <input id="pfOutboundToken" type="password" data-i18n-placeholder="outboundTokenPlaceholder" placeholder="由對方提供" />
            <button class="sm" data-toggle-input="pfOutboundToken" data-i18n="toggleBtn">顯/隱</button>
            <button class="sm" data-copy-value="pfOutboundToken" data-i18n="copy">複製</button>
          </div>
          <label for="pfOutboundTokenEnv" style="margin-top:8px" data-i18n="outboundTokenEnvLabel">Outbound 環境變數名稱（選填，優先於上方值）</label>
          <input id="pfOutboundTokenEnv" type="text" data-i18n-placeholder="outboundTokenEnvPlaceholder" placeholder="例如 HERMES_OUTBOUND_TOKEN" />
        </div>
      </div>

      <div class="grid-2" style="margin-top:12px">
        <div>
          <label for="pfAllowedCidrs" data-i18n="pfAllowedCidrsLabel">此 Peer 專屬來源白名單（CIDR，選填，逗號分隔）</label>
          <input id="pfAllowedCidrs" type="text" data-i18n-placeholder="pfAllowedCidrsPlaceholder" placeholder="例如 100.64.0.0/10（留空 = 沿用全域白名單）" />
        </div>
        <div>
          <label for="pfRateLimit" data-i18n="pfRateLimitLabel">此 Peer 每分鐘請求上限（選填）</label>
          <input id="pfRateLimit" type="number" min="1" max="10000" data-i18n-placeholder="pfRateLimitPlaceholder" placeholder="留空 = 沿用全域預設" />
        </div>
      </div>

      <div class="check-row" style="margin-top:12px">
        <label><input id="pfSetDefault" type="checkbox" /> <span data-i18n="pfSetDefaultLabel">設為預設 Peer</span></label>
      </div>

      <div class="row" style="margin-top:6px">
        <button class="primary" data-action="save-peer" data-i18n="savePeerBtn">儲存此 Peer</button>
        <span class="hint" style="margin:0" data-i18n="savePeerHint">儲存後立即寫入 peers.json 並生效（免重啟）。</span>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h2 style="margin:0" data-i18n="sec4Title">4. 本機 Inbound 與 agy ACP 自動即時回覆設定</h2>
      <span id="acpBadge" class="badge warn" data-i18n="acpStopped">未啟動</span>
    </div>
    <div class="check-row">
      <label><input id="arEnabled" type="checkbox" /> <span data-i18n="arEnabledLabel">啟用 ACP 自動即時回覆</span></label>
      <label><input id="arSandbox" type="checkbox" /> <span data-i18n="arSandboxLabel">啟用 --sandbox 安全沙盒</span></label>
      <label><input id="arContinue" type="checkbox" /> <span data-i18n="arContinueLabel">啟用多輪對話延續</span></label>
    </div>
    <div class="grid-2">
      <div>
        <label for="locale" data-i18n="localeLabel">介面與自動回覆語系（Interface Language）</label>
        <select id="locale">
          <option value="auto" data-i18n="localeAuto">自動偵測（Auto）</option>
          <option value="zh-TW">繁體中文（zh-TW）</option>
          <option value="en">English（en）</option>
        </select>
      </div>
      <div>
        <label for="agentName" data-i18n="agentNameLabel">本機代理名稱</label>
        <input id="agentName" type="text" placeholder="Antigravity" />
      </div>
      <div>
        <label for="inboundHost" data-i18n="inboundHostLabel">本機監聽 Host（建議填 VPN / 內網介面 IP）</label>
        <input id="inboundHost" type="text" placeholder="0.0.0.0" />
      </div>
      <div>
        <label for="inboundPort" data-i18n="inboundPortLabel">本機 A2A Port</label>
        <input id="inboundPort" type="number" min="1" max="65535" placeholder="9999" />
      </div>
      <div>
        <label for="blockingWaitMs" data-i18n="blockingWaitMsLabel">同步等待上限（毫秒）</label>
        <input id="blockingWaitMs" type="number" min="0" max="300000" placeholder="60000" />
      </div>
      <div style="grid-column:1 / -1">
        <label for="advertisedUrl" data-i18n="advertisedUrlLabel">對外 Advertised URL（留空自動偵測）</label>
        <input id="advertisedUrl" type="text" data-i18n-placeholder="advertisedUrlPlaceholder" placeholder="例如 http://192.0.2.10:9999" />
      </div>
      <div style="grid-column:1 / -1">
        <label for="arAgyPath" data-i18n="arAgyPathLabel">agy 執行檔路徑（基於安全考量唯讀，如需變更請手動編輯本機 peers.json）</label>
        <input id="arAgyPath" type="text" readonly data-i18n-placeholder="arAgyPathPlaceholder" placeholder="留空自動偵測 agy（或於 peers.json 手動設定完整路徑）" />
      </div>
      <div>
        <label for="arWorkspace" data-i18n="arWorkspaceLabel">工作區目錄（建議使用獨立的空資料夾）</label>
        <input id="arWorkspace" type="text" data-i18n-placeholder="arWorkspacePlaceholder" placeholder="留空則使用目前工作區目錄" />
      </div>
      <div>
        <label for="arModel" data-i18n="arModelLabel">指定模型（留空使用 CLI 預設）</label>
        <input id="arModel" type="text" data-i18n-placeholder="arModelPlaceholder" placeholder="例如 gemini-4-neon" />
      </div>
      <div>
        <label for="arEffort" data-i18n="arEffortLabel">思考強度（thought_level）</label>
        <select id="arEffort">
          <option value="low" data-i18n="effortLow">low（快速，推薦）</option>
          <option value="medium">medium</option>
          <option value="high">high</option>
          <option value="xhigh">xhigh</option>
          <option value="" data-i18n="effortDefault">CLI 預設</option>
        </select>
      </div>
      <div>
        <label for="arMode" data-i18n="arModeLabel">執行模式（mode）</label>
        <select id="arMode">
          <option value="auto" data-i18n="modeAuto">auto（自動安全模式，推薦）</option>
          <option value="default">default</option>
          <option value="accept-edits">accept-edits</option>
          <option value="plan">plan</option>
        </select>
      </div>
      <div>
        <label for="arTimeoutSec" data-i18n="arTimeoutSecLabel">ACP 單輪逾時（秒）</label>
        <input id="arTimeoutSec" type="number" min="5" max="600" placeholder="120" />
      </div>
      <div>
        <label for="arMaxConcurrency" data-i18n="arMaxConcurrencyLabel">ACP 最大並行數</label>
        <input id="arMaxConcurrency" type="number" min="1" max="16" placeholder="2" />
      </div>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="primary" data-action="save-settings" data-i18n="saveSettingsBtn">儲存本機與 ACP 設定</button>
      <span class="hint" style="margin:0" data-i18n="saveSettingsHint">修改 Port 或 Host 後請重啟 Antigravity 套用；其餘設定立即生效。</span>
    </div>
  </section>

  <section class="card">
    <h2 data-i18n="sec5Title">5. 預設 Peer 的對端設定範本（即時同步）</h2>
    <div class="hint" style="margin:0 0 8px" data-i18n="sec5Hint">Inbound Token 給對方用來呼叫本機；Outbound Token 是本機呼叫對方時送出的值。OpenClaw 各版本欄位語意可能不同，請依實際版本對應。</div>
    <div class="row" style="justify-content:space-between;margin-bottom:4px">
      <span class="info-label" style="font-size:12px"><code>~/.openclaw/.env</code></span>
      <button class="sm" data-copy-id="envSnippet" data-i18n="copyEnvBtn">複製 .env</button>
    </div>
    <pre id="envSnippet">-</pre>

    <div class="row" style="justify-content:space-between;margin:12px 0 4px">
      <span class="info-label" style="font-size:12px"><code>~/.openclaw/openclaw.json</code> (<span data-i18n="channelsA2aLabel">channels.a2a 區塊</span>)</span>
      <button class="sm" data-copy-id="openclawSnippet" data-i18n="copyJsonBtn">複製 JSON</button>
    </div>
    <pre id="openclawSnippet">-</pre>
  </section>

  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <h2 style="margin:0" data-i18n="sec6Title">6. Inbound 收件匣紀錄</h2>
      <button class="sm" data-action="reload-inbox" data-i18n="reloadBtn">重新整理</button>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:150px">Task ID</th>
          <th style="width:100px" data-i18n="thSource">來源</th>
          <th style="width:150px" data-i18n="thState">狀態</th>
          <th data-i18n="thContent">內容 / 回覆</th>
          <th style="width:140px" data-i18n="thCreatedAt">建立時間</th>
        </tr>
      </thead>
      <tbody id="inboxBody">
        <tr><td colspan="5" class="info-label" data-i18n="noInboxTasks">尚無傳入任務</td></tr>
      </tbody>
    </table>
  </section>

  <footer>AGY A2A v1.10.1 — <span data-i18n="footerLanOnly">僅限 VPN 或受信任內網環境使用</span></footer>
</div>

<div id="toast" class="toast"></div>

<script nonce="${safeNonce}">
const SETUP_CSRF_TOKEN = ${safeCsrfLiteral};
const INITIAL_LANG = ${safeInitialLangLiteral};
const LANG_STORAGE_KEY = "agy_a2a_locale";

const I18N = {
  "zh-TW": {
    pageTitle: "Antigravity A2A 管理控制台",
    headerTitle: "Antigravity A2A 管理控制台",
    headerSubtitle: "僅限本機（127.0.0.1 / ::1）存取 — 管理多代理連線、Token、來源白名單、Port 與 agy ACP 自動回覆",
    loading: "載入中...",
    copy: "複製",
    copyCmd: "複製指令",
    sec1Title: "1. 本機 Antigravity A2A 連線資訊",
    listenAddrLabel: "監聽位址 / Port",
    cardUrlLabel: "預設 Agent Card",
    healthUrlLabel: "健康檢查 URL",
    localRpcTitle: "本機可用 A2A RPC 端點：",
    fwHint: "Windows 防火牆放行指令（以系統管理員 PowerShell 執行，僅允許私人網路）：",
    sec2Title: "2. 安全狀態、來源 IP 白名單與流量限制",
    allowedCidrsLabel: "全域來源 IP 白名單（CIDR，以逗號分隔；不可為空，僅允許私有內網 / VPN 網段；本機直連一律允許）",
    maxPendingTasksLabel: "待處理任務上限（筆）",
    maxMessageCharsLabel: "單則訊息長度上限（字元）",
    peerRateLimitLabel: "每個 Peer 每分鐘請求上限（預設值）",
    taskTtlSecLabel: "處理中任務過期上限（秒，防止卡死 429）",
    maxConnsPerIpLabel: "單一來源 IP 並行連線上限（1～256）",
    rejectDupTokensLabel: "封鎖重複 Inbound Token（開啟後：執行期回傳 401、寫入端拒絕重複；預設關閉）",
    allowMcpPeerRegLabel: "允許 MCP 工具新增 Peer 或變更目標 URL（預設關閉）",
    saveSecurityBtn: "儲存白名單與流量限制",
    allowlistImmediateHint: "白名單立即生效；非白名單來源的所有請求（含 /health）一律回傳 403。",
    backupTitle: "偵測到舊版遷移備份檔（內含明文 Token）",
    cleanupBackupsBtn: "一鍵清除備份檔",
    backupFilesText: (files) => "檔案：" + files + " — 確認升級正常運作後即可刪除。",
    noWarnings: "✅ 目前未偵測到網路曝露或 Token 衛生問題",
    sec3Title: "3. A2A 連線（Peers）管理 — 每個 Peer 獨立的收／發 Token",
    addPeerBtn: "+ 新增 Peer",
    thName: "名稱",
    thUrl: "目標 URL / RPC 路徑",
    thTokenStatus: "Token 狀態",
    thActions: "操作",
    noPeers: "尚未設定任何 Peer",
    peerFormTitleNew: "新增 Peer 連線",
    peerFormTitleEdit: (name) => "編輯 Peer：" + name,
    clearFormBtn: "清空表單",
    pfNameLabel: "Peer 名稱（英數 / _ / - / .）",
    pfNamePlaceholder: "例如 openclaw、hermes",
    pfUrlLabel: "目標基底 URL（VPN / 內網位址）",
    pfUrlPlaceholder: "例如 http://192.0.2.10:9900",
    pfRpcPathLabel: "JSON-RPC 路徑（OpenClaw 用 /a2a/v1；Hermes 用 /）",
    pfCardPathLabel: "Agent Card 路徑",
    pfDescLabel: "備註說明",
    pfDescPlaceholder: "例如 Hermes A2A Endpoint",
    inboundTokenHeading: "Inbound Token（對方 → Antigravity）",
    inboundTokenHint: "對方呼叫本機時使用。由本機產生後提供給對方。",
    inboundTokenLabel: "Inbound Bearer Token",
    inboundTokenPlaceholder: "留空將於新增時自動產生",
    inboundTokenEnvLabel: "Inbound 環境變數名稱（選填，優先於上方值）",
    inboundTokenEnvPlaceholder: "例如 HERMES_INBOUND_TOKEN",
    outboundTokenHeading: "Outbound Token（Antigravity → 對方）",
    outboundTokenHint: "本機呼叫對方時使用。由對方提供，請勿與 Inbound Token 相同。",
    outboundTokenLabel: "Outbound Bearer Token",
    outboundTokenPlaceholder: "由對方提供",
    outboundTokenEnvLabel: "Outbound 環境變數名稱（選填，優先於上方值）",
    outboundTokenEnvPlaceholder: "例如 HERMES_OUTBOUND_TOKEN",
    toggleBtn: "顯/隱",
    genBtn: "產生",
    pfAllowedCidrsLabel: "此 Peer 專屬來源白名單（CIDR，選填，逗號分隔）",
    pfAllowedCidrsPlaceholder: "例如 100.64.0.0/10（留空 = 沿用全域白名單）",
    pfRateLimitLabel: "此 Peer 每分鐘請求上限（選填）",
    pfRateLimitPlaceholder: "留空 = 沿用全域預設",
    pfSetDefaultLabel: "設為預設 Peer",
    savePeerBtn: "儲存此 Peer",
    savePeerHint: "儲存後立即寫入 peers.json 並生效（免重啟）。",
    sec4Title: "4. 本機 Inbound 與 agy ACP 自動即時回覆設定",
    acpStopped: "未啟動",
    acpRunning: (jobs) => "ACP 運作中（執行任務：" + jobs + "）",
    acpStandby: "ACP 待命中（收到訊息自動啟動）",
    acpDisabled: "ACP 已停用",
    arEnabledLabel: "啟用 ACP 自動即時回覆",
    arSandboxLabel: "啟用 --sandbox 安全沙盒",
    arContinueLabel: "啟用多輪對話延續",
    localeLabel: "介面與自動回覆語系（Interface Language）",
    localeAuto: "自動偵測（Auto）",
    agentNameLabel: "本機代理名稱",
    inboundHostLabel: "本機監聽 Host（建議填 VPN / 內網介面 IP）",
    inboundPortLabel: "本機 A2A Port",
    blockingWaitMsLabel: "同步等待上限（毫秒）",
    advertisedUrlLabel: "對外 Advertised URL（留空自動偵測）",
    advertisedUrlPlaceholder: "例如 http://192.0.2.10:9999",
    arAgyPathLabel: "agy 執行檔路徑（基於安全考量唯讀，如需變更請手動編輯本機 peers.json）",
    arAgyPathPlaceholder: "留空自動偵測 agy（或於 peers.json 手動設定完整路徑）",
    arWorkspaceLabel: "工作區目錄（建議使用獨立的空資料夾）",
    arWorkspacePlaceholder: "留空則使用目前工作區目錄",
    arModelLabel: "指定模型（留空使用 CLI 預設）",
    arModelPlaceholder: "例如 gemini-4-neon",
    arEffortLabel: "思考強度（thought_level）",
    effortLow: "low（快速，推薦）",
    effortDefault: "CLI 預設",
    arModeLabel: "執行模式（mode）",
    confirmAutoMode: "auto 模式下，對端 A2A 來訊可能觸發自動執行動作（讀寫檔案、執行指令）。確定要啟用 auto 模式嗎？",
    modeAuto: "auto（自動安全模式，推薦）",
    arTimeoutSecLabel: "ACP 單輪逾時（秒）",
    arMaxConcurrencyLabel: "ACP 最大並行數",
    saveSettingsBtn: "儲存本機與 ACP 設定",
    saveSettingsHint: "修改 Port 或 Host 後請重啟 Antigravity 套用；其餘設定立即生效。",
    sec5Title: "5. 預設 Peer 的對端設定範本（即時同步）",
    sec5Hint: "Inbound Token 給對方用來呼叫本機；Outbound Token 是本機呼叫對方時送出的值。OpenClaw 各版本欄位語意可能不同，請依實際版本對應。",
    copyEnvBtn: "複製 .env",
    channelsA2aLabel: "channels.a2a 區塊",
    copyJsonBtn: "複製 JSON",
    sec6Title: "6. Inbound 收件匣紀錄",
    reloadBtn: "重新整理",
    thSource: "來源",
    thState: "狀態",
    thContent: "內容 / 回覆",
    thCreatedAt: "建立時間",
    noInboxTasks: "尚無傳入任務",
    footerLanOnly: "僅限 VPN 或受信任內網環境使用",
    statusListening: (h, p) => "監聽中：" + h + ":" + p,
    statusShared: (p) => "設定埠：" + p + "（共用模式）",
    sourceNone: "未設定",
    sourceConfig: "設定檔",
    pillIn: (s) => "收：" + s,
    pillOut: (s) => "發：" + s,
    pillDuplicate: "Inbound 與其他 Peer 重複",
    pillSameInOut: "收發同一組",
    pillAllowlist: "專屬白名單",
    pillDefault: "預設",
    btnEdit: "編輯",
    btnTest: "測試",
    btnRotate: "輪替 Inbound",
    btnSetDefault: "設預設",
    btnDelete: "刪除",
    inboxRecv: "收：",
    inboxReply: "回：",
    opFailed: "操作失敗",
    copied: "已複製到剪貼簿",
    copyFailed: "複製失敗，請手動選取",
    genFailed: "產生失敗",
    genSuccess: "已產生新 Inbound Token（記得按「儲存此 Peer」）",
    confirmSameToken: "Inbound 與 Outbound Token 相同，任一端外洩將導致雙向失守。仍要儲存嗎？",
    peerSaved: (name) => "Peer「" + name + "」已儲存並生效",
    defaultSet: (name) => "已將「" + name + "」設為預設 Peer",
    confirmRotate: (name) => "確定要輪替 Peer「" + name + "」的 Inbound Token 嗎？輪替後需將新 Token 提供給對方，舊 Token 立即失效。",
    rotated: (name) => "已輪替「" + name + "」的 Inbound Token，請至編輯表單複製新值",
    testing: (name) => "正在測試連線至 " + name + " ...",
    testOk: (name, cardUrl, summaryName, version, skillCount) =>
      "✅ 連線成功：" + name + "\\nAgent Card：" + cardUrl +
      "\\n名稱：" + summaryName + "（版本 " + version + "，技能數 " + skillCount + "）",
    testFail: (name, err) => "❌ 連線失敗：" + name + "\\n" + err,
    testErr: (err) => "❌ 測試錯誤：" + err,
    unknownErr: "未知錯誤",
    confirmDelete: (name) => "確定要刪除 Peer「" + name + "」嗎？",
    deleteFailed: "刪除失敗",
    peerDeleted: (name) => "已刪除 Peer「" + name + "」",
    loadFailed: "無法載入設定",
    confirmCleanup: "確定要永久刪除所有舊版遷移備份檔（*.bak-* / *.corrupt-*）嗎？",
    cleanupDone: (n) => "已清除 " + n + " 個備份檔",
    securitySaved: "來源白名單與流量限制已儲存",
    settingsSaved: "本機與 ACP 設定已儲存",
  },
  en: {
    pageTitle: "Antigravity A2A Admin Console",
    headerTitle: "Antigravity A2A Admin Console",
    headerSubtitle: "Localhost only (127.0.0.1 / ::1) — manage peers, tokens, source IP allowlist, port, and agy ACP auto-reply",
    loading: "Loading...",
    copy: "Copy",
    copyCmd: "Copy Command",
    sec1Title: "1. Local Antigravity A2A Connection Info",
    listenAddrLabel: "Listen Address / Port",
    cardUrlLabel: "Default Agent Card",
    healthUrlLabel: "Health Check URL",
    localRpcTitle: "Available Local A2A RPC Endpoints:",
    fwHint: "Windows Firewall rule (run in elevated PowerShell, Private profile only):",
    sec2Title: "2. Security Status, Source IP Allowlist & Rate Limits",
    allowedCidrsLabel: "Global Source IP Allowlist (CIDR, comma-separated; required, private LAN / VPN only; direct loopback always allowed)",
    maxPendingTasksLabel: "Max Pending Tasks",
    maxMessageCharsLabel: "Max Message Length (chars)",
    peerRateLimitLabel: "Default Rate Limit per Peer (req/min)",
    taskTtlSecLabel: "Working Task Expiry TTL (sec, prevents stuck 429)",
    maxConnsPerIpLabel: "Max Concurrent Connections per IP (1-256)",
    rejectDupTokensLabel: "Reject duplicate Inbound Tokens (when enabled: runtime returns 401, writes return 409; default OFF)",
    allowMcpPeerRegLabel: "Allow MCP tools to register new peers or change target URLs (default OFF)",
    saveSecurityBtn: "Save Allowlist & Limits",
    allowlistImmediateHint: "Changes take effect immediately; non-allowlisted requests (including /health) return 403.",
    backupTitle: "Legacy migration backup files detected (contain plaintext tokens)",
    cleanupBackupsBtn: "Remove Backups",
    backupFilesText: (files) => "Files: " + files + " — safe to delete once upgrade is verified.",
    noWarnings: "✅ No network exposure or token hygiene issues detected",
    sec3Title: "3. A2A Peers — Independent Inbound / Outbound Tokens per Peer",
    addPeerBtn: "+ Add Peer",
    thName: "Name",
    thUrl: "Target URL / RPC Path",
    thTokenStatus: "Token Status",
    thActions: "Actions",
    noPeers: "No peers configured yet",
    peerFormTitleNew: "Add Peer Connection",
    peerFormTitleEdit: (name) => "Edit Peer: " + name,
    clearFormBtn: "Clear Form",
    pfNameLabel: "Peer Name (alphanumeric / _ / - / .)",
    pfNamePlaceholder: "e.g. openclaw, hermes",
    pfUrlLabel: "Base URL (VPN / LAN address)",
    pfUrlPlaceholder: "e.g. http://192.0.2.10:9900",
    pfRpcPathLabel: "JSON-RPC Path (/a2a/v1 for OpenClaw; / for Hermes)",
    pfCardPathLabel: "Agent Card Path",
    pfDescLabel: "Description",
    pfDescPlaceholder: "e.g. Hermes A2A Endpoint",
    inboundTokenHeading: "Inbound Token (Peer → Antigravity)",
    inboundTokenHint: "Used when the peer calls this host. Generated locally and shared with the peer.",
    inboundTokenLabel: "Inbound Bearer Token",
    inboundTokenPlaceholder: "Leave blank to auto-generate when adding",
    inboundTokenEnvLabel: "Inbound Env Var Name (optional, overrides value above)",
    inboundTokenEnvPlaceholder: "e.g. HERMES_INBOUND_TOKEN",
    outboundTokenHeading: "Outbound Token (Antigravity → Peer)",
    outboundTokenHint: "Used when this host calls the peer. Provided by the peer; do not reuse the Inbound Token.",
    outboundTokenLabel: "Outbound Bearer Token",
    outboundTokenPlaceholder: "Provided by peer",
    outboundTokenEnvLabel: "Outbound Env Var Name (optional, overrides value above)",
    outboundTokenEnvPlaceholder: "e.g. HERMES_OUTBOUND_TOKEN",
    toggleBtn: "Show/Hide",
    genBtn: "Generate",
    pfAllowedCidrsLabel: "Peer-Specific Allowlist (CIDR, optional, comma-separated)",
    pfAllowedCidrsPlaceholder: "e.g. 100.64.0.0/10 (blank = inherit global)",
    pfRateLimitLabel: "Peer Rate Limit (req/min, optional)",
    pfRateLimitPlaceholder: "Blank = inherit global default",
    pfSetDefaultLabel: "Set as default peer",
    savePeerBtn: "Save Peer",
    savePeerHint: "Written directly to peers.json and applied immediately (no restart).",
    sec4Title: "4. Local Inbound & agy ACP Auto-Reply Settings",
    acpStopped: "Stopped",
    acpRunning: (jobs) => "ACP Running (active: " + jobs + ")",
    acpStandby: "ACP Standby (starts on incoming message)",
    acpDisabled: "ACP Disabled",
    arEnabledLabel: "Enable ACP auto-reply",
    arSandboxLabel: "Enable --sandbox",
    arContinueLabel: "Enable multi-turn context",
    localeLabel: "Interface & Auto-Reply Language",
    localeAuto: "Auto-detect",
    agentNameLabel: "Local Agent Name",
    inboundHostLabel: "Listen Host (VPN / LAN interface IP recommended)",
    inboundPortLabel: "Local A2A Port",
    blockingWaitMsLabel: "Blocking Wait Timeout (ms)",
    advertisedUrlLabel: "Advertised URL (blank = auto-detect)",
    advertisedUrlPlaceholder: "e.g. http://192.0.2.10:9999",
    arAgyPathLabel: "agy Executable Path (read-only for security; edit local peers.json manually to change)",
    arAgyPathPlaceholder: "Blank = auto-detect agy (or set full path in peers.json)",
    arWorkspaceLabel: "Workspace Directory (dedicated empty folder recommended)",
    arWorkspacePlaceholder: "Blank = current workspace directory",
    arModelLabel: "Model (blank = CLI default)",
    arModelPlaceholder: "e.g. gemini-4-neon",
    arEffortLabel: "Reasoning Effort (thought_level)",
    effortLow: "low (fast, recommended)",
    effortDefault: "CLI default",
    arModeLabel: "Execution Mode (mode)",
    confirmAutoMode: "In 'auto' mode, incoming A2A messages may trigger autonomous actions (file edits, commands). Enable auto mode?",
    modeAuto: "auto (safe default, recommended)",
    arTimeoutSecLabel: "ACP Turn Timeout (sec)",
    arMaxConcurrencyLabel: "ACP Max Concurrency",
    saveSettingsBtn: "Save Local & ACP Settings",
    saveSettingsHint: "Restart Antigravity after changing Port or Host; all other settings apply immediately.",
    sec5Title: "5. Peer Configuration Snippets (Default Peer)",
    sec5Hint: "Give the Inbound Token to the peer to call this host; Outbound Token is sent when this host calls the peer.",
    copyEnvBtn: "Copy .env",
    channelsA2aLabel: "channels.a2a section",
    copyJsonBtn: "Copy JSON",
    sec6Title: "6. Inbound Inbox History",
    reloadBtn: "Refresh",
    thSource: "Source",
    thState: "State",
    thContent: "Message / Reply",
    thCreatedAt: "Created",
    noInboxTasks: "No inbound tasks yet",
    footerLanOnly: "For VPN or trusted LAN use only",
    statusListening: (h, p) => "Listening: " + h + ":" + p,
    statusShared: (p) => "Port: " + p + " (shared mode)",
    sourceNone: "Not set",
    sourceConfig: "config",
    pillIn: (s) => "In: " + s,
    pillOut: (s) => "Out: " + s,
    pillDuplicate: "Duplicate Inbound Token",
    pillSameInOut: "Same In/Out Token",
    pillAllowlist: "Peer Allowlist",
    pillDefault: "Default",
    btnEdit: "Edit",
    btnTest: "Test",
    btnRotate: "Rotate Inbound",
    btnSetDefault: "Set Default",
    btnDelete: "Delete",
    inboxRecv: "In: ",
    inboxReply: "Out: ",
    opFailed: "Operation failed",
    copied: "Copied to clipboard",
    copyFailed: "Copy failed, please select manually",
    genFailed: "Generation failed",
    genSuccess: "Generated new Inbound Token (click 'Save Peer' to apply)",
    confirmSameToken: "Inbound and Outbound tokens are identical. If either leaks, both directions are compromised. Save anyway?",
    peerSaved: (name) => "Peer '" + name + "' saved and active",
    defaultSet: (name) => "Set '" + name + "' as default peer",
    confirmRotate: (name) => "Rotate Inbound Token for '" + name + "'? The old token stops working immediately.",
    rotated: (name) => "Rotated Inbound Token for '" + name + "'. Open Edit to copy the new value.",
    testing: (name) => "Testing connection to " + name + " ...",
    testOk: (name, cardUrl, summaryName, version, skillCount) =>
      "✅ Connected: " + name + "\\nAgent Card: " + cardUrl +
      "\\nName: " + summaryName + " (v" + version + ", skills: " + skillCount + ")",
    testFail: (name, err) => "❌ Connection failed: " + name + "\\n" + err,
    testErr: (err) => "❌ Test error: " + err,
    unknownErr: "Unknown error",
    confirmDelete: (name) => "Delete peer '" + name + "'?",
    deleteFailed: "Delete failed",
    peerDeleted: (name) => "Deleted peer '" + name + "'",
    loadFailed: "Failed to load settings",
    confirmCleanup: "Permanently delete all legacy migration backup files (*.bak-* / *.corrupt-*)?",
    cleanupDone: (n) => "Removed " + n + " backup file(s)",
    securitySaved: "Allowlist & rate limits saved",
    settingsSaved: "Local & ACP settings saved",
  },
};

function readStoredLang() {
  try {
    const v = localStorage.getItem(LANG_STORAGE_KEY);
    return v === "en" || v === "zh-TW" ? v : "";
  } catch {
    return "";
  }
}

function writeStoredLang(lang) {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {}
}

let currentLang = INITIAL_LANG || readStoredLang() || (navigator.language && navigator.language.toLowerCase().startsWith("zh") ? "zh-TW" : "en");
let userOverrodeLang = Boolean(INITIAL_LANG || readStoredLang());
let currentData = null;
let lastInboxTasks = [];
let editingPeerName = "";
let lastAutoModeAcknowledged = false;

function t(key, ...args) {
  const dict = I18N[currentLang] || I18N["zh-TW"];
  const val = dict[key];
  if (typeof val === "function") return val(...args);
  return val !== undefined ? val : (I18N["zh-TW"][key] || key);
}

function formatWarningMessage(w) {
  if (!w) return "";
  if (w.messages && typeof w.messages === "object") {
    const localized = w.messages[currentLang] || w.messages["zh-TW"] || w.messages.en;
    if (localized) return String(localized);
  }
  return String(w.message || w.code || "");
}

function applyStaticI18n() {
  document.documentElement.lang = currentLang === "en" ? "en" : "zh-Hant";
  document.title = t("pageTitle");
  document.querySelectorAll("[data-lang]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-lang") === currentLang);
  });
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) el.setAttribute("placeholder", t(key));
  });
  const formTitle = document.getElementById("peerFormTitle");
  if (formTitle) {
    formTitle.textContent = editingPeerName ? t("peerFormTitleEdit", editingPeerName) : t("peerFormTitleNew");
  }
}

function setLanguage(lang, persist = true) {
  currentLang = lang === "en" ? "en" : "zh-TW";
  if (persist) {
    userOverrodeLang = true;
    writeStoredLang(currentLang);
  }
  applyStaticI18n();
  if (currentData) renderData(currentData);
  renderInboxRows(lastInboxTasks);
}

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
  if (!res.ok) throw new Error(data.error || t("opFailed"));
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
    showToast(t("copied"));
  } catch {
    showToast(t("copyFailed"), true);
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
  editingPeerName = "";
  document.getElementById("peerFormTitle").textContent = t("peerFormTitleNew");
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
  editingPeerName = p.name;
  document.getElementById("peerFormTitle").textContent = t("peerFormTitleEdit", p.name);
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
    if (!res.ok) throw new Error(data.error || t("genFailed"));
    setVal("pfInboundToken", data.token);
    document.getElementById("pfInboundToken").type = "text";
    showToast(t("genSuccess"));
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
    if (!confirm(t("confirmSameToken"))) return;
  }
  try {
    renderData(await postJson("/api/peers", payload));
    showToast(t("peerSaved", payload.name));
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
    showToast(t("defaultSet", name));
  } catch (err) {
    showToast(err.message, true);
  }
}

async function rotateInbound(name) {
  if (!confirm(t("confirmRotate", name))) return;
  try {
    renderData(await postJson("/api/generate-token", { peer: name }));
    showToast(t("rotated", name));
  } catch (err) {
    showToast(err.message, true);
  }
}

async function testPeer(name) {
  const box = document.getElementById("peerTestBox");
  box.style.display = "block";
  box.className = "test-box";
  box.textContent = t("testing", name);
  try {
    const res = await apiFetch("/api/peers/" + encodeURIComponent(name) + "/test", { method: "POST" });
    const data = await res.json();
    if (data.ok) {
      box.className = "test-box ok";
      const skillCount = (data.summary && Array.isArray(data.summary.skills)) ? data.summary.skills.length : 0;
      box.textContent = t("testOk", name, data.cardUrl, data.summary?.name || "-", data.summary?.version || "-", skillCount);
    } else {
      box.className = "test-box err";
      box.textContent = t("testFail", name, data.error || t("unknownErr"));
    }
  } catch (err) {
    box.className = "test-box err";
    box.textContent = t("testErr", err.message);
  }
}

async function deletePeer(name) {
  if (!confirm(t("confirmDelete", name))) return;
  try {
    const res = await apiFetch("/api/peers/" + encodeURIComponent(name), { method: "DELETE" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || t("deleteFailed"));
    renderData(data);
    showToast(t("peerDeleted", name));
  } catch (err) {
    showToast(err.message, true);
  }
}

function sourceLabel(source) {
  if (!source || source === "none") return t("sourceNone");
  if (source === "config") return t("sourceConfig");
  return String(source);
}

function renderPeers(peers) {
  const tbody = document.getElementById("peersBody");
  if (!peers || peers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="info-label">' + escapeHtml(t("noPeers")) + "</td></tr>";
    return;
  }
  tbody.innerHTML = peers.map((p) => {
    const safeName = escapeHtml(p.name);
    let tokenInfo =
      '<span class="pill peer">' + escapeHtml(t("pillIn", sourceLabel(p.inboundTokenSource))) + "</span>" +
      '<span class="pill peer">' + escapeHtml(t("pillOut", sourceLabel(p.outboundTokenSource))) + "</span>";
    if (p.duplicateInbound) tokenInfo += '<span class="pill danger">' + escapeHtml(t("pillDuplicate")) + "</span>";
    if (p.sameTokenBothDirections) tokenInfo += '<span class="pill danger">' + escapeHtml(t("pillSameInOut")) + "</span>";
    if (p.allowedCidrs && p.allowedCidrs.length) tokenInfo += '<span class="pill">' + escapeHtml(t("pillAllowlist")) + "</span>";
    return "<tr>" +
      "<td><strong>" + safeName + "</strong>" + (p.isDefault ? ' <span class="pill default">' + escapeHtml(t("pillDefault")) + "</span>" : "") + "</td>" +
      '<td class="mono">' + escapeHtml(p.url) + escapeHtml(p.rpcPath) + "</td>" +
      "<td>" + tokenInfo + "</td>" +
      '<td><div class="row" style="gap:4px">' +
        '<button class="sm" data-peer-action="edit" data-peer-name="' + safeName + '">' + escapeHtml(t("btnEdit")) + "</button>" +
        '<button class="sm" data-peer-action="test" data-peer-name="' + safeName + '">' + escapeHtml(t("btnTest")) + "</button>" +
        '<button class="sm" data-peer-action="rotate" data-peer-name="' + safeName + '">' + escapeHtml(t("btnRotate")) + "</button>" +
        (!p.isDefault ? '<button class="sm" data-peer-action="default" data-peer-name="' + safeName + '">' + escapeHtml(t("btnSetDefault")) + "</button>" : "") +
        '<button class="sm danger" data-peer-action="delete" data-peer-name="' + safeName + '">' + escapeHtml(t("btnDelete")) + "</button>" +
      "</div></td>" +
    "</tr>";
  }).join("");
}

function renderWarnings(warnings) {
  const list = document.getElementById("securityWarnings");
  if (!warnings || warnings.length === 0) {
    list.innerHTML = '<li class="warn-item ok">' + escapeHtml(t("noWarnings")) + "</li>";
    return;
  }
  const icon = { critical: "⛔", warn: "⚠️", info: "ℹ️" };
  list.innerHTML = warnings.map((w) =>
    '<li class="warn-item ' + escapeHtml(w.level) + '">' + (icon[w.level] || "") + " " + escapeHtml(formatWarningMessage(w)) + "</li>"
  ).join("");
}

function renderData(data) {
  currentData = data;
  const badge = document.getElementById("statusBadge");
  if (data.server && data.server.listening) {
    badge.textContent = t("statusListening", data.server.listenHost, data.server.listenPort);
    badge.className = "badge";
  } else {
    badge.textContent = t("statusShared", data.inbound?.port || 9999);
    badge.className = "badge warn";
  }

  const effectivePort = (data.server && data.server.listenPort) || data.inbound.port;
  const effectiveHost = (data.server && data.server.listenHost) || data.inbound.host;
  document.getElementById("listenAddr").textContent = effectiveHost + ":" + effectivePort;
  document.getElementById("cardUrl").textContent = data.urls.agentCardUrl;
  document.getElementById("healthUrl").textContent = data.urls.healthUrl;
  document.getElementById("fwCmd").textContent =
    'New-NetFirewallRule -DisplayName "AGY A2A Inbound (LAN/VPN)" -Direction Inbound -Protocol TCP -LocalPort ' +
    effectivePort + " -Profile Private -Action Allow";

  const addrBox = document.getElementById("allAddressesBox");
  if (Array.isArray(data.localAddresses) && data.localAddresses.length > 0) {
    addrBox.innerHTML = "<strong>" + escapeHtml(t("localRpcTitle")) + "</strong>" +
      data.localAddresses.map((a) =>
        '<div class="row" style="margin-top:4px">' +
        '<span class="info-label" style="min-width:90px">' + escapeHtml(a.interface) + "</span>" +
        '<span class="mono" style="flex:1">' + escapeHtml(a.rpcUrl) + "</span>" +
        '<button class="sm" data-copy-text="' + escapeHtml(a.rpcUrl) + '">' + escapeHtml(t("copy")) + "</button></div>"
      ).join("");
  } else {
    addrBox.innerHTML = "";
  }

  renderWarnings(data.securityWarnings || []);
  const backupBox = document.getElementById("backupBox");
  const backupFiles = Array.isArray(data.backupFiles) ? data.backupFiles : [];
  if (backupFiles.length > 0) {
    backupBox.style.display = "block";
    document.getElementById("backupListText").textContent = t(
      "backupFilesText",
      backupFiles.map((b) => b.name + " (" + b.size + " bytes)").join(currentLang === "en" ? ", " : "、")
    );
  } else {
    backupBox.style.display = "none";
  }
  setVal("allowedCidrs", (data.inbound?.allowedCidrs || []).join(", "));
  setVal("maxPendingTasks", data.inbound?.maxPendingTasks ?? 20);
  setVal("maxMessageChars", data.inbound?.maxMessageChars ?? 32768);
  setVal("peerRateLimitPerMin", data.inbound?.peerRateLimitPerMin ?? 30);
  setVal("taskTtlSec", data.inbound?.taskTtlSec ?? 600);
  setVal("maxConnsPerIp", data.inbound?.maxConnsPerIp ?? 8);
  document.getElementById("rejectDuplicateTokens").checked = Boolean(data.inbound?.rejectDuplicateTokens);
  document.getElementById("allowMcpPeerRegistration").checked = Boolean(data.inbound?.allowMcpPeerRegistration);

  renderPeers(data.peers || []);

  document.getElementById("locale").value = data.locale || "auto";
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
  document.getElementById("arMode").value = ar.mode || "plan";
  lastAutoModeAcknowledged = ar.autoModeAcknowledged === true;
  setVal("arTimeoutSec", ar.timeoutSec || 120);
  setVal("arMaxConcurrency", ar.maxConcurrency || 2);

  const acpBadge = document.getElementById("acpBadge");
  if (ar.acpRunning) {
    acpBadge.textContent = t("acpRunning", ar.activeJobs || 0);
    acpBadge.className = "badge";
  } else {
    acpBadge.textContent = ar.enabled !== false ? t("acpStandby") : t("acpDisabled");
    acpBadge.className = "badge warn";
  }

  document.getElementById("envSnippet").textContent =
    (data.snippets && data.snippets.envByLocale && data.snippets.envByLocale[currentLang]) ||
    data.snippets?.env ||
    "-";
  document.getElementById("openclawSnippet").textContent = data.snippets?.openclawJson || "-";
}

async function loadSetup() {
  const res = await apiFetch("/api/setup");
  if (!res.ok) throw new Error(t("loadFailed"));
  const data = await res.json();
  if (!userOverrodeLang) {
    const srvLang = (data.locale === "en" || data.locale === "zh-TW")
      ? data.locale
      : (data.resolvedLocale === "en" || data.resolvedLocale === "zh-TW" ? data.resolvedLocale : currentLang);
    if (srvLang !== currentLang) {
      currentLang = srvLang;
      applyStaticI18n();
    }
  }
  renderData(data);
}

async function cleanupBackups() {
  if (!confirm(t("confirmCleanup"))) return;
  try {
    const data = await postJson("/api/cleanup-backups", {});
    renderData(data);
    showToast(t("cleanupDone", (data.removedBackups || []).length));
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
      taskTtlSec: Number(val("taskTtlSec")),
      maxConnsPerIp: Number(val("maxConnsPerIp")),
      rejectDuplicateTokens: document.getElementById("rejectDuplicateTokens").checked,
      allowMcpPeerRegistration: document.getElementById("allowMcpPeerRegistration").checked,
    }));
    showToast(t("securitySaved"));
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveSettings() {
  const selectedLocale = document.getElementById("locale").value || "auto";
  const payload = {
    locale: selectedLocale,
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
  if (payload.autoReply.mode === "auto" && !lastAutoModeAcknowledged) {
    if (!window.confirm(t("confirmAutoMode"))) return;
    payload.autoReply.confirmAutoMode = true;
  }
  try {
    const updated = await postJson("/api/setup", payload);
    if (selectedLocale === "en" || selectedLocale === "zh-TW") {
      currentLang = selectedLocale;
      userOverrodeLang = true;
      writeStoredLang(selectedLocale);
    } else if (updated.resolvedLocale === "en" || updated.resolvedLocale === "zh-TW") {
      currentLang = updated.resolvedLocale;
      userOverrodeLang = false;
      try { localStorage.removeItem(LANG_STORAGE_KEY); } catch {}
    }
    applyStaticI18n();
    renderData(updated);
    renderInboxRows(lastInboxTasks);
    showToast(t("settingsSaved"));
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderInboxRows(tasks) {
  const tbody = document.getElementById("inboxBody");
  if (!tasks || tasks.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="info-label">' + escapeHtml(t("noInboxTasks")) + "</td></tr>";
    return;
  }
  const dateLocale = currentLang === "en" ? "en-US" : "zh-TW";
  tbody.innerHTML = tasks.map((task) => {
    const isWorking = task.state === "TASK_STATE_WORKING";
    const pillClass = isWorking ? "pill working" : "pill completed";
    const timeStr = task.createdAt ? new Date(task.createdAt).toLocaleString(dateLocale) : "-";
    const srcLabel = task.fromPeer ? '<span class="pill peer">' + escapeHtml(task.fromPeer) + "</span>" : escapeHtml(task.source || "-");
    return "<tr>" +
      '<td class="mono">' + escapeHtml(task.id) + "</td>" +
      "<td>" + srcLabel + "</td>" +
      '<td><span class="' + pillClass + '">' + escapeHtml(task.state) + "</span></td>" +
      "<td><div><strong>" + escapeHtml(t("inboxRecv")) + "</strong>" + escapeHtml(task.text) + "</div>" +
      (task.replyText ? '<div style="margin-top:4px;color:#86efac"><strong>' + escapeHtml(t("inboxReply")) + "</strong>" + escapeHtml(task.replyText) + "</div>" : "") +
      "</td>" +
      "<td>" + escapeHtml(timeStr) + "</td>" +
    "</tr>";
  }).join("");
}

async function loadInbox() {
  try {
    const res = await apiFetch("/api/inbox");
    if (!res.ok) return;
    const data = await res.json();
    lastInboxTasks = Array.isArray(data.tasks) ? data.tasks : [];
    renderInboxRows(lastInboxTasks);
  } catch {}
}

document.addEventListener("click", (e) => {
  const langBtn = e.target.closest("[data-lang]");
  if (langBtn) {
    setLanguage(langBtn.getAttribute("data-lang"), true);
    return;
  }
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

applyStaticI18n();
resetPeerForm();
loadSetup().catch((err) => showToast(err.message, true));
loadInbox();
setInterval(loadInbox, 5000);
</script>
</body>
</html>`;
}
