import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_CONFIG_PATH = path.join(
  os.homedir(),
  ".browser-automate",
  "bridge.json"
);

export function loadConfig(configPath = process.env.BROWSER_AUTOMATE_CONFIG || DEFAULT_CONFIG_PATH) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Browser Automate is not configured at ${configPath}. Run: npm run setup`,
      { cause: error }
    );
  }

  if (!Number.isInteger(parsed.port) || parsed.port <= 0 || parsed.port >= 65536) {
    throw new Error("Browser Automate config has an invalid port.");
  }
  if (typeof parsed.token !== "string" || parsed.token.length < 32) {
    throw new Error("Browser Automate config has an invalid pairing token.");
  }

  return {
    port: parsed.port,
    token: parsed.token,
    extensionId: typeof parsed.extensionId === "string" ? parsed.extensionId : "",
    configPath
  };
}
