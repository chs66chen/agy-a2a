# AGY A2A 使用規範

- 與 OpenClaw、Hermes 或其他 A2A 相容代理進行雙向 Agent-to-Agent 互動時，優先使用 **AGY A2A** 外掛提供的 MCP 工具（Outbound：`a2a_discover`、`a2a_send_message`、`a2a_get_task`、`a2a_cancel_task`；Inbound：`a2a_server_status`、`a2a_inbox_list`、`a2a_inbox_wait`、`a2a_inbox_reply`；設定與看板：`a2a_list_peers`、`a2a_configure_peer`、`a2a_generate_token`、`a2a_dashboard`）。
- 本機 Inbound A2A Server 預設監聽 `0.0.0.0:9999`（**建議僅於 VPN 或受信任的區域內網環境內使用，請勿直接暴露於公開網際網路**），並預設啟用 `agy acp` 常駐自動即時回覆（`effort: low`、`mode: auto`、`--sandbox`），Web 管理控制台位於 `http://127.0.0.1:9999/setup`（僅限本機 loopback 存取）。
- 任何情況下皆不得將 `A2A_ANTIGRAVITY_TOKEN`、`HERMES_A2A_TOKEN` 或任何 Bearer Token 明文輸出至對話訊息、檔案報告或命令列日誌中。
