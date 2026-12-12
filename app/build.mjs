/**
 * Antigravity A2A 輔助側邊欄看板打包腳本
 *
 * 使用 esbuild 將 @modelcontextprotocol/ext-apps SDK 與看板 JS/CSS 打包成
 * 單一自包含 HTML 檔（server/dashboard.html），符合 MCP App 嚴格預設 CSP。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OUT_PATH = path.resolve(__dirname, "..", "server", "dashboard.html");
const CSS_PATH = path.join(__dirname, "src", "dashboard.css");
const JS_ENTRY = path.join(__dirname, "src", "dashboard.js");

const css = fs.readFileSync(CSS_PATH, "utf8");
const bundled = await esbuild.build({
  entryPoints: [JS_ENTRY],
  bundle: true,
  minify: true,
  format: "esm",
  target: ["es2022"],
  write: false,
  logLevel: "info",
});

const jsCode = bundled.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");

const html = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="light dark" />
<title>Antigravity A2A 看板</title>
<style>
${css}
</style>
</head>
<body>
<div id="app-root"></div>
<script type="module">
${jsCode}
</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, html, "utf8");
const sizeKb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
console.log(`Built ${OUT_PATH} (${sizeKb} KB)`);
