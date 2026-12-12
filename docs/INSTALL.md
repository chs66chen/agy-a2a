# AGY A2A 詳細安裝與設定說明

**語言 / Language**: 繁體中文 | [English](INSTALL.en.md) | [返回 README](../README.md)

本文件說明如何在 **Windows**、**macOS** 與 **Linux** 上安裝、設定、驗證並串接 **AGY A2A**（Antigravity 雙向多代理外掛 v1.4.0）。

> [!CAUTION]
> **嚴重警告：本外掛「一定只能在受信任內網或加密 VPN 環境內使用」！**
>
> AGY A2A 的本機 Inbound Server 預設使用明文 **HTTP** 協定監聽 Port `9999`，且預設啟用 `agy acp` 自動即時回覆。**絕對禁止**將 Port `9999` 開放或轉發至公開網際網路。僅允許於下列環境內使用：
> - **受信任的區域內網（LAN）**：家庭或公司內部私有網段（並建議搭配防火牆限制來源）
> - **加密 VPN 環境**：如 Tailscale、WireGuard、ZeroTier 等加密虛擬私人網路
>
> **免責聲明**：本軟體依「現況（AS IS）」提供，**不保證不會發生故障、安全漏洞、資料外洩或誤執行等任何問題**，使用風險由使用者自行承擔。完整條文請參閱 [README.md 免責聲明](../README.md#免責聲明disclaimer)。

---

## 1. 系統需求

- **Node.js**：建議 **18.0 或以上**（外掛執行期為零外部依賴，直接使用 Node.js 內建模組）
- **Antigravity Desktop / CLI (`agy`)**：須已安裝並可正常執行
- **Git**：用於下載與更新外掛（或改以 ZIP 下載解壓縮）

檢查 Node.js 版本：

```bash
node --version
```

---

## 2. 下載與安裝外掛

將本倉庫複製到 Antigravity 的全域外掛目錄（`~/.gemini/config/plugins/agy-a2a`）：

### Windows（PowerShell）

```powershell
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\agy-a2a"
git clone https://github.com/chs66chen/agy-a2a.git $pluginDir
```

### macOS / Linux

```bash
git clone https://github.com/chs66chen/agy-a2a.git ~/.gemini/config/plugins/agy-a2a
```

安裝完成後，請**重新啟動 Antigravity**。外掛會透過 `mcp_config.json` 自動與 Antigravity 同步啟動與關閉：
- 開啟 Antigravity → 自動啟動本機 Inbound Server（預設 Port `9999`）
- 關閉 Antigravity → 自動停止 `agy acp` 子程序並釋放 Port，不殘留背景行程

> [!TIP]
> 若你先前曾安裝舊版 `openclaw-a2a`，請先停用或移除舊目錄（避免同時搶佔 Port `9999`），或先備份舊設定檔再遷移所需 Peer 設定。

---

## 3. 初始化設定與 Token 管理

你有兩種方式建立本機設定檔 `peers.json`：

### 方式 A：自動初始化（推薦）

首次啟動 Antigravity 時，外掛若偵測不到 `peers.json` 或共用 Token，會自動產生一組 **256-bit 安全 Token** 並寫入外掛目錄下的 `peers.json`。

### 方式 B：從範例檔手動複製

你也可以先複製 `peers.example.json` 為 `peers.json`，再依需求調整：

- Windows PowerShell：
  ```powershell
  Copy-Item "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.example.json" `
            "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.json"
  ```
- macOS / Linux：
  ```bash
  cp ~/.gemini/config/plugins/agy-a2a/peers.example.json ~/.gemini/config/plugins/agy-a2a/peers.json
  ```

> [!IMPORTANT]
> `peers.json` 與 `inbox.json` 僅保存在你的本機電腦，已透過 `.gitignore` 排除，切勿提交到任何公開倉庫，也勿將 Token 明文貼到公開論壇或群組。

---

## 4. 使用本機 Web 管理控制台（`/setup`）

在瀏覽器開啟：

```text
http://127.0.0.1:9999/setup
```

（本機直接開啟 `http://127.0.0.1:9999` 亦會自動導向 `/setup`。基於安全考量，此頁面僅限本機 loopback `127.0.0.1` / `::1` 存取。）

在管理控制台可完成以下操作（修改後即時寫入 `peers.json`，多數項目免重啟）：

1. **檢視本機連線位址**：列出所有偵測到的 IPv4 位址（如 VPN / 區網介面），方便複製給對端代理使用。
2. **管理共用 Token**：檢視、複製或一鍵重新產生 `A2A_ANTIGRAVITY_TOKEN`（不會影響擁有獨立專屬 Token 的 Peer）。
3. **新增 / 編輯 / 測試 Peers**：
   - 輸入 Peer 名稱（例如 `openclaw`、`hermes`）、目標 VPN / 內網 URL、JSON-RPC 路徑（OpenClaw 常用 `/a2a/v1`；Hermes 常用 `/`）。
   - 可選擇「使用本機共用 Token」或「獨立專屬 Token」。
   - 點擊「測試」可立即驗證對方 Agent Card 是否可連通。
4. **調整本機 Inbound 與 `agy acp` 參數**：
   - **本機監聽 Host**：預設 `0.0.0.0`；若希望只綁定單一內網或 VPN 介面，可改填該介面的 IP（修改 Host 或 Port 後需重啟 Antigravity 生效）。
   - **對外 Advertised URL**：留空會自動偵測；建議填入你的 VPN IP 或內網 IP（例如 `http://192.0.2.10:9999`）。
   - **agy 執行檔路徑與工作區目錄**：留空會自動偵測系統預設 `agy` 與目前工作區。
   - **思考強度（`effort`）與執行模式（`mode`）**：預設 `low` / `auto` 並啟用 `--sandbox`。

---

## 5. VPN 與內網防火牆設定

為了只讓 VPN 或內網裝置連入 Port `9999`，建議依你的作業系統限制存取來源：

### Windows 防火牆（系統管理員 PowerShell）

僅允許 **私人網路（Private）** 連線：

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (LAN/VPN)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -Profile Private `
  -Action Allow
```

若要更嚴格地只允許特定內網或 VPN 網段（請將 `<YOUR_SUBNET>` 換成你的實際網段，例如內網 `/24` 或 VPN 網段）：

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (Restricted Subnet)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -RemoteAddress <YOUR_SUBNET> `
  -Action Allow
```

### Linux（UFW 範例）

僅允許特定 VPN / 內網網段：

```bash
sudo ufw allow from <YOUR_SUBNET> to any port 9999 proto tcp
```

---

## 6. 對端代理串接範例

以下範例皆使用 RFC 5737 文件保留位址 `192.0.2.10` 與 `<YOUR_TOKEN>` 佔位符。實際設定時，請替換為你從 `http://127.0.0.1:9999/setup` 複製的 **VPN / 內網 IP** 與 **Bearer Token**。

### OpenClaw 範例

1. 在對端 `~/.openclaw/.env` 加入：
   ```env
   A2A_ANTIGRAVITY_TOKEN=<YOUR_TOKEN>
   ```
2. 在對端 `~/.openclaw/openclaw.json` 的 `channels.a2a` 區塊加入：
   ```json
   {
     "channels": {
       "a2a": {
         "enabled": true,
         "peers": {
           "antigravity": {
             "url": "http://192.0.2.10:9999/a2a/v1",
             "token": "${A2A_ANTIGRAVITY_TOKEN}",
             "outboundToken": "${A2A_ANTIGRAVITY_TOKEN}"
           }
         }
       }
     }
   }
   ```

### Hermes 或其他 A2A v1.0 相容代理範例

在管理控制台新增 Peer（例如名稱 `hermes`）：
- **目標 URL**：對端代理的 VPN / 內網位址（例如 `http://192.0.2.20:9900`）
- **JSON-RPC 路徑**：`/`（或對方實際提供的 A2A 路徑）
- **Token 模式**：取消勾選「使用本機共用 Token」，填入獨立專屬環境變數名稱（如 `HERMES_A2A_TOKEN`）與專屬 Token。
- 在對端設定回連 Antigravity 時，使用：
  - **RPC URL**：`http://192.0.2.10:9999/a2a/v1`
  - **Agent Card URL**：`http://192.0.2.10:9999/.well-known/agent-card.json`
  - **Authorization Header**：`Bearer <HERMES_INDEPENDENT_TOKEN>`

---

## 7. 安裝驗證

### 檢查本機端點

```bash
# 健康檢查
curl http://127.0.0.1:9999/health

# Agent Card 探索
curl http://127.0.0.1:9999/.well-known/agent-card.json
```

### 執行完整端到端測試（20 項）

```bash
cd ~/.gemini/config/plugins/agy-a2a
node server/test_a2a_mcp.mjs
```

（Windows PowerShell 請將路徑換成 `$env:USERPROFILE\.gemini\config\plugins\agy-a2a`。）

全部通過會顯示：

```text
PASS 1/20: ...
...
全部 20 項 Antigravity A2A + 輔助側邊欄看板端到端測試通過！
```

---

## 8. 常見問題排解

| 問題 | 處理方式 |
| :--- | :--- |
| **Port `9999` 已被佔用（`EADDRINUSE`）** | 檢查是否有舊版 `openclaw-a2a` 或其他服務佔用；也可透過 `peers.json` 的 `inbound.port` 或環境變數 `OPENCLAW_A2A_PORT` 改用其他 Port。 |
| **對端連不到 Antigravity** | 確認雙方位於同一個 VPN 或內網網段、Windows/Linux 防火牆已放行該網段的 TCP `9999`，並確認對端使用正確的 `rpcUrl`。 |
| **回傳 `401 Unauthorized`** | 確認對端的 `Authorization: Bearer <TOKEN>` 與本機 `/setup` 顯示的共用 Token 或該 Peer 獨立 Token 完全一致（無多餘空白或換行）。 |
| **`agy acp` 啟動失敗或找不到執行檔** | 確認系統已安裝 `agy` CLI 並加入 `PATH`，或於 `/setup` 的「agy 執行檔路徑」填入完整路徑。 |
| **管理控制台 `/setup` 顯示 `403 Forbidden`** | 基於安全考量，`/setup` 僅允許本機 loopback（`127.0.0.1` / `::1`）開啟，請在安裝外掛的該台電腦本機瀏覽器開啟。 |
| **修改 `app/src/` 後看板沒有更新** | 請進入 `app/` 執行 `npm install && npm run build` 重新產生 `server/dashboard.html`，再重啟 Antigravity。 |
