#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { ExtensionBridge } from "../bridge/extension-bridge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "browser-automate-extension-"));
const extensionPath = path.join(tempRoot, "extension");
const profilePath = path.join(tempRoot, "profile");
const uploadPath = path.join(tempRoot, "upload.txt");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const port = await freePort();
const pagePort = await freePort();
const token = crypto.randomBytes(32).toString("hex");
fs.cpSync(path.join(root, "extension"), extensionPath, { recursive: true });
fs.writeFileSync(
  path.join(extensionPath, "config.js"),
  `globalThis.BROWSER_AUTOMATE_CONFIG = ${JSON.stringify({ port, token })};\n`
);
fs.writeFileSync(uploadPath, "browser automate smoke test\n");

const bridge = new ExtensionBridge(
  { port, token, extensionId: "", configPath: "smoke-test" },
  { requestTimeoutMs: 5000 }
);
const pageServer = http.createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end(`<!doctype html>
    <title>Browser Automate Smoke</title>
    <input aria-label="Display name" id="name">
    <input aria-label="Attachment" id="attachment" type="file">
    <button id="update" onclick="document.querySelector('#result').textContent = document.querySelector('#name').value">Update preview</button>
    <button id="submit" type="submit">Submit form</button>
    <div id="result"></div>`);
});
let context;

try {
  await bridge.start();
  await new Promise((resolve) => pageServer.listen(pagePort, "127.0.0.1", resolve));
  context = await chromium.launchPersistentContext(profilePath, {
    channel: "chromium",
    headless: false,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  });
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(`http://127.0.0.1:${pagePort}`);

  const deadline = Date.now() + 12_000;
  while (!bridge.connected() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!bridge.connected()) throw new Error("Extension did not connect to the bridge.");

  const tabs = await bridge.request("list_tabs");
  const testTab = tabs.find((tab) => tab.url.startsWith(`http://127.0.0.1:${pagePort}`));
  if (!testTab) throw new Error("Test tab was not returned by the extension.");
  if (testTab.enabled) throw new Error("A tab was enabled without a user toolbar click.");

  const [worker] = context.serviceWorkers();
  if (!worker) throw new Error("Extension service worker is missing.");
  await worker.evaluate(async (tabId) => {
    const tab = await chrome.tabs.get(tabId);
    await toggleTab(tab);
  }, testTab.id);

  const enabledTabs = await bridge.request("list_tabs");
  if (!enabledTabs.find((tab) => tab.id === testTab.id)?.enabled) {
    throw new Error("Tab opt-in did not persist.");
  }

  let snapshot = await bridge.request("snapshot", { tabId: testTab.id });
  const nameInput = snapshot.controls.find((control) => control.name === "Display name");
  const uploadInput = snapshot.controls.find((control) => control.name === "Attachment");
  const updateButton = snapshot.controls.find((control) => control.name === "Update preview");
  const submitButton = snapshot.controls.find(
    (control) => control.name === "Submit form"
  );
  if (!nameInput || !uploadInput || !updateButton || !submitButton) {
    throw new Error("Snapshot did not return expected controls.");
  }

  await bridge.request("fill", {
    tabId: testTab.id,
    ref: nameInput.ref,
    value: "Ada"
  });
  await bridge.request("click", {
    tabId: testTab.id,
    x: updateButton.bounds.x + updateButton.bounds.width / 2,
    y: updateButton.bounds.y + updateButton.bounds.height / 2
  });
  if ((await page.locator("#result").textContent()) !== "Ada") {
    throw new Error("Fill/click flow failed.");
  }

  const guarded = await bridge.request("click", {
    tabId: testTab.id,
    x: submitButton.bounds.x + submitButton.bounds.width / 2,
    y: submitButton.bounds.y + submitButton.bounds.height / 2
  });
  if (!guarded.requiresConfirmation) {
    throw new Error("Submit action was not guarded.");
  }

  await bridge.request("upload", {
    tabId: testTab.id,
    ref: uploadInput.ref,
    files: [uploadPath]
  });
  const uploaded = await page.locator("#attachment").evaluate((element) => element.files[0]?.name);
  if (uploaded !== "upload.txt") throw new Error("File upload failed.");

  snapshot = await bridge.request("snapshot", { tabId: testTab.id });
  const image = await bridge.request("screenshot", { tabId: testTab.id });
  if (
    !snapshot.text.includes("Submit form") ||
    image.data.length < 100 ||
    image.viewport.width < 1 ||
    image.viewport.height < 1
  ) {
    throw new Error("Snapshot or screenshot failed.");
  }

  console.log(JSON.stringify({
    connected: true,
    optInRequired: true,
    snapshot: true,
    fillAndCoordinateClick: true,
    confirmationGuard: true,
    upload: true,
    screenshot: true
  }));
} finally {
  if (context) await context.close();
  await bridge.close();
  await new Promise((resolve) => pageServer.close(resolve));
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
