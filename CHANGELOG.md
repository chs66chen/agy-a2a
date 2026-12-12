# 版本變更紀錄（CHANGELOG）

**語言 / Language**: 繁體中文 | [English](CHANGELOG.en.md) | [返回 README](README.md)

> [!CAUTION]
> **嚴重警告：AGY A2A 僅限於受信任的區域內網（LAN）或加密 VPN 環境（如 Tailscale、WireGuard、ZeroTier）內使用，嚴禁直接暴露於公開網際網路！**
> 本軟體依「現況（AS IS）」提供，不保證不會發生故障、安全漏洞、資料外洩或誤執行等任何問題。

---

## [v1.10.1] - 2026-12-13

### 修復與文件對齊（Fixes & Documentation）
- **修復看板「快速發訊」未顯示對端回覆內容回歸**：v1.10.0（M10）移除 `handleSendMessage()` 預設回傳的原始 `text` 欄位後，連帶使看板專用工具 `a2a_app_send`（`visibility: ["app"]`）只顯示「（已完成）」。已抽離 `sendMessageInternal()`，維持 `a2a_send_message` 對模型不回傳原始 `text` 的 M10 防護，同時讓 `a2a_app_send` 正確將 `replyText` 填入 `safeSend.text` 與摘要文字；並於 Test 5 補上 `a2a_app_send` 成功路徑回歸測試（測試套件維持 **73/73** 通過）。
- **對齊 `/setup` 鎖定頁與中英文說明文件**：修正 `server/setup_ui.mjs`、`README.md`、`README.en.md`、`docs/INSTALL.md`、`docs/INSTALL.en.md` 中關於「從側邊欄看板點『設定頁』可免金鑰解鎖」的過時提示，統一對齊 v1.9.0（N1 / N9）實際行為（無論直接開啟或從看板進入皆需使用 `peers.json.setup-key` 或 32 字元以上的 `AGY_A2A_SETUP_KEY` 解鎖），並於 README 補上 `AGY_A2A_SETUP_KEY` 環境變數說明。

---

## [v1.10.0] - 2026-12-13

> [!IMPORTANT]
> **升級注意（Upgrade Notes）**
> - **H2（`auto` 模式確認）**：既有 `peers.json` 若啟用 `autoReply` 且為 `mode: "auto"`，升級後執行期會**先降級為唯讀 `plan`**，直到於 `/setup` 確認儲存（寫入 `autoModeAcknowledged: true`）或設定環境變數 `AGY_A2A_ACK_AUTO_MODE=1`。
> - **M10（不再預設回傳原文）**：`a2a_inbox_list`、`a2a_inbox_wait`、`a2a_send_message`、`a2a_get_task` 預設移除原始 `text`、`texts`、`raw`、`history[].text`，僅提供 nonce 包裹的 `untrustedText` / `untrustedHistory` 與 `textLength`；舊整合可暫以 `AGY_A2A_EXPOSE_RAW_PEER_TEXT=1` 過渡。
> - **M8 / N5（損毀不覆寫）**：`peers.json` 持續損毀時**不再覆寫原檔**，改以 `peers.json.lkg`（`0o600`）續服或回 `503`（可設 `AGY_A2A_CORRUPT_POLICY=503` 一律 fail-closed）。
> - **N20（自訂金鑰下限）**：自訂 `AGY_A2A_SETUP_KEY` 下限提高至 **32 字元**，不足時忽略並改用 192-bit 隨機金鑰。
> - **N21（自訂工作區驗證）**：`autoReply.workspace` 須通過 `realpath` 與受保護路徑檢查（不合規將 fail-closed 拒絕）。

