const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "extension");

// Loads the real service worker against a stubbed `chrome`, with storage reads held back.
function load() {
  let releaseStorage;
  const held = new Promise((resolve) => (releaseStorage = resolve));
  const sockets = [];
  const stored = {};
  const listener = () => ({ addListener: () => {} });
  const alarmHandlers = [];
  const chrome = {
    storage: {
      session: { get: async () => (await held, {}), set: async () => {} },
      local: { get: async () => ({ ...stored }), set: async (values) => void Object.assign(stored, values) }
    },
    tabs: {
      query: async () => [], get: async () => ({}),
      onCreated: listener(), onUpdated: listener(), onRemoved: listener()
    },
    action: {
      setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {},
      onClicked: listener()
    },
    alarms: { create: () => {}, onAlarm: { addListener: (fn) => alarmHandlers.push(fn) } },
    debugger: { attach: async () => {}, sendCommand: async () => ({}), onEvent: listener(), onDetach: listener() },
    tabGroups: {},
    runtime: { onInstalled: listener() }
  };
  const context = vm.createContext({
    chrome, console, setTimeout, clearTimeout, Promise, crypto,
    WebSocket: class { static CONNECTING = 0; static OPEN = 1; constructor(url) { sockets.push(url); this.readyState = 0; } addEventListener() {} close() {} },
    BROWSER_AUTOMATE_CONFIG: { port: 4455, token: "t".repeat(40) }
  });
  context.globalThis = context;
  context.self = context;
  context.importScripts = (...files) => {
    for (const file of files) {
      if (file === "config.js") continue;
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
    }
  };
  vm.runInContext(fs.readFileSync(path.join(root, "service-worker.js"), "utf8"), context, { filename: "service-worker.js" });
  const run = (code) => vm.runInContext(code, context);
  return { context, sockets, alarmHandlers, releaseStorage, run };
}

describe("service worker startup", () => {
  it("does not connect, or run actions, before stopped tabs are restored", async () => {
    const { context, sockets, alarmHandlers, releaseStorage } = load();
    alarmHandlers.forEach((handler) => handler({ name: "browser-automate-reconnect" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(sockets, [], "connected before restoreEnabledTabs finished");

    let ran = false;
    const pending = context.dispatch("status", {}).then(() => (ran = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ran, false, "ran an action before restore finished");

    releaseStorage();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sockets.length, 1);
  });
});

describe("extension icon", () => {
  it("stops a tab that is being worked on, and resumes a stopped one", async () => {
    const { releaseStorage, run } = load();
    releaseStorage();
    await run("startup");
    const tab = { id: 5, url: "https://a.test/" };
    run("sessions.begin(5)");
    await run(`toggleTab(${JSON.stringify(tab)})`);
    assert.equal(run("sessions.isStopped(5)"), true, "first click should stop the working tab");
    await run(`toggleTab(${JSON.stringify(tab)})`);
    assert.equal(run("sessions.isStopped(5)"), false, "second click should resume it");
  });
});

describe("profile identity", () => {
  it("keeps one instance id per profile across worker restarts", async () => {
    const { releaseStorage, run } = load();
    releaseStorage();
    const first = await run("identity()");
    const again = await run("identity()");
    assert.match(first.instanceId, /^[0-9a-f-]{36}$/);
    assert.equal(again.instanceId, first.instanceId);
  });
});
