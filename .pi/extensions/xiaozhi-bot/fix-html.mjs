import { readFileSync, writeFileSync } from "node:fs";

const path = "D:\\hoo\\code\\me\\talktoy\\xiaozhi-esp32\\managed_components\\78__esp-wifi-connect\\assets\\wifi_configuration.html";
let html = readFileSync(path, "utf-8");

// Step 1: Remove all websocket_url lines that have literal \n (two chars)
html = html.replace(/,?\\n\s+websocket_url: '[^']*',/g, "");

// Step 2: Also remove any leftover \n + spaces (from other edits)
html = html.replace(/\\n/g, "\n");

// Step 3: Re-read and fix - now add websocket_url after each ota_url
html = html.replace(
  /(\s+)(ota_url: '[^']*',)\n(\s+)(max_tx_power:)/g,
  (match, indent, otaLine, nextIndent, nextKey) => {
    return `${indent}${otaLine}\n${nextIndent}websocket_url: 'WebSocket Server URL:',\n${nextIndent}${nextKey}`;
  }
);

// Verify
const bad = html.match(/\\n/g);
if (bad) {
  console.log(`WARNING: ${bad.length} literal \\n remain`);
} else {
  console.log("No literal \\n - clean");
}
const count = (html.match(/websocket_url: '/g) || []).length;
console.log(`websocket_url translations: ${count}`);

writeFileSync(path, html, "utf-8");
console.log("Done");
