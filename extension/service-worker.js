/* global BROWSER_AUTOMATE_CONFIG */

try {
  importScripts("config.js");
} catch {
  // setup-extension.js creates config.js before the unpacked extension is loaded.
}

importScripts("lib/overlay-state.js", "lib/overlay-page.js", "lib/indicator.js");

const CONFIG = globalThis.BROWSER_AUTOMATE_CONFIG || {};
const DEBUGGER_VERSION = "1.3";
const REF_ATTRIBUTE = "data-browser-automate-ref";
const KEEPALIVE_ALARM = "browser-automate-keepalive";
const RECONNECT_ALARM = "browser-automate-reconnect";
const attachedTabs = new Set();
let enabledTabs = new Set();
let socket = null;
let reconnectTimer = null;

const STOPPED_MESSAGE = "The person stopped the agent on this tab.";
const indicator = BAIndicator.createIndicator({
  sendRaw: async (tabId, method, params = {}) => {
    await attach(tabId);
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }
});
const sessions = BAOverlayState.createSessions({
  onExpire: (tabId) => endTab(tabId).catch(() => {})
});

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

const DANGEROUS_CLICK =
  /\b(apply|submit|publish|send|pay|purchase|buy|delete|remove|sign out|log out|change password|confirm order)\b/i;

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

async function attach(tabId) {
  if (attachedTabs.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION);
  attachedTabs.add(tabId);
}

async function detach(tabId) {
  if (!attachedTabs.has(tabId)) return;
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // The target may already be gone.
  }
  attachedTabs.delete(tabId);
}

async function sendCommand(tabId, method, params = {}) {
  await requireEnabled(tabId);
  assertNotStopped(tabId);
  await attach(tabId);
  return chrome.debugger.sendCommand({ tabId }, method, params);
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
  await resumeTab(tab.id);
}

function snapshotExpression() {
  return `(() => {
    const attr = ${JSON.stringify(REF_ATTRIBUTE)};
    document.querySelectorAll('[' + attr + ']').forEach((el) => el.removeAttribute(attr));
    const candidates = Array.from(document.querySelectorAll(
      'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="radio"],[role="tab"],[contenteditable="true"]'
    ));
    const controls = [];
    let index = 0;
    for (const el of candidates) {
      if (controls.length >= 250) break;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.visibility === 'hidden' || style.display === 'none' || rect.width === 0 || rect.height === 0) continue;
      const ref = 'e' + (++index);
      el.setAttribute(attr, ref);
      const type = (el.getAttribute('type') || '').toLowerCase();
      const isSecret = type === 'password';
      const label = el.getAttribute('aria-label')
        || (el.labels && el.labels[0] && el.labels[0].innerText)
        || el.getAttribute('placeholder')
        || el.getAttribute('title')
        || el.innerText
        || el.getAttribute('name')
        || '';
      controls.push({
        ref,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || '',
        type,
        name: String(label).trim().replace(/\\s+/g, ' ').slice(0, 180),
        value: isSecret ? '[redacted]' : String(el.value || '').slice(0, 300),
        checked: 'checked' in el ? Boolean(el.checked) : undefined,
        disabled: Boolean(el.disabled),
        href: el.href ? String(el.href).slice(0, 500) : '',
        bounds: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      });
    }
    return {
      url: location.href,
      title: document.title,
      text: String(document.body ? document.body.innerText : '').slice(0, 16000),
      controls
    };
  })()`;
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

async function snapshot(tabId) {
  const result = await sendCommand(tabId, "Runtime.evaluate", {
    expression: snapshotExpression(),
    returnByValue: true,
    awaitPromise: true
  });
  return result.result.value;
}

async function elementInfo(tabId, ref) {
  const expression = `(() => {
    const el = document.querySelector('[${REF_ATTRIBUTE}=' + CSS.escape(${JSON.stringify(ref)}) + ']');
    if (!el) return null;
    el.scrollIntoView({block: 'center', inline: 'center'});
    const rect = el.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      text: String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 200),
      type: String(el.getAttribute('type') || '').toLowerCase(),
      tag: el.tagName.toLowerCase()
    };
  })()`;
  const result = await sendCommand(tabId, "Runtime.evaluate", {
    expression,
    returnByValue: true
  });
  if (!result.result.value) throw new Error(`Element ${ref} is stale; take a new snapshot.`);
  return result.result.value;
}

async function pointInfo(tabId, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    throw new Error("Coordinate clicks require non-negative finite x and y values.");
  }
  const expression = `(() => {
    const x = ${Number(x)};
    const y = ${Number(y)};
    if (x > innerWidth || y > innerHeight) return {error: 'outside-viewport', width: innerWidth, height: innerHeight};
    const el = document.elementFromPoint(x, y);
    if (!el) return {error: 'no-element'};
    return {
      x,
      y,
      text: String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().slice(0, 200),
      type: String(el.getAttribute('type') || '').toLowerCase(),
      tag: el.tagName.toLowerCase()
    };
  })()`;
  const result = await sendCommand(tabId, "Runtime.evaluate", {
    expression,
    returnByValue: true
  });
  const info = result.result.value;
  if (info?.error === "outside-viewport") {
    throw new Error(`Coordinates are outside the ${info.width}x${info.height} CSS-pixel viewport.`);
  }
  if (info?.error) throw new Error(`No clickable element at (${x}, ${y}).`);
  return info;
}