### 安全性與可靠性（套用 `v1.9.1` 複審 Patch 系列 0001–0006）
- **N20 恢復合法金鑰永不被解鎖限流封鎖**：`/api/setup-unlock` 改回先以常數時間比對金鑰，合法金鑰永遠回 `200` 並重置計數；僅未通過比對的錯誤嘗試計入 429 限流並記錄一次 stderr 稽核訊息；自訂 `AGY_A2A_SETUP_KEY` 下限提高至 `32` 字元。
- **測試衛生與環境變數覆寫**：`test_a2a_mcp.mjs` 全程使用拋棄式 `HOME`/`USERPROFILE` 沙盒，避免在真實家目錄建立 `~/.agy-a2a`；新增 `AGY_A2A_WORKSPACE_ROOT` 覆寫預設工作區根目錄。
- **M10 移除對模型可見的原始 Peer 文字**：新增 `rawPeerTextExposed()` 與 `peerReplyFields()`，預設只回傳 `untrustedText`、`untrustedTexts`、`untrustedHistory` 與 `textLength`（保留過渡旗標 `AGY_A2A_EXPOSE_RAW_PEER_TEXT=1`）。
- **N21 自訂 `autoReply.workspace` 驗證（含 Windows 修正）**：新增 `AgyAcpClient.validateUserWorkspace()`（`realpathSync`、非根目錄、非家目錄、拒絕與設定/外掛/收件匣目錄及 `.ssh`/`.gemini` 等敏感路徑重疊）；針對 Windows 補上**大小寫不敏感比較**，並改為精準封鎖 `AppData\Roaming`、`AppData\Local\agy`、`Google`、`Microsoft`、`Programs` 以避免誤擋 `%TEMP%`（`AppData\Local\Temp`）。
- **M8 / N5 持續損毀改採 LKG / 503，絕不覆寫原檔**：成功載入時保存 `peers.json.lkg`（`0o600`），持續損毀時備份依 SHA-256 去重（`peers.json.corrupt-<8hex>`）、降級期間拒絕寫入（`mutateConfig` 拋錯）、無 LKG 或設 `AGY_A2A_CORRUPT_POLICY=503` 時對外回 `503`（`-32050`）；`.gitignore` 新增 `*.lkg`。
- **H2 既有 `auto` 模式明確確認**：新增 `autoReply.autoModeAcknowledged`（預設 `false`）；未確認的 `mode: "auto"` 執行期降為 `plan` 並顯示 `AUTO_MODE_DOWNGRADED`；`/setup` 儲存 `auto` 時需跳出雙語確認對話框並帶 `confirmAutoMode: true`，預設顯示改為 `plan`。
- **測試**：測試套件擴充至 **73 項**（全面啟用 `--unhandled-rejections=strict`，涵蓋 `M10`、`N21`、`M8 LKG/503`、`H2 auto` 確認與 Windows 大小寫測試），雙語環境與 Windows 本機全數通過。

---

## [v1.9.1] - 2026-12-12

### 複審退步與殘餘修復（N13–N19）
- **N14 / N18 修復執行中 `inbox.json` / `peers.json` 損毀鎖死退步**：新增 `isFileLockHeldInProcess()`，在 `mutateInboxStore()` / `mutateConfig()` 已持有非同步鎖時傳入 `lockHeld: true` 直接備份重建，不再呼叫 `withFileLockSync` 與 `sleepSync` 造成 5 秒凍結與 `HTTP 500`。非持鎖路徑短逾時改為 `250ms`、重讀延遲 `15ms`。
- **N13 / N17 隔離工作區移出設定目錄並防名稱碰撞**：預設 ACP 工作區改為 `~/.agy-a2a/workspaces`（並透過 `forbiddenAncestors` 禁止位於設定目錄內，防止以 `../../peers.json` 讀取憑證）；每 Peer 子目錄加上 `SHA-256` 前 8 碼雜湊（`<slug>-<hash>`），避免 `"a b"` 與 `"a_b"` 共用同一資料夾；`.gitignore` 補上 `*.setup-key` 與 `.acp-workspaces/`。
- **N15 位元組公平配額**：`saveInboxStore()` 同時追蹤各 Peer 筆數與位元組用量；觸發位元組上限（`4 MB`）時優先淘汰超額最多／用量最大 Peer 的最舊非處理中任務，防止大訊息洪泛擠掉其他 Peer 已完成的結果。
- **N16 解鎖限流改至金鑰比對之前**：`POST /api/setup-unlock` 改用 30 秒滑動視窗限流，達門檻時立即回傳 `429`（`Retry-After: 30`）且不執行 `safeTokenEquals` 比對，真正限制暴力猜測速率。
- **N19（L5 + L11 殘餘）**：拒絕缺少 `id` 的 JSON-RPC 通知請求（回 HTTP `400` / `-32600`）；將 `handleInboundRpc` 剩餘 5 處中文錯誤訊息（認證限流、Peer 限流、缺文字、超長、`taskId`/`contextId` 格式）統一改為標準英文。
- **測試**：測試套件擴充至 **69 項**（新增 N14 執行中損毀回復、N15 位元組洪泛公平配額、N13/N17/N19 驗證），全面啟用 `--unhandled-rejections=strict` 並於雙語環境全數通過。

