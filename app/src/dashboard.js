/**
 * Antigravity A2A 輔助側邊欄即時看板（MCP App 前端）
 *
 * 使用官方 @modelcontextprotocol/ext-apps SDK 與 Antigravity 宿主通訊：
 * - 先註冊 ontoolinput / ontoolresult / onhostcontextchanged，再呼叫 connect()
 * - 透過 app.callServerTool() 呼叫後端 App 專用工具（a2a_app_*）
 * - 支援深淺色主題即時跟隨 Antigravity
 */

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Antigravity A2A 看板", version: "1.6.0" }, {});

const state = {
  snapshot: null,
  activeTab: "status",
  filterPeer: "all",
  filterDir: "all",
  autoRefresh: true,
  refreshTimer: null,
  pingResults: {}, // peerName -> { ok, latencyMs, name, version, error, checkedAt }
  pingBusy: {}, // peerName -> boolean
  canOpenLinks: false,
  lastSendNotice: null, // { ok, text }
  sending: false,
  errorText: "",
};

function escapeHtml(val) {
  return String(val ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function formatTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("zh-TW", { hour12: false });
}

function statusPill(st) {
  if (st === "TASK_STATE_COMPLETED") return '<span class="pill ok">已完成</span>';
  if (st === "TASK_STATE_WORKING") return '<span class="pill warn">處理中</span>';
  if (st === "TASK_STATE_FAILED") return '<span class="pill err">失敗</span>';
  if (st === "TASK_STATE_CANCELED") return '<span class="pill">已取消</span>';
  return `<span class="pill">${escapeHtml(st || "-")}</span>`;
}

function tokenModePill(mode) {
  if (mode === "duplicate") return '<span class="pill err">Inbound 重複</span>';
  if (mode === "same_in_out") return '<span class="pill warn">收發同組</span>';
  if (mode === "missing_inbound") return '<span class="pill warn">未設 Inbound</span>';
  if (mode === "shared") return '<span class="pill warn">共用 Token</span>';
  return '<span class="pill ok">收發獨立</span>';
}

function renderStatusTab(snap) {
  const srv = snap.server || {};
  const ar = snap.autoReply || {};
  const stats = snap.stats || {};
  const addrs = Array.isArray(snap.localAddresses) ? snap.localAddresses : [];
  const peers = Array.isArray(snap.peers) ? snap.peers : [];
  const warnings = Array.isArray(snap.securityWarnings) ? snap.securityWarnings : [];

  const warnHtml = warnings.length
    ? `<div class="card" style="display:flex;flex-direction:column;gap:5px;border-color:var(--warn)">
         <strong style="font-size:12px;color:var(--warn)">安全警示（${warnings.length}）</strong>
         ${warnings.map((w) => {
           const cls = w.level === "critical" ? "err" : (w.level === "warn" ? "warn" : "");
           const icon = w.level === "critical" ? "⛔" : (w.level === "warn" ? "⚠️" : "ℹ️");
           return `<div style="display:flex;align-items:flex-start;gap:6px;font-size:11.5px">
                     <span class="pill ${cls}" style="flex-shrink:0">${icon}</span>
                     <span>${escapeHtml(w.message || "")}</span>
                   </div>`;
         }).join("")}
       </div>`
    : "";

  const localKv = addrs.length
    ? addrs.map((a) => `<div class="kv-k">${escapeHtml(a.interface)}</div><div class="kv-v">${escapeHtml(a.rpcUrl)}</div>`).join("")
    : `<div class="kv-k">RPC URL</div><div class="kv-v">${escapeHtml(srv.rpcUrl || "-")}</div>`;

  const peerCards = peers.length
    ? peers.map((p) => {
        const pr = state.pingResults[p.name];
        const busy = Boolean(state.pingBusy[p.name]);
        let badge = '<span class="pill">未檢測</span>';
        let detail = "";
        if (busy) {
          badge = '<span class="pill warn">檢測中...</span>';
        } else if (pr) {
          badge = pr.ok
            ? `<span class="pill ok">連線正常 · ${pr.latencyMs}ms</span>`
            : '<span class="pill err">無法連線</span>';
          detail = pr.ok
            ? `<div class="peer-url">${escapeHtml(pr.summaryName || p.name)} (v${escapeHtml(pr.version || "-")})</div>`
            : `<div class="peer-url" style="color:var(--err)">${escapeHtml(pr.error || "連線失敗")}</div>`;
        }
        return `
          <div class="peer-card">
            <div class="card-head" style="margin-bottom:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong style="font-size:13px">${escapeHtml(p.name)}</strong>
                ${p.isDefault ? '<span class="pill accent">預設</span>' : ""}
                ${tokenModePill(p.tokenMode)}
              </div>
              ${badge}
            </div>
            <div class="peer-url">${escapeHtml(p.url)}${escapeHtml(p.rpcPath || "/a2a/v1")}</div>
            ${detail}
            <div style="display:flex;gap:6px;margin-top:2px">
              <button class="sm" data-ping="${escapeHtml(p.name)}" ${busy ? "disabled" : ""}>檢測連線</button>
              <button class="sm" data-jump-send="${escapeHtml(p.name)}">快速發訊</button>
              <button class="sm" data-jump-log="${escapeHtml(p.name)}">查看紀錄</button>
            </div>
          </div>`;
      }).join("")
    : '<div class="empty">尚未設定任何 A2A Peer，請至本機設定頁新增。</div>';

  return `
    ${warnHtml}
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">本機 Antigravity 節點</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <span class="pill ${srv.listening ? "ok" : "err"}">${srv.listening ? `Port ${srv.listenPort} 監聽中` : "未監聽"}</span>
          <span class="pill ${ar.acpRunning ? "ok" : (ar.enabled ? "warn" : "")}">
            ${ar.acpRunning ? `ACP 運作中 (${ar.activeJobs || 0})` : (ar.enabled ? "ACP 待命中" : "ACP 已停用")}
          </span>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><div class="stat-label">已設定 Peers</div><div class="stat-value">${stats.peerCount ?? peers.length}</div></div>
        <div class="stat"><div class="stat-label">收件總數</div><div class="stat-value">${stats.inboundTotal ?? 0}</div></div>
        <div class="stat"><div class="stat-label">待處理</div><div class="stat-value">${stats.pendingInbound ?? 0}</div></div>
        <div class="stat"><div class="stat-label">已發送</div><div class="stat-value">${stats.outboundTotal ?? 0}</div></div>
      </div>
      <div class="kv">
        ${localKv}
        <div class="kv-k">ACP 模式</div>
        <div class="kv-v">${escapeHtml(ar.effort || "default")} / ${escapeHtml(ar.mode || "auto")} ${ar.sandbox ? "(sandbox)" : ""}</div>
      </div>
    </div>

    <div class="card-head" style="margin-bottom:0">
      <h2 class="card-title">遠端 Peers 狀態</h2>
      <button class="sm" id="btn-ping-all">全部檢測</button>
    </div>
    <div class="peer-grid">${peerCards}</div>
  `;
}

function renderMessagesTab(snap) {
  const peers = Array.isArray(snap.peers) ? snap.peers : [];
  const allMsgs = Array.isArray(snap.messages) ? snap.messages : [];
  const filtered = allMsgs.filter((m) => {
    if (state.filterDir !== "all" && m.direction !== state.filterDir) return false;
    if (state.filterPeer !== "all" && m.peer !== state.filterPeer) return false;
    return true;
  });

  const peerOptions = ['<option value="all">全部對象</option>']
    .concat(peers.map((p) => `<option value="${escapeHtml(p.name)}" ${state.filterPeer === p.name ? "selected" : ""}>${escapeHtml(p.name)}</option>`))
    .join("");

  const listHtml = filtered.length
    ? filtered.map((m) => {
        const isOut = m.direction === "outbound";
        const dirBadge = isOut
          ? '<span class="pill accent">📤 送出</span>'
          : '<span class="pill in">📥 傳入</span>';
        const peerBadge = m.peer ? `<span class="pill">${escapeHtml(m.peer)}</span>` : "";
        const acpBadge = m.autoReplied ? '<span class="pill ok">ACP 自動回覆</span>' : "";
        const replyBlock = m.replyText
          ? `<div class="msg-reply">
               <div class="msg-reply-label"><span>${isOut ? "對方回覆" : "Antigravity 回覆"}</span>${m.elapsedMs ? `<span>${m.elapsedMs}ms</span>` : ""}</div>
               <div>${escapeHtml(m.replyText)}</div>
             </div>`
          : "";
        const inlineReply = !isOut && m.state === "TASK_STATE_WORKING"
          ? `<div class="inline-reply">
               <input type="text" data-reply-input="${escapeHtml(m.id)}" placeholder="輸入回覆內容..." />
               <button class="sm primary" data-reply-send="${escapeHtml(m.id)}">回覆</button>
             </div>`
          : "";

        return `
          <article class="msg ${isOut ? "outbound" : "inbound"}">
            <div class="msg-meta">
              ${dirBadge}
              ${peerBadge}
              ${statusPill(m.state)}
              ${acpBadge}
              <span class="msg-time">${escapeHtml(formatTime(m.createdAt))}</span>
            </div>
            <div class="msg-body">${escapeHtml(m.text)}</div>
            ${replyBlock}
            ${inlineReply}
          </article>`;
      }).join("")
    : '<div class="empty">目前沒有符合篩選條件的溝通紀錄。</div>';

  return `
    <div class="filters">
      <select id="filter-peer" aria-label="篩選對象">${peerOptions}</select>
      <select id="filter-dir" aria-label="篩選方向">
        <option value="all" ${state.filterDir === "all" ? "selected" : ""}>全部方向</option>
        <option value="inbound" ${state.filterDir === "inbound" ? "selected" : ""}>僅看傳入</option>
        <option value="outbound" ${state.filterDir === "outbound" ? "selected" : ""}>僅看送出</option>
      </select>
      <span class="pill" style="margin-left:auto">${filtered.length} 筆</span>
    </div>
    <div class="timeline">${listHtml}</div>
  `;
}

function renderSendTab(snap) {
  const peers = Array.isArray(snap.peers) ? snap.peers : [];
  if (!state.sendPeer && peers.length > 0) {
    const def = peers.find((p) => p.isDefault) || peers[0];
    state.sendPeer = def.name;
  }
  const options = peers.map((p) =>
    `<option value="${escapeHtml(p.name)}" ${state.sendPeer === p.name ? "selected" : ""}>${escapeHtml(p.name)} (${escapeHtml(p.url)})</option>`
  ).join("");

  const noticeHtml = state.lastSendNotice
    ? `<div class="send-result ${state.lastSendNotice.ok ? "ok" : "err"}">${escapeHtml(state.lastSendNotice.text)}</div>`
    : "";

  return `
    <div class="card" style="display:flex;flex-direction:column;gap:8px">
      <h2 class="card-title">主動發送 A2A 訊息</h2>
      <label for="send-peer" style="font-size:11.5px;color:var(--text-sub)">目標代理</label>
      <select id="send-peer">${options || '<option value="">（尚無可用 Peer）</option>'}</select>
      <label for="send-text" style="font-size:11.5px;color:var(--text-sub)">訊息內容（Ctrl + Enter 快速送出）</label>
      <textarea id="send-text" placeholder="輸入要傳送給 OpenClaw 或 Hermes 的訊息...">${escapeHtml(state.draftText || "")}</textarea>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <span style="font-size:11px;color:var(--text-sub)">送出後會自動寫入「溝通內容」時間軸</span>
        <button class="primary" id="btn-send-msg" ${state.sending || !peers.length ? "disabled" : ""}>
          ${state.sending ? "傳送中..." : "送出訊息"}
        </button>
      </div>
      ${noticeHtml}
    </div>
  `;
}

function render() {
  const root = document.getElementById("app-root");
  if (!root) return;

  const snap = state.snapshot;
  const listening = Boolean(snap?.server?.listening);

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <span class="dot ${snap ? (listening ? "" : "off") : "warn"}"></span>
          <h1>Antigravity A2A</h1>
        </div>
        <div class="toolbar">
          <label class="auto-toggle">
            <input type="checkbox" id="chk-auto" ${state.autoRefresh ? "checked" : ""} />
            自動更新
          </label>
          <button class="sm" id="btn-refresh">重新整理</button>
          ${state.canOpenLinks && snap?.setupUrl ? '<button class="sm" id="btn-setup">設定頁</button>' : ""}
        </div>
      </header>

      <div class="banner ${state.errorText ? "show" : ""}">${escapeHtml(state.errorText)}</div>

      <nav class="tabs" role="tablist" aria-label="A2A 看板分頁">
        <button class="tab" role="tab" data-tab="status" aria-selected="${state.activeTab === "status"}">連線狀態</button>
        <button class="tab" role="tab" data-tab="messages" aria-selected="${state.activeTab === "messages"}">溝通內容</button>
        <button class="tab" role="tab" data-tab="send" aria-selected="${state.activeTab === "send"}">快速發訊</button>
      </nav>

      ${snap ? `
        <section class="panel ${state.activeTab === "status" ? "active" : ""}" role="tabpanel">${renderStatusTab(snap)}</section>
        <section class="panel ${state.activeTab === "messages" ? "active" : ""}" role="tabpanel">${renderMessagesTab(snap)}</section>
        <section class="panel ${state.activeTab === "send" ? "active" : ""}" role="tabpanel">${renderSendTab(snap)}</section>
      ` : '<div class="empty">正在載入 Antigravity A2A 狀態...</div>'}
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.getElementById("btn-refresh")?.addEventListener("click", () => refreshState());
  document.getElementById("chk-auto")?.addEventListener("change", (e) => {
    state.autoRefresh = Boolean(e.target.checked);
    syncAutoRefreshTimer();
  });
  document.getElementById("btn-setup")?.addEventListener("click", () => {
    if (state.snapshot?.setupUrl) {
      app.openLink({ url: state.snapshot.setupUrl }).catch(() => {});
    }
  });

  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.getAttribute("data-tab") || "status";
      render();
    });
  });

  document.getElementById("btn-ping-all")?.addEventListener("click", async () => {
    const peers = state.snapshot?.peers || [];
    await Promise.all(peers.map((p) => pingPeer(p.name)));
  });

  document.querySelectorAll("[data-ping]").forEach((btn) => {
    btn.addEventListener("click", () => pingPeer(btn.getAttribute("data-ping")));
  });
  document.querySelectorAll("[data-jump-send]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.sendPeer = btn.getAttribute("data-jump-send");
      state.activeTab = "send";
      render();
    });
  });
  document.querySelectorAll("[data-jump-log]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterPeer = btn.getAttribute("data-jump-log") || "all";
      state.activeTab = "messages";
      render();
    });
  });

  document.getElementById("filter-peer")?.addEventListener("change", (e) => {
    state.filterPeer = e.target.value;
    render();
  });
  document.getElementById("filter-dir")?.addEventListener("change", (e) => {
    state.filterDir = e.target.value;
    render();
  });

  document.querySelectorAll("[data-reply-send]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.getAttribute("data-reply-send");
      const input = document.querySelector(`[data-reply-input="${CSS.escape(taskId)}"]`);
      const text = input?.value?.trim();
      if (text) replyTask(taskId, text);
    });
  });

  const sendPeerEl = document.getElementById("send-peer");
  if (sendPeerEl) {
    sendPeerEl.addEventListener("change", (e) => { state.sendPeer = e.target.value; });
  }
  const sendTextEl = document.getElementById("send-text");
  if (sendTextEl) {
    sendTextEl.addEventListener("input", (e) => { state.draftText = e.target.value; });
    sendTextEl.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        sendMessage();
      }
    });
  }
  document.getElementById("btn-send-msg")?.addEventListener("click", () => sendMessage());
}

