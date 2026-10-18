#!/usr/bin/env node

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const stateDir = path.join(os.homedir(), ".browser-automate");
const bridgeConfigPath = path.join(stateDir, "bridge.json");
const extensionConfigPath = path.join(root, "extension", "config.js");
const rotate = process.argv.includes("--rotate");

function availablePort(start = 32145) {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      const server = net.createServer();
      server.unref();
      server.once("error", (error) => {
        if (error.code === "EADDRINUSE" && port < start + 100) tryPort(port + 1);
        else reject(error);
      });
      server.listen(port, "127.0.0.1", () => {
        const selected = server.address().port;
        server.close(() => resolve(selected));
      });
    };
    tryPort(start);
  });
}

async function main() {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  let previous = {};
  if (fs.existsSync(bridgeConfigPath)) {
    try {
      previous = JSON.parse(fs.readFileSync(bridgeConfigPath, "utf8"));
    } catch {
      throw new Error(`Invalid JSON in ${bridgeConfigPath}`);
    }
  }

  const port =
    !rotate && Number.isInteger(previous.port) ? previous.port : await availablePort();
  const token =
    !rotate && typeof previous.token === "string" && previous.token.length >= 32
      ? previous.token
      : crypto.randomBytes(32).toString("hex");
  const config = {
    port,
    token,
    extensionId: typeof previous.extensionId === "string" ? previous.extensionId : ""
  };

  fs.writeFileSync(bridgeConfigPath, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600
  });
  fs.chmodSync(bridgeConfigPath, 0o600);
  fs.writeFileSync(
    extensionConfigPath,
    `globalThis.BROWSER_AUTOMATE_CONFIG = ${JSON.stringify({ port, token }, null, 2)};\n`,
    { mode: 0o600 }
  );

  console.log(`Bridge config: ${bridgeConfigPath}`);
  console.log(`Chrome extension: ${path.join(root, "extension")}`);
  console.log(`Loopback port: ${port}`);
  console.log("Pairing token generated and kept out of git.");
  console.log("Next: open chrome://extensions, enable Developer mode, and Load unpacked.");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