---

## [v1.9.0] - 2026-12-12

### 複審修復（N1–N12）
- **N1 / N9 徹底移除 MCP 工具與網址中的 `/setup` 金鑰**：`a2a_app_state` 不再回傳 `setupUnlockUrl`，`GET /setup` 移除 `?key=` 解鎖；側邊欄看板僅開啟純淨 `/setup`，由使用者貼上本機 `peers.json.setup-key` 解鎖。
- **N2 金鑰檔所有權保護**：只有成功監聽並寫入 `peers.json.setup-key` 的主要實例（且內容比對相符時）才會在結束時刪除金鑰檔，避免次要或 ACP 子程序實例誤刪。
- **N3 自動回覆追問競態防護**：新增 `activeAutoReplyTasks` 與 `turnSeq` 輪次序號；背景自動回覆執行中收到追問時回傳 `-32004`，防止兩輪回覆錯位丟失。
- **N4 / N10 收件匣每 Peer 公平配額與 O(n) 裁減**：依各 Peer 計算公平上限，優先淘汰超額最多 Peer 的最舊非處理中任務，並以預估位元組數一次裁減後只序列化一次。
- **N5 損毀偵測加鎖與重讀**：維持「備份後自動重建」，於判定 `peers.json` / `inbox.json` 損毀前先取得跨程序檔案鎖並等待 25ms 重讀一次，防範外部編輯器存檔瞬間誤判。
- **N6 連線數超額改回 `HTTP 503` 並可設定**：超過每來源 IP 連線上限（`inbound.maxConnsPerIp`，預設 `8`，可於 `/setup` 調整 `1–256`）時回應 `HTTP 503 Service Unavailable`（`Retry-After: 5`）後關閉。
- **N7 私有每 Peer 隔離工作區**：預設工作區改為設定目錄下 `.acp-workspaces/<peer>`（非 Windows 強制驗證 `0o700`、非符號連結、擁有者為本人），不再使用共用 `/tmp`。
- **N8 解鎖限流不封鎖本機合法金鑰**：`/api/setup-unlock` 改用獨立 `setupUnlockLimiter`，驗證合法金鑰一律放行並重置計數器。
- **N11 人工模式長 TTL**：未顯式指定 `AGY_A2A_TASK_TTL_SEC` 時，人工回覆模式至少保留 `3600` 秒 TTL，避免 10 分鐘即誤判過期。
- **N12 文件數字校正**：統一更新 `README.md`、`README.en.md`、`docs/INSTALL.md`、`docs/INSTALL.en.md` 的測試數量（**66**）與收件匣上限（`200` 筆 / `4 MB`）。

