try {
  importScripts("config.js");
} catch {
  // setup-extension.js creates config.js before the unpacked extension is loaded.
}

importScripts(
  ...["overlay-state", "overlay-page", "indicator", "guard", "keys", "debug", "session", "read", "act"].map(
    (name) => `lib/${name}.js`
  )
);

const CONFIG = globalThis.BROWSER_AUTOMATE_CONFIG || {};
const KEEPALIVE_ALARM = "browser-automate-keepalive";
const RECONNECT_ALARM = "browser-automate-reconnect";
const STOPPED_MESSAGE = "The person stopped the agent on this tab.";
let enabledTabs = new Set();
let socket = null;
let reconnectTimer = null;

const debugLog = BADebug.createDebugLog();
const session = BASession.createSession({
  browser: chrome,
  debugLog,
  assertAllowed: async (tabId) => {
    await requireEnabled(tabId);
    assertNotStopped(tabId);
  }
});
session.tabInfo = async (tabId) => {
  const { url, title } = await chrome.tabs.get(tabId);
  return { url, title };
};
const indicator = BAIndicator.createIndicator({ sendRaw: session.raw });
const reader = BARead.createReader(session);
const actor = BAActor.createActor({ session, reader, indicator });
const sessions = BAOverlayState.createSessions({
  onExpire: (tabId) => endTab(tabId).catch(() => {})
});

// Resolves once the stopped tabs are known and stale overlays are gone. Nothing may act
// on a page, or accept requests from the bridge, before then.
const startup = Promise.resolve()
  .then(() => restoreEnabledTabs())
  .then(() => indicator.endAll())
  .catch(console.error);

function assertNotStopped(tabId) {
  if (sessions.isStopped(tabId)) throw new Error(STOPPED_MESSAGE);
}

async function persistStoppedTabs() {
  await chrome.storage.session.set({ stoppedTabIds: sessions.stoppedIds() });
}

function endTab(tabId) {
  return indicator.end(tabId);
}

async function stopTab(tabId) {
  sessions.stop(tabId);
  await persistStoppedTabs();
  await setBadge(tabId, enabledTabs.has(tabId));
  await endTab(tabId);
}

// Only the person resumes a tab: this is reachable from the extension icon, never a tool.
async function resumeTab(tabId) {
  sessions.resume(tabId);
  await persistStoppedTabs();
  await setBadge(tabId, true);
}

function configured() {
  return (
    Number.isInteger(CONFIG.port) &&
    CONFIG.port > 0 &&
    CONFIG.port < 65536 &&
    typeof CONFIG.token === "string" &&
    CONFIG.token.length >= 32
  );
}

async function restoreEnabledTabs() {
  const { stoppedTabIds = [] } = await chrome.storage.session.get("stoppedTabIds");
  stoppedTabIds.forEach((tabId) => sessions.stop(tabId));
  const tabs = await chrome.tabs.query({});
  enabledTabs = new Set(tabs.filter(isHttpTab).map((tab) => tab.id));
  await persistEnabledTabs();
  await refreshAllBadges();
}

async function persistEnabledTabs() {
  await chrome.storage.session.set({ enabledTabIds: [...enabledTabs] });
}

async function setBadge(tabId, enabled) {
  const stopped = sessions.isStopped(tabId);
  const text = stopped ? "STOP" : enabled ? "ON" : "";
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: stopped ? "#B42318" : "#167D46" });
  await chrome.action.setTitle({
    tabId,
    title: enabled
      ? "Browser Automate can control this tab"
      : "Browser Automate controls http and https tabs only"
  });
}

async function refreshAllBadges() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((tab) => setBadge(tab.id, enabledTabs.has(tab.id))));
}

function isHttpTab(tab) {
  return Boolean(tab?.id && tab.url && /^https?:\/\//i.test(tab.url));
}

async function requireEnabled(tabId) {
  if (!Number.isInteger(tabId)) throw new Error("Missing tab id.");
  if (enabledTabs.has(tabId)) return;
  const tab = await chrome.tabs.get(tabId);
  if (!isHttpTab(tab)) {
    throw new Error("Only http and https pages can be controlled.");
  }
  enabledTabs.add(tabId);
  await persistEnabledTabs();
  await setBadge(tabId, true);
}

function assertHttpUrl(url) {
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Only http and https pages can be controlled.");
  }
}

