import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ExtensionBridge } from "./extension-bridge.mjs";
import { loadConfig } from "./config.mjs";

const stateDirectory = path.join(os.homedir(), ".browser-automate");
const logPath = path.join(stateDirectory, "bridge.log");
const pidPath = path.join(stateDirectory, "bridge.pid");

function log(message) {
  fs.mkdirSync(stateDirectory, { recursive: true });
  fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`);
}

const config = loadConfig();
const bridge = new ExtensionBridge(config, {
  idleShutdownMs: 60_000,
  onIdle() {
    log("no MCP clients for 60s; shutting down");
    process.exit(0);
  }
});

try {
  await bridge.start();
} catch (error) {
  if (error?.code === "EADDRINUSE") {
    log(`bridge already listening on 127.0.0.1:${config.port}`);
    process.exit(0);
  }
  log(`bridge failed: ${error.message}`);
  process.exit(1);
}

fs.writeFileSync(pidPath, `${process.pid}\n`);
log(`bridge listening on 127.0.0.1:${config.port} pid=${process.pid}`);

function shutdown() {
  if (fs.existsSync(pidPath) && fs.readFileSync(pidPath, "utf8").trim() === String(process.pid)) {
    fs.rmSync(pidPath, { force: true });
  }
  bridge.close().finally(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