### 殘餘規格、安全與測試強化（M2–M5 / M10 / H2 / S1 / L1–L11）
- **M2**：`SendMessage` 拒絕由客戶端指定不存在的新 `taskId`（回 `-32001`）。
- **M3**：Agent Card `securitySchemes` 對齊 A2A v1.0 `httpAuthSecurityScheme` 與 `securityRequirements`。
- **M4**：驗證 `A2A-Version` 標頭，不支援版本回傳 `-32009`。
- **M5**：`a2a_inbox_reply` 拒絕覆寫已處於終態的任務。
- **M10**：`a2a_discover` 失敗時不再將遠端 HTTP 回應本文放入錯誤訊息（保留相容欄位 `text` 與 `untrustedText`）。
- **H2**：啟用自動回覆且為 `mode: "auto"` 時，新增 `AUTO_REPLY_AUTO_MODE` 雙語安全警示。
- **S1 / 第七節**：新增全域 `unhandledRejection` / `uncaughtExceptionMonitor` 保護；`acp_client.mjs` 新增 `childEpoch` 避免子程序崩潰重置後誤標新世代重用的 `sessionId`。
- **L1 / L2 / L4 / L5 / L9 / L11**：新增 `isPrivateLanOrVpnCidr()` 嚴格驗證網段邊界；`0.0.0.0` 不再誤報 `BIND_PUBLIC_ADDRESS`；JSON 解析錯誤不再回顯原始內容；強制驗證 `jsonrpc: "2.0"`；`contextSessions` 加上 LRU 上限 `200`；遠端 JSON-RPC 錯誤訊息統一使用標準英文。
- **M12**：測試套件擴充至 **66 項**（啟用 `--unhandled-rejections=strict`，並補上假 ACP 子程序崩潰 `exit 3`、stdin 關閉、逾時與取消測試），雙語環境皆全數通過。

---

## [v1.8.0] - 2026-12-12

### 安全性重大修復（H1–H3）
- **H1 防止 ACP 錯誤導致伺服器崩潰**：`acp_client.mjs` 的 `prompt()` `current.finally(...)` 補上 `.catch(() => {})` 並監聽 `child.stdin.on("error")`，徹底修復逾時、子程序結束與找不到 `agy` 時引發 Unhandled Rejection 崩潰的問題。
- **H2 ACP 提示詞隔離與安全預設**：
  - `buildUntrustedPrompt()` 改用隨機 16-hex nonce 標籤（`<untrusted_a2a_message_<nonce>>`）並轉義同類標籤，防範對端跳出不可信內容區塊。
  - `_buildChildEnv()` 改採嚴格環境變數白名單（剔除所有非必要與敏感變數）。
  - 未設定工作區時改用獨立隔離的暫存目錄（`os.tmpdir()/agy-a2a-acp-workspace`，`0o700`），絕不使用伺服器所在目錄。
  - 全新設定檔預設關閉 `autoReply.enabled`（`false`）並採用唯讀 `mode: "plan"`（不影響既有設定檔）。注意：`--sandbox` 實際限制能力取決於本機 `agy` CLI 版本。
- **H3 處理中任務過期機制**：新增 `inbound.taskTtlSec`（預設 `600` 秒），`SendMessage` 前與每 60 秒定期掃描清理過期 `TASK_STATE_WORKING` 任務，並於啟動時清理重啟遺留的孤兒任務，防止永久卡死 `429`。

### 安全性、規格與架構修復（M1–M12）
- **M1 `/setup` 本機金鑰驗證**：啟動時產生 256-bit 金鑰並寫入 `peers.json.setup-key`（`0o600`），未解鎖的 `GET /setup` 不內嵌 `CSRF Token`、所有 `/api/*` 回 `401`；支援 `?key=` 交換 `HttpOnly; SameSite=Strict` Cookie 或 `POST /api/setup-unlock`，並防止 `ssh -R` / `socat` 轉發直接竊取明文 Token。側邊欄看板（`visibility: ["app"]`）可一鍵自動解鎖開啟，對模型絕不暴露金鑰。
- **M2–M5 A2A v1.0 規格對齊**：
  - `SendMessage`（v1.0）回傳 `{ task: ... }` 包裝（`message/send` legacy 維持原格式），並支援對既有非終態任務帶 `taskId` 追問（保留最近 20 筆 `history`）。
  - Agent Card 補上必填欄位 `supportedInterfaces`（`JSONRPC` / `1.0`）。
  - 修正標準錯誤碼：`TaskNotFoundError` = `-32001`、`TaskNotCancelableError` = `-32002`、`UnsupportedOperationError` = `-32004`；HTTP 401/403 改用 `-32041`/`-32043`。
  - `CancelTask` 拒絕取消終態任務（已完成／失敗／已取消／已拒絕）。