async function toggleTab(tab) {
  if (!isHttpTab(tab)) return;
  enabledTabs.add(tab.id);
  await persistEnabledTabs();
  // The icon is the person's own control: it stops a tab being worked on, and resumes a stopped one.
  if (sessions.isActive(tab.id)) await stopTab(tab.id);
  else await resumeTab(tab.id);
}

async function listTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs
    .filter((tab) => tab.id && tab.url && /^https?:\/\//i.test(tab.url))
    .map((tab) => ({
      id: tab.id,
      title: tab.title || "",
      url: tab.url,
      active: Boolean(tab.active),
      enabled: enabledTabs.has(tab.id)
    }));
}


async function agentTabs() {
  const { agentTabIds = [] } = await chrome.storage.session.get("agentTabIds");
  return agentTabIds;
}

async function openTab({ url }) {
  assertHttpUrl(url);
  const tab = await chrome.tabs.create({ url, active: true });
  await chrome.storage.session.set({ agentTabIds: [...(await agentTabs()), tab.id] });
  return { tabId: tab.id, url };
}

async function closeTab(tabId, confirmed) {
  // Closing a tab the person opened can lose their work.
  if (!(await agentTabs()).includes(tabId) && !confirmed) {
    return { requiresConfirmation: true, reason: "This tab was opened by the person, not the agent." };
  }
  await chrome.tabs.remove(tabId);
  return { closed: tabId };
}

async function switchTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { tabId };
}

async function resize(tabId, width, height) {
  const { windowId } = await chrome.tabs.get(tabId);
  await chrome.windows.update(windowId, { state: "normal", width, height });
  return { width, height };
}

async function navigate(tabId, url) {
  assertHttpUrl(url);
  await chrome.tabs.update(tabId, { url });
  return { tabId, url };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function wait(tabId, { ms = 1000, text }) {
  const deadline = Date.now() + Math.min(ms, 10_000);
  if (!text) {
    await pause(deadline - Date.now());
    return { waited: ms };
  }
  while (Date.now() < deadline) {
    assertNotStopped(tabId);
    if ((await reader.text(tabId, 0, Infinity)).text.includes(text)) return { found: text };
    await pause(250);
  }
  throw new Error(`"${text}" did not appear.`);
}

async function runJavascript(tabId, code) {
  const { allowJavascript } = await chrome.storage.local.get("allowJavascript");
  if (!allowJavascript) {
    throw new Error("Running JavaScript is off. Only the person can turn it on, in the extension's options.");
  }
  const { result, exceptionDetails } = await session.send(tabId, "Runtime.evaluate", {
    expression: code,
    returnByValue: true,
    awaitPromise: true,
    replMode: true
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return { value: result.value ?? result.description ?? null };
}

// Logs are collected from the moment the debugger attaches.
async function logs(kind, tabId, filter) {
  await session.attach(tabId);
  return { [kind]: debugLog[kind](tabId, filter) };
}

const ACTIONS = {
  status: () => ({ configured: configured(), connected: socket?.readyState === WebSocket.OPEN }),
  list_tabs: () => listTabs(),
  snapshot: ({ tabId }) => reader.snapshot(tabId),
  get_text: ({ tabId, offset }) => reader.text(tabId, offset),
  find: ({ tabId, query }) => reader.find(tabId, query),
  click: (p) => actor.click(p.tabId, p),
  hover: (p) => actor.hover(p.tabId, p),
  drag: (p) => actor.drag(p.tabId, p),
  fill: (p) => actor.fill(p.tabId, p.ref, p.value),
  type: (p) => actor.type(p.tabId, p.ref, p.text),
  select: (p) => actor.select(p.tabId, p.ref, p.value),
  press: (p) => actor.press(p.tabId, p),
  upload: (p) => actor.upload(p.tabId, p.ref, p.files),
  scroll: (p) => actor.scroll(p.tabId, p),
  screenshot: (p) => actor.screenshot(p.tabId),
  zoom: (p) => actor.zoom(p.tabId, p),
  frame: (p) => actor.frame(p.tabId),
  navigate: (p) => navigate(p.tabId, p.url),
  wait: (p) => wait(p.tabId, p),
  tab_open: (p) => openTab(p),
  tab_close: (p) => closeTab(p.tabId, p.confirmed),
  tab_switch: (p) => switchTab(p.tabId),
  resize: (p) => resize(p.tabId, p.width, p.height),
  dialog: (p) => {
    if (p.accept && !p.confirmed) {
      return { requiresConfirmation: true, reason: "Accepting a dialog needs the person's confirmation." };
    }
    return session.closeDialog(p.tabId, Boolean(p.accept), p.promptText);
  },
  console: (p) => logs("console", p.tabId, p.filter),
  network: (p) => logs("network", p.tabId, p.filter),
  javascript: (p) => runJavascript(p.tabId, p.code)
};

async function perform(action, params) {
  if (!Object.hasOwn(ACTIONS, action)) throw new Error(`Unknown action: ${action}`);
  try {
    return await ACTIONS[action](params);
  } catch (error) {
    if (error.dialog) return { dialog: error.dialog, note: error.message };
    throw error;
  }
}

// Wraps each visible action in the on-page feedback and honours Stop.
async function dispatch(action, params = {}) {
  await startup; // stopped tabs must be known before anything touches a page
  const { tabId } = params;
  if (!Number.isInteger(tabId)) return perform(action, params);
  await requireEnabled(tabId);
  assertNotStopped(tabId);
  const label = BAOverlayState.labelFor(action, params);
  if (!label) return perform(action, params);
  sessions.begin(tabId);
  try {
    await indicator.begin(tabId, label);
    assertNotStopped(tabId);
    return await perform(action, params);
  } finally {
    sessions.finish(tabId);
  }
}

// Each Chrome profile has its own storage, so this id survives worker restarts and differs per profile.
async function identity() {
  const { instanceId, profileLabel = "" } = await chrome.storage.local.get(["instanceId", "profileLabel"]);
  const id = instanceId || crypto.randomUUID();
  if (!instanceId) await chrome.storage.local.set({ instanceId: id });
  return { instanceId: id, label: profileLabel };
}

function connect() {
  if (!configured() || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
  clearTimeout(reconnectTimer);
  const ws = new WebSocket(`ws://127.0.0.1:${CONFIG.port}`);
  socket = ws;
  ws.addEventListener("open", async () => {
    const profile = await identity();
    ws.send(
      JSON.stringify({
        type: "hello",
        token: CONFIG.token,
        ...profile,
        client: { name: "browser-automate-extension", version: "0.1.0" }
      })
    );
  });
  ws.addEventListener("message", async (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
      if (message.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", at: Date.now() }));
        return;
      }
      if (message.type !== "request" || !message.id) return;
      const result = await dispatch(message.action, message.params);
      ws.send(JSON.stringify({ type: "response", id: message.id, ok: true, result }));
    } catch (error) {
      if (message?.id && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "response",
            id: message.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          })
        );
      }
    }
  });
  ws.addEventListener("close", scheduleReconnect);
  ws.addEventListener("error", () => ws.close());
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => startup.then(connect), 1500);
}

