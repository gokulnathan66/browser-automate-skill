#!/usr/bin/env node

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const cursorDir = path.join(os.homedir(), ".cursor");
const cursorConfigPath =
  process.env.BROWSER_AUTOMATE_CURSOR_MCP_CONFIG || path.join(cursorDir, "mcp.json");
const bridgeConfigPath = path.join(os.homedir(), ".browser-automate", "bridge.json");
const serverPath = path.join(root, "mcp-server", "server.mjs");

function loadExisting() {
  if (!fs.existsSync(cursorConfigPath)) return { mcpServers: {} };
  const raw = fs.readFileSync(cursorConfigPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed.mcpServers || typeof parsed.mcpServers !== "object") parsed.mcpServers = {};
  return parsed;
}

function main() {
  if (!fs.existsSync(bridgeConfigPath)) {
    throw new Error("Bridge config is missing. Run: npm run setup");
  }
  fs.mkdirSync(cursorDir, { recursive: true });
  const config = loadExisting();
  config.mcpServers["browser-automate"] = {
    command: process.execPath,
    args: [serverPath],
    env: {
      BROWSER_AUTOMATE_CONFIG: bridgeConfigPath
    }
  };

  if (fs.existsSync(cursorConfigPath)) {
    fs.copyFileSync(cursorConfigPath, `${cursorConfigPath}.browser-automate-backup`);
  }
  fs.writeFileSync(cursorConfigPath, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600
  });
  fs.chmodSync(cursorConfigPath, 0o600);
  console.log(`Configured browser-automate in ${cursorConfigPath}`);
  console.log("Restart Cursor after loading the Chrome extension.");
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