- **M6 防單機閒置連線耗盡**：新增非 loopback 單一來源 IP 同時連線上限（`AGY_A2A_MAX_CONNS_PER_IP`，預設 `8`）、`headersTimeout: 5000ms`、`keepAliveTimeout: 10000ms` 與閒置 socket `15s` 逾時。
- **M7 收件匣效能與容量上限**：`inbox.json` 改用精簡 JSON（無縮排）、預設上限 `200` 筆與 `4 MB`（`AGY_A2A_MAX_INBOX_BYTES`），寫入後同步快取供 `mutateInboxStore` 複用。
- **M8 瞬態 I/O 寫入保護**：`mutateConfig()` / `mutateInboxStore()` 讀取時傳入 `throwOnIoError: true`，避免 `EACCES`/`EBUSY` 導致靜默清空檔案。
- **M9 限制模型新增 Peer／改 URL**：新增 `inbound.allowMcpPeerRegistration`（預設 **`false`**），預設禁止 `a2a_configure_peer` 新增 Peer 或變更既有 Peer 目標 URL。
- **M10 外部內容不可信標記**：`a2a_discover`、`a2a_send_message`、`a2a_get_task`、`a2a_inbox_list`、`a2a_inbox_wait` 回傳皆附帶 `contentTrust: "untrusted_external_peer"`、`securityNotice` 與 `untrustedText`。
- **M11 逾時舊片段隔離**：`acp_client.mjs` 新增 `activeSessionTurns` 與 `taintedSessions`，逾時或取消後忽略遲到串流片段並清除 `contextMap` 對應，防止污染下一輪對話。
- **M12 測試去語系化與失敗路徑覆蓋**：測試套件擴充至 **58 項**，並於 `zh-TW` 與 `en` 雙語環境皆驗證全數通過。

---

## [v1.7.2] - 2026-12-12

### 安全性與可靠性（Security & Reliability）
- **`peers.json` / `inbox.json` 損毀自動備份重建**：當設定檔（或收件匣）為無效 JSON 或非物件結構（如陣列）時，自動原子備份為 `.corrupt-<timestamp>-<rand>`（`0o600`）並重建合法的預設 `schemaVersion: 2` 檔案，避免程序啟動或執行期直接崩潰；ACP 子程序模式僅回傳記憶體預設值而不寫檔。
- **可選式重複 Inbound Token 封鎖（`inbound.rejectDuplicateTokens`，預設關閉 `false`）**：啟用後（可於 `/setup` 第 2 區勾選、於 `peers.json` 設定，或透過 `AGY_A2A_REJECT_DUPLICATE_TOKENS=1` 覆寫），執行期偵測到多於一個 Peer 符合同一 Token 時直接回傳 HTTP `401`（並記錄去敏警告），寫入端（`POST /api/peers`）亦檢查解析後 Token、設定檔明文與 `inboundTokenEnv` 環境變數名稱並回傳 HTTP `409`；自動產生與輪替 Token 則一律改用 `generateUniqueInboundToken()`。
- **雙語警示同步**：更新 `DUPLICATE_INBOUND_TOKEN` 雙語警示文字（依是否啟用封鎖區分提示）並新增 `errDuplicateInboundToken` 雙語錯誤訊息。

### 測試（Tests）
- 測試套件擴充至 **50 項**（新增 Test 49–50 驗證 `peers.json` 損毀備份重建與重複 Inbound Token 執行期 401 / 寫入端 409）。

---

## [v1.7.1] - 2026-12-12