chrome.action.onClicked.addListener((tab) => {
  toggleTab(tab).catch((error) => console.error(error));
});

chrome.tabs.onCreated.addListener((tab) => {
  if (!isHttpTab(tab)) return;
  enabledTabs.add(tab.id);
  persistEnabledTabs()
    .then(() => setBadge(tab.id, true))
    .catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // A new document has no overlay; put it back while the session is live.
  if (changeInfo.status === "complete" && sessions.isActive(tabId)) {
    indicator.redraw(tabId).catch(() => {});
  }
  if (!isHttpTab(tab) || enabledTabs.has(tabId)) return;
  enabledTabs.add(tabId);
  persistEnabledTabs()
    .then(() => setBadge(tabId, true))
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enabledTabs.delete(tabId);
  session.forget(tabId);
  reader.forget(tabId);
  debugLog.forget(tabId);
  sessions.forget(tabId);
  indicator.forget(tabId);
  persistStoppedTabs().catch(() => {});
  persistEnabledTabs().catch(() => {});
});

session.onEvent((tabId, method, params) => {
  if (method === "detached") indicator.forget(tabId);
  // Refs name elements of the old document; a new one must be read again.
  if (method === "mainNavigated") reader.forget(tabId);
  if (method === "Runtime.bindingCalled" && params.name === indicator.stopBindingName) {
    stopTab(tabId).catch((error) => console.error(error));
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "keepalive", at: Date.now() }));
  }
  if (alarm.name === RECONNECT_ALARM && socket?.readyState !== WebSocket.OPEN) startup.then(connect);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
});

// A new label only reaches the bridge in a new hello.
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.profileLabel) socket?.close();
});

startup.then(connect).catch(console.error);