async function click(tabId, { ref, x, y, confirmed = false }) {
  if (!ref && (!Number.isFinite(x) || !Number.isFinite(y))) {
    throw new Error("Click requires either an element ref or both x and y coordinates.");
  }
  // The banner must not stand between the guard, or the mouse, and the page.
  await indicator.passThrough(tabId, true);
  try {
    const info = ref ? await elementInfo(tabId, ref) : await pointInfo(tabId, x, y);
    await indicator.pointTo(tabId, info.x, info.y);
    if ((info.type === "submit" || DANGEROUS_CLICK.test(info.text)) && !confirmed) {
      return {
        requiresConfirmation: true,
        reason: `Potentially irreversible action: ${info.text || info.type || "submit"}`
      };
    }
    for (const type of ["mousePressed", "mouseReleased"]) {
      await sendCommand(tabId, "Input.dispatchMouseEvent", {
        type,
        x: info.x,
        y: info.y,
        button: "left",
        clickCount: 1
      });
    }
    await indicator.click(tabId);
    return ref ? { clicked: ref } : { clicked: { x: info.x, y: info.y } };
  } finally {
    await indicator.passThrough(tabId, false);
  }
}

// Moving the pointer is cosmetic, so a missing element is left for the action to report.
async function pointAt(tabId, ref) {
  try {
    const info = await elementInfo(tabId, ref);
    if (info.x || info.y) await indicator.pointTo(tabId, info.x, info.y);
  } catch {
    // Ignored on purpose.
  }
}

function valueExpression(ref, value, append = false) {
  return `(() => {
    const el = document.querySelector('[${REF_ATTRIBUTE}=' + CSS.escape(${JSON.stringify(ref)}) + ']');
    if (!el) return {error: 'stale'};
    if ((el.getAttribute('type') || '').toLowerCase() === 'password') return {error: 'password-blocked'};
    el.focus();
    const next = ${append ? "String(el.value || '') +" : ""} ${JSON.stringify(value)};
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, next); else el.value = next;
    el.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: ${JSON.stringify(value)}}));
    el.dispatchEvent(new Event('change', {bubbles: true}));
    return {value: el.value};
  })()`;
}

async function setValue(tabId, ref, value, append = false) {
  await pointAt(tabId, ref);
  const result = await sendCommand(tabId, "Runtime.evaluate", {
    expression: valueExpression(ref, value, append),
    returnByValue: true
  });
  const output = result.result.value;
  if (output?.error === "stale") throw new Error(`Element ${ref} is stale; take a new snapshot.`);
  if (output?.error === "password-blocked") {
    throw new Error("Password fields are intentionally blocked.");
  }
  return output;
}

async function selectOption(tabId, ref, value) {
  await pointAt(tabId, ref);
  const expression = `(() => {
    const el = document.querySelector('[${REF_ATTRIBUTE}=' + CSS.escape(${JSON.stringify(ref)}) + ']');
    if (!el) return {error: 'stale'};
    if (el.tagName !== 'SELECT') return {error: 'not-select'};
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', {bubbles: true}));
    el.dispatchEvent(new Event('change', {bubbles: true}));
    return {value: el.value};
  })()`;
  const result = await sendCommand(tabId, "Runtime.evaluate", {
    expression,
    returnByValue: true
  });
  const output = result.result.value;
  if (output?.error) throw new Error(output.error);
  return output;
}

async function pressKey(tabId, key) {
  const allowed = new Set([
    "Enter",
    "Tab",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Backspace",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    " "
  ]);
  if (!allowed.has(key)) throw new Error(`Unsupported key: ${key}`);
  await sendCommand(tabId, "Input.dispatchKeyEvent", { type: "keyDown", key });
  await sendCommand(tabId, "Input.dispatchKeyEvent", { type: "keyUp", key });
  return { pressed: key };
}