### 安全性強化（Security）
- **反向代理來源 IP 一致性驗證**：反向代理轉發來源 IP（`sourceIps`）同步納入 Peer 專屬 `allowedCidrs` 檢查，並統一正規化 401 認證失敗速率限制 key（防範 IPv4-mapped IPv6 分桶繞過）。
- **`GET /health` DNS Rebinding 防護**：補上 `isAllowedLocalHostHeader` 驗證，防止惡意網頁透過 DNS Rebinding 讀取本機位址與任務狀態；非 80 埠號時強制要求 `Host` 標頭明確帶有正確 `:port`。
- **全 RPC 方法統一限流**：`peerRequestLimiter` 涵蓋全部已認證 A2A JSON-RPC 方法（`SendMessage`、`GetTask`、`CancelTask` 及未知方法），防止異常輪詢造成磁碟 I/O 阻塞。
- **速率限制器容量上限**：`SlidingWindowLimiter` 新增 `_enforceCap()` 驅逐最舊 key，避免視窗內大量不同 IP 導致無界記憶體膨脹與效能退化。
- **完整的 `HTTP 413` 回應**：`readRequestBody()` 超限時改以 `req.pause()` 暫停讀取，確保外層完整送出 `HTTP 413` JSON 回應並以 `Connection: close` 關閉連線。

### 架構與可靠性（Changed / Fixed）
- **鎖內原子讀改寫（消除併發競態）**：新增 `loadRawConfig()` 與 `mutateConfig()`，所有 `peers.json` 寫入（`/api/setup`、`/api/peers`、`/api/generate-token`、`DELETE /api/peers/:name`、`a2a_configure_peer`、`a2a_generate_token`）統一於跨程序檔案鎖內讀改寫，避免並行遺失更新（Lost Update）。
- **避免環境變數寫回污染**：環境變數覆寫值（`OPENCLAW_A2A_PORT`、`OPENCLAW_A2A_AUTO_REPLY`）與預設 `agyPath` 不再於儲存設定時永久寫回 `peers.json`。
- **修復 Node.js v26 Unhandled Rejection 隱患**：於 `withFileLock()` 的 `run.finally(...)` 補上 `.catch(() => {})`，避免鎖內拋錯時導致程序異常中止。
- **收件匣讀取快取**：為 `loadInboxStore()` 新增 `mtime`/`size` 記憶體快取（寫入時自動失效）。
- **統一參數驗證與清理死碼**：`a2a_configure_peer` 的 `auto_reply_timeout_sec`（`5~600`）與 `blocking_wait_ms`（`0~300000`）邊界與 `/api/setup` 一致；移除未使用的 `writeSensitiveFile()`、`DEFAULT_TOKEN_ENV`、`DEFAULT_WORKSPACE`。
- **ACP 逾時判斷解耦**：`acp_client.mjs` 改以結構化錯誤碼 `err.code === "ACP_TIMEOUT"` 觸發 `session/cancel`，不再依賴中文字串正則。

### 多語系收斂（i18n）
- 安全警示改由後端 `formatSecurityWarningPair()` 單一來源提供 `messages["zh-TW"]` 與 `messages.en`，移除 `/setup` 與看板重複的翻譯邏輯。
- 修正 `/setup` `sourceLabel()` 的雙重 HTML 轉義。
- `/setup` 即時切換語系時，第 5 區 `.env` 範本註解同步切換（`snippets.envByLocale`）。
- 輔助側邊欄看板點擊「設定頁 / Settings」時自動附帶 `?lang=<locale>`，與 `/setup` 語系連動。
- `server/migrate.mjs` CLI 新增 `--lang <auto|zh-TW|en>` 雙語說明與報告輸出；補齊 `/api/setup` 錯誤與 `a2a_app_*` 狀態雙語文案。

### 測試（Tests）
- 測試套件擴充至 **48 項**（新增 Test 45–48 覆蓋本輪全部網路防護、併發鎖、413、環境變數隔離、`ACP_TIMEOUT` 與雙語聯動），倉庫與本機外掛皆全數通過。

---

## [v1.7.0] - 2026-12-12