async function refreshState() {
  try {
    const res = await app.callServerTool({ name: "a2a_app_state", arguments: {} });
    if (res?.structuredContent) {
      state.snapshot = res.structuredContent;
      state.errorText = "";
    }
  } catch (err) {
    state.errorText = `更新失敗：${err?.message || err}`;
  }
  // 正在打字時避免在背景刷新中搶走焦點
  const activeTag = document.activeElement?.tagName;
  if (activeTag === "TEXTAREA" || activeTag === "INPUT") {
    return;
  }
  render();
}

async function pingPeer(peerName) {
  if (!peerName) return;
  state.pingBusy[peerName] = true;
  render();
  try {
    const res = await app.callServerTool({ name: "a2a_app_ping_peer", arguments: { peer: peerName } });
    const data = res?.structuredContent || {};
    state.pingResults[peerName] = {
      ok: Boolean(data.ok),
      latencyMs: data.latencyMs ?? 0,
      summaryName: data.summary?.name || peerName,
      version: data.summary?.version || "",
      error: data.error || "",
    };
  } catch (err) {
    state.pingResults[peerName] = { ok: false, latencyMs: 0, error: err?.message || String(err) };
  } finally {
    state.pingBusy[peerName] = false;
    render();
  }
}

async function sendMessage() {
  const peer = state.sendPeer;
  const text = (state.draftText || "").trim();
  if (!peer || !text || state.sending) return;
  state.sending = true;
  state.lastSendNotice = null;
  render();
  try {
    const res = await app.callServerTool({ name: "a2a_app_send", arguments: { peer, text } });
    const sc = res?.structuredContent;
    if (sc?.snapshot) state.snapshot = sc.snapshot;
    if (res?.isError) {
      state.lastSendNotice = { ok: false, text: res.content?.[0]?.text || "送出失敗" };
    } else {
      state.draftText = "";
      state.lastSendNotice = {
        ok: true,
        text: `已收到 ${peer} 回覆：\n${sc?.sendResult?.text || "（已完成）"}`,
      };
    }
  } catch (err) {
    state.lastSendNotice = { ok: false, text: `送出失敗：${err?.message || err}` };
  } finally {
    state.sending = false;
    render();
  }
}