async function upload(tabId, ref, files) {
  if (!Array.isArray(files) || files.length === 0) throw new Error("At least one file is required.");
  await pointAt(tabId, ref);
  const root = await sendCommand(tabId, "DOM.getDocument", { depth: -1, pierce: true });
  const selector = `[${REF_ATTRIBUTE}="${String(ref).replaceAll('"', '\\"')}"]`;
  const found = await sendCommand(tabId, "DOM.querySelector", {
    nodeId: root.root.nodeId,
    selector
  });
  if (!found.nodeId) throw new Error(`Element ${ref} is stale; take a new snapshot.`);
  await sendCommand(tabId, "DOM.setFileInputFiles", {
    nodeId: found.nodeId,
    files
  });
  return { uploaded: files.map((file) => file.split("/").pop()) };
}

async function screenshot(tabId) {
  const [result, viewport] = await indicator.whileHidden(tabId, () => Promise.all([
    sendCommand(tabId, "Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false
    }),
    sendCommand(tabId, "Runtime.evaluate", {
      expression: "({width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio})",
      returnByValue: true
    })
  ]));
  return {
    data: result.data,
    mimeType: "image/png",
    viewport: viewport.result.value
  };
}

async function navigate(tabId, url) {
  await requireEnabled(tabId);
  assertHttpUrl(url);
  assertNotStopped(tabId);
  await chrome.tabs.update(tabId, { url });
  return { tabId, url };
}

async function scroll(tabId, deltaY) {
  const result = await sendCommand(tabId, "Runtime.evaluate", {
    expression: `window.scrollBy({top: ${Number(deltaY)}, behavior: 'instant'}); ({scrollY: window.scrollY})`,
    returnByValue: true
  });
  return result.result.value;
}

// Wraps each visible action in the on-page feedback and honours Stop.
async function dispatch(action, params = {}) {
  const label = BAOverlayState.labelFor(action, params);
  const { tabId } = params;
  if (!label || !Number.isInteger(tabId)) return perform(action, params);
  await requireEnabled(tabId);
  if (sessions.begin(tabId) === "stopped") throw new Error(STOPPED_MESSAGE);
  try {
    await indicator.begin(tabId, label);
    return await perform(action, params);
  } finally {
    sessions.finish(tabId);
  }
}

async function perform(action, params) {
  switch (action) {
    case "status":
      return { configured: configured(), connected: socket?.readyState === WebSocket.OPEN };
    case "list_tabs":
      return listTabs();
    case "snapshot":
      return snapshot(params.tabId);
    case "click":
      return click(params.tabId, params);
    case "fill":
      return setValue(params.tabId, params.ref, params.value, false);
    case "type":
      return setValue(params.tabId, params.ref, params.text, true);
    case "select":
      return selectOption(params.tabId, params.ref, params.value);
    case "press":
      return pressKey(params.tabId, params.key);
    case "upload":
      return upload(params.tabId, params.ref, params.files);
    case "screenshot":
      return screenshot(params.tabId);
    case "navigate":
      return navigate(params.tabId, params.url);
    case "scroll":
      return scroll(params.tabId, params.deltaY);
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

function connect() {
  if (!configured() || socket?.readyState === WebSocket.OPEN) return;
  clearTimeout(reconnectTimer);
  socket = new WebSocket(`ws://127.0.0.1:${CONFIG.port}`);
  socket.addEventListener("open", () => {
    socket.send(
      JSON.stringify({
        type: "hello",
        token: CONFIG.token,
        client: { name: "browser-automate-extension", version: "0.1.0" }
      })
    );
  });
  socket.addEventListener("message", async (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
      if (message.type === "ping") {
        socket.send(JSON.stringify({ type: "pong", at: Date.now() }));
        return;
      }
      if (message.type !== "request" || !message.id) return;
      const result = await dispatch(message.action, message.params);
      socket.send(JSON.stringify({ type: "response", id: message.id, ok: true, result }));
    } catch (error) {
      if (message?.id && socket?.readyState === WebSocket.OPEN) {
        socket.send(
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
  socket.addEventListener("close", scheduleReconnect);
  socket.addEventListener("error", () => socket?.close());
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, 1500);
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
  attachedTabs.delete(tabId);
  sessions.forget(tabId);
  indicator.forget(tabId);
  persistStoppedTabs().catch(() => {});
  persistEnabledTabs().catch(() => {});
});

chrome.debugger.onDetach.addListener(({ tabId }) => {
  if (!tabId) return;
  attachedTabs.delete(tabId);
  indicator.forget(tabId);
});

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (method !== "Runtime.bindingCalled" || params.name !== indicator.stopBindingName) return;
  stopTab(tabId).catch((error) => console.error(error));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "keepalive", at: Date.now() }));
  }
  if (alarm.name === RECONNECT_ALARM && socket?.readyState !== WebSocket.OPEN) connect();
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
});

restoreEnabledTabs()
  .then(() => indicator.endAll())
  .then(connect).catch(console.error);