### 新增（Added）
- **繁體中文（`zh-TW`）/ 英文（`en`）雙語多語系支援**：
  - 新增共用語系模組 `server/i18n.mjs`，支援 `auto` / `zh-TW` / `en` 正規化、系統語系偵測與全部 9 種安全警示碼雙語格式化。
  - 設定檔 `peers.json` 新增 `locale` 欄位（預設 `"auto"`，維持 `schemaVersion: 2` 不觸發重複遷移）。
  - 本機 Web 管理控制台（`/setup`）右上角新增 `繁中 / EN` 即時切換按鈕（記憶於 `localStorage`），並支援 URL `?lang=en` / `?lang=zh-TW`。
  - 輔助側邊欄即時看板（MCP App）新增 `中 / EN` 切換按鈕並支援自動偵測 Host 語系。
  - `agy acp` 自動回覆提示詞（`buildUntrustedPrompt`）依設定語系輸出繁體中文或英文指示。
- 測試套件擴充至 **44 項**（新增 Test 43–44）。

---

## [v1.6.0] - 2026-12-12

### 安全性強化（Security）
- **獨立收發 Token 與來源隔離**：移除全域共用 Token，每個 Peer 獨立設定 `inboundToken` / `outboundToken`、專屬來源白名單（`allowedCidrs`）與頻率上限；收件匣與 ACP Session 以 `${fromPeer}:${contextId}` 隔離。
- **Fail-Closed 來源白名單與反向代理防護**：預設僅允許 RFC1918 私有網段、Tailscale（`100.64.0.0/10`）與 IPv6 ULA；偵測到代理轉發標頭時封鎖 `/setup` 與 `/api/*`，並嚴格驗證轉發來源 IP。
- **零 TOCTOU Outbound SSRF 防護**：`server/security.mjs` 實作 `safeHttpRequest`，於連線層自訂 DNS `lookup` 並鎖定 `agent: false`、拒絕跟隨 3xx 重導向與串流大小上限。
- **本機管理控制台強化**：`/setup` 與 `/api/*` 強制驗證 `Host`（DNS Rebinding）、`Origin` / `Sec-Fetch-Site`、`X-AGY-Setup-Token` CSRF、`application/json` 與每次請求隨機 CSP `nonce`（移除 `script-src 'unsafe-inline'`）；`agyPath` 改為唯讀。
- **ACP 子程序隔離**：ACP 子程序模式（`AGY_A2A_ACP_CHILD=1`）不暴露任何 MCP 工具或資源、剔除所有 A2A 與 Token 環境變數、預設禁止 `.js/.mjs/.cjs` 腳本路徑，並加上 `<untrusted_a2a_message>` 防護標籤與 128KB 串流上限。
- **移除工具參數覆寫**：移除 MCP 工具的 ad-hoc `url`、`rpc_path`、`card_path`、`token` 覆寫參數，防止模型被誘導連線至任意目標。
- **Token 衛生與 NAT 友善限流**：偵測重複 Inbound Token、收發同組、缺失 Inbound Token 與殘留遷移備份檔，並於 `/setup` 提供一鍵清除備份檔功能。

### 新增（Added）
- **自動與 CLI 升級遷移程式（`server/migrate.mjs`）**：啟動時自動將 schema v1 遷移至 v2（含 `.v1.bak-*` 備份與原子寫入），支援 `--dry-run` 預覽、`--no-backup` 與 `--json`。
- 測試套件擴充至 **42 項**。

---

## [v0.1.0] - 2026-12-12（已由 v1.7.1 取代並移除）

### 初始功能
- 零執行期依賴 Node.js 雙向 **A2A v1.0** MCP Server（自動相容 v0.3 legacy 方法）。
- 內建 Inbound HTTP Server（預設 `0.0.0.0:9999`）與 `agy acp` 常駐自動即時回覆。
- MCP App 輔助側邊欄即時看板與本機 Web 管理控制台（`/setup`）。
- 繁體中文／英文雙語 README 與詳細安裝教學文件。