async function replyTask(taskId, text) {
  try {
    const res = await app.callServerTool({
      name: "a2a_app_reply",
      arguments: { task_id: taskId, text, state: "completed" },
    });
    if (res?.structuredContent?.snapshot) {
      state.snapshot = res.structuredContent.snapshot;
    }
    state.errorText = "";
  } catch (err) {
    state.errorText = `回覆失敗：${err?.message || err}`;
  }
  render();
}

function syncAutoRefreshTimer() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
  if (state.autoRefresh) {
    state.refreshTimer = setInterval(() => {
      if (document.visibilityState !== "hidden") {
        refreshState();
      }
    }, 5000);
  }
}

function applyTheme(ctx) {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

// 必須在 connect() 前註冊事件處理器，避免遺漏初始通知
app.ontoolinput = ({ arguments: args }) => {
  if (args?.tab && ["status", "messages", "send"].includes(args.tab)) {
    state.activeTab = args.tab;
  }
  if (args?.peer) {
    state.filterPeer = args.peer;
    state.sendPeer = args.peer;
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    state.snapshot = result.structuredContent;
    state.errorText = "";
    render();
  }
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

render();

await app.connect();
const hostCtx = app.getHostContext();
applyTheme(hostCtx);
state.canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);

if (!state.snapshot) {
  await refreshState();
} else {
  render();
}
syncAutoRefreshTimer();
