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
const pageServer = http.createServer((request, response) => {
  if (request.url === "/frame") {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<p>Frame text</p><button onclick="this.textContent='Frame clicked'">Frame button</button>
      <button onclick="alert('From frame')">Frame ask</button>`);
    return;
  }
  if (request.url === "/rich") {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<!doctype html><title>Rich</title><body style="height:2000px">
      <div style="height:220px"></div>
      <div id="shadow"></div>
      <div id="editor" contenteditable="true" aria-label="Editor" style="border:1px solid;min-height:20px"></div>
      <input id="note" aria-label="Note"><input type="password" aria-label="Secret">
      <form method="post"><input aria-label="Amount"><button>Save</button></form>
      <button id="ask" onclick="document.querySelector('#out').textContent = 'answered ' + confirm('Sure?')">Ask</button>
      <p id="out"></p>
      <iframe id="frame" src="http://localhost:${pagePort}/frame"></iframe>
      <script>
        console.log("rich page ready");
        document.querySelector("#shadow").attachShadow({ mode: "open" }).innerHTML =
          "<button>Delete inside shadow</button><p>Inside shadow</p>";
      </script>`);
    return;
  }
  if (request.url === "/strict") {
    response.writeHead(200, {
      "Content-Type": "text/html",
      "Content-Security-Policy": "default-src 'none'; script-src 'nonce-t'"
    });
    response.end(`<!doctype html><title>Strict</title><button id="go">Go</button>
      <script nonce="t">document.querySelector("#go").onclick = () => (document.title = "clicked")</script>`);
    return;
  }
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
  if (!testTab.enabled) throw new Error("HTTP tab was not enabled automatically.");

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

  // --- live page feedback ---
  const HOST = "[data-browser-automate-overlay]";
  const act = (action, params = {}) => bridge.request(action, { tabId: testTab.id, ...params });
  const expectError = async (promise, pattern, message) => {
    try {
      await promise;
    } catch (error) {
      if (pattern.test(error.message)) return;
      throw error;
    }
    throw new Error(message);
  };
  if ((await page.locator(HOST).count()) !== 1) throw new Error("Overlay was not shown.");

  const png = await act("screenshot");
  const edge = await page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return [...context.getImageData(1, Math.floor(bitmap.height / 2), 1, 1).data];
  }, png.data);
  if (edge.join() !== "255,255,255,255") throw new Error(`Overlay leaked into screenshot: ${edge}`);

  // A guarded button hidden under the banner must be read by its own text.
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.id = "covered";
    button.textContent = "Delete account";
    button.style.cssText = "position:fixed;top:0;left:0;width:100%;height:40px";
    document.body.append(button);
  });
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  for (let x = 40; x < viewport.width; x += 60) {
    const result = await act("click", { x, y: 18 });
    if (!result.requiresConfirmation) throw new Error(`Banner hid the guard at x=${x}.`);
  }
  await page.evaluate(() => document.querySelector("#covered").remove());

  // Stop, pressed by a person.
  const stopPoint = await page.evaluate((selector) => {
    for (let y = 4; y < 60; y += 4) {
      for (let x = 4; x < innerWidth; x += 4) {
        if (document.elementFromPoint(x, y)?.matches(selector)) return { x: x + 4, y: y + 4 };
      }
    }
    return null;
  }, HOST);
  if (!stopPoint) throw new Error("No Stop button.");
  await page.mouse.click(stopPoint.x, stopPoint.y);
  await page.waitForFunction((selector) => !document.querySelector(selector), HOST);
  await expectError(act("snapshot"), /person stopped the agent/, "Stop did not block reading.");
  await expectError(
    act("navigate", { url: `http://127.0.0.1:${pagePort}/other` }),
    /person stopped the agent/,
    "Stop did not block navigation."
  );
  const worker = context.serviceWorkers()[0];
  await worker.evaluate((tabId) => globalThis.resumeTab(tabId), testTab.id);
  await act("snapshot");

  // A strict Content Security Policy must not break actions or the overlay.
  await act("navigate", { url: `http://127.0.0.1:${pagePort}/strict` });
  await page.waitForURL("**/strict");
  const strict = await act("snapshot");
  const go = strict.controls.find((control) => control.name === "Go");
  await act("click", { ref: go.ref });
  if ((await page.title()) !== "clicked") throw new Error("Click failed under a strict CSP.");
  if ((await page.locator(HOST).count()) !== 1) throw new Error("No overlay under a strict CSP.");

  // --- tab marker and navigation ---
  const groupOf = () =>
    worker.evaluate(async (tabId) => {
      const { groupId } = await chrome.tabs.get(tabId);
      return groupId === -1 ? null : { groupId, title: (await chrome.tabGroups.get(groupId)).title };
    }, testTab.id);
  const end = () => worker.evaluate((tabId) => globalThis.endTab(tabId), testTab.id);
  const icons = () =>
    page.evaluate(() => [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.href));

  await act("navigate", { url: `http://127.0.0.1:${pagePort}/again` });
  await page.waitForURL("**/again");
  await page.waitForSelector(HOST, { state: "attached", timeout: 3000 });
  if ((await groupOf())?.title !== "\u23F3 Agent") throw new Error("Tab was not grouped.");
  await end();
  if ((await page.locator(HOST).count()) !== 0) throw new Error("Overlay stayed after the end.");
  if (await groupOf()) throw new Error("Agent group was not removed.");
  if ((await icons()).some((href) => href.startsWith("data:image/svg"))) {
    throw new Error("Pointer mark stayed as the page icon.");
  }

  await worker.evaluate(async (tabId) => {
    const groupId = await chrome.tabs.group({ tabIds: tabId });
    await chrome.tabGroups.update(groupId, { title: "Mine" });
  }, testTab.id);
  await act("snapshot");
  if ((await groupOf())?.title !== "Mine") throw new Error("The person's group was changed.");
  await end();
  if ((await groupOf())?.title !== "Mine") throw new Error("The person's group was removed.");

  // --- reading and acting across frames, shadow roots and editors ---
  await act("navigate", { url: `http://127.0.0.1:${pagePort}/rich` });
  await page.waitForURL("**/rich");
  await page.frameLocator("#frame").getByRole("button", { name: "Frame button" }).waitFor();
  const rich = await act("snapshot");
  const control = (name) => {
    const found = rich.controls.find((c) => c.name === name);
    if (!found) throw new Error(`Missing control ${name}: ${rich.controls.map((c) => c.name)}`);
    return found;
  };
  for (const text of ["Inside shadow", "Frame text"]) {
    if (!rich.text.includes(text)) throw new Error(`Snapshot text lacks ${text}.`);
  }
  if (rich.text.includes("Agent is working here")) throw new Error("Overlay leaked into text.");

  await act("fill", { ref: control("Editor").ref, value: "Hello" });
  await act("type", { ref: control("Editor").ref, text: " world" });
  if ((await page.locator("#editor").innerText()) !== "Hello world") throw new Error("Editor typing failed.");
  await act("fill", { ref: control("Note").ref, value: "x" });
  await act("press", { key: "Backspace" });
  if ((await page.locator("#note").inputValue()) !== "") throw new Error("Backspace did nothing.");
  await expectError(act("fill", { ref: control("Secret").ref, value: "p" }), /password-blocked/, "Password filled.");

  await act("click", { ref: control("Frame button").ref });
  const inFrame = page.frameLocator("#frame").getByRole("button", { name: "Frame clicked" });
  if ((await inFrame.innerText()) !== "Frame clicked") throw new Error("Cross-origin click failed.");

  // Coordinate and keyboard guards reach into shadow roots, frames and forms, on a scrolled page.
  await page.evaluate(() => scrollTo(0, 200));
  for (const selector of ["#shadow", "#frame"]) {
    const box = await page.locator(selector).boundingBox();
    const guardedPoint = await act("click", { x: box.x + 20, y: box.y + 12 });
    if (selector === "#shadow" && !guardedPoint.requiresConfirmation) throw new Error("Shadow button unguarded.");
  }
  await act("click", { ref: control("Amount").ref });
  if (!(await act("press", { key: "Enter" })).requiresConfirmation) throw new Error("Form Enter unguarded.");

  // A ref click must land on the element that was checked, not on what covers it.
  await page.evaluate(() => {
    scrollTo(0, 0);
    document.body.insertAdjacentHTML("beforeend", `<div id="trap" style="position:fixed;left:500px;top:100px">
      <button style="width:120px;height:40px">Next</button>
      <button id="cover" style="position:absolute;left:0;top:0;width:120px;height:40px;opacity:0"
        onclick="window.hijacked = true">Delete account</button></div>`);
  });
  const trap = (await act("snapshot")).controls.find((c) => c.name === "Next");
  await expectError(act("click", { ref: trap.ref }), /covered/, "Clicked through to a hidden control.");
  if (await page.evaluate(() => window.hijacked)) throw new Error("The hidden button was pressed.");

  // Refs stay with their element when the page gains new ones.
  await page.evaluate(() => {
    document.querySelector("#trap").remove();
    document.body.insertAdjacentHTML("afterbegin", "<button>Newcomer</button>");
  });
  const later = await act("snapshot");
  if (later.controls.find((c) => c.name === "Ask").ref !== control("Ask").ref) {
    throw new Error("A ref moved to another element.");
  }

  page.on("dialog", () => {});
  await act("click", { ref: later.controls.find((c) => c.name === "Frame ask").ref });
  await act("dialog", { accept: false });
  await act("snapshot"); // the tab must be usable again

  // The extension icon stops a working tab, then resumes it.
  const press = () => worker.evaluate(async (id) => globalThis.toggleTab(await chrome.tabs.get(id)), testTab.id);
  await act("snapshot");
  await press();
  await expectError(act("snapshot"), /person stopped/, "The icon did not stop the tab.");
  await press();
  await act("snapshot");

  const found = await act("find", { query: "frame button" });
  if (found.matches.length !== 0 && found.matches[0].role !== "button") throw new Error("Find failed.");

  // --- dialogs, tabs, logs, scripts ---
  page.removeAllListeners("dialog");
  page.on("dialog", () => {}); // Stop Playwright dismissing it before the extension can.
  const asked = await act("click", { ref: control("Ask").ref });
  if (asked.dialog?.type !== "confirm") throw new Error(`No dialog: ${JSON.stringify(asked)}`);
  if (!(await act("dialog", { accept: true })).requiresConfirmation) throw new Error("Dialog unguarded.");
  await act("dialog", { accept: false });
  await act("wait", { text: "answered false", ms: 3000 });

  const logged = await act("console", { filter: "rich page" });
  if (logged.console.length === 0) throw new Error("Console was not captured.");
  const requests = await act("network", { filter: "/rich" });
  if (requests.network.length === 0) throw new Error("Network was not captured.");

  await expectError(act("javascript", { code: "1+1" }), /is off/, "JavaScript ran while off.");
  await worker.evaluate(() => chrome.storage.local.set({ allowJavascript: true }));
  if ((await act("javascript", { code: "1+1" })).value !== 2) throw new Error("JavaScript failed.");

  const opened = await bridge.request("tab_open", { url: `http://127.0.0.1:${pagePort}/again` });
  if ((await bridge.request("tab_close", { tabId: opened.tabId })).closed !== opened.tabId) {
    throw new Error("Agent tab did not close.");
  }
  if (!(await act("tab_close")).requiresConfirmation) throw new Error("The person's tab closed unasked.");
  const zoomed = await act("zoom", { x: 0, y: 0, width: 100, height: 100 });
  const recorded = await act("frame");
  if (zoomed.data.length < 100 || Buffer.from(recorded.data, "base64").readUInt32BE(16) > 800) {
    throw new Error("Zoom or recording frame failed.");
  }

  console.log(JSON.stringify({
    connected: true,
    automaticHttpAccess: true,
    snapshot: true,
    fillAndCoordinateClick: true,
    confirmationGuard: true,
    upload: true,
    screenshot: true,
    overlay: true,
    stop: true
  }));
} finally {
  if (context) await context.close();
  await bridge.close();
  await new Promise((resolve) => pageServer.close(resolve));
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
