const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { WebSocket } = require("ws");

describe("extension bridge", () => {
  it("authenticates the extension and routes a request", async (t) => {
    const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
    const token = "a".repeat(64);
    const bridge = new ExtensionBridge(
      { port: 0, token, extensionId: "", configPath: "test" },
      { requestTimeoutMs: 1000 }
    );
    await bridge.start();
    t.after(() => bridge.close());
    const port = bridge.server.address().port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, {
      origin: "chrome-extension://abcdefghijklmnop"
    });
    await once(socket, "open");
    socket.send(
      JSON.stringify({
        type: "hello",
        token,
        client: { name: "test-extension", version: "1" }
      })
    );
    await once(socket, "message");
    assert.equal(bridge.connected(), true);

    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type !== "request") return;
      socket.send(
        JSON.stringify({
          type: "response",
          id: message.id,
          ok: true,
          result: [{ id: 7, enabled: true }]
        })
      );
    });

    const result = await bridge.request("list_tabs");
    assert.deepEqual(result.map(({ id, enabled }) => ({ id, enabled })), [{ id: 7, enabled: true }]);
    socket.close();
  });

  it("rejects a bad token", async () => {
    const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
    const bridge = new ExtensionBridge({
      port: 0,
      token: "b".repeat(64),
      extensionId: "",
      configPath: "test"
    });
    await bridge.start();
    const port = bridge.server.address().port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, {
      origin: "chrome-extension://abcdefghijklmnop"
    });
    await once(socket, "open");
    socket.send(JSON.stringify({ type: "hello", token: "wrong" }));
    const [code] = await once(socket, "close");
    assert.equal(code, 1008);
    assert.equal(bridge.connected(), false);
    await bridge.close();
  });

  it("rejects non-extension origins", async () => {
    const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
    const bridge = new ExtensionBridge({
      port: 0,
      token: "c".repeat(64),
      extensionId: "",
      configPath: "test"
    });
    await bridge.start();
    const port = bridge.server.address().port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, {
      origin: "https://example.com"
    });
    await once(socket, "open");
    const [code] = await once(socket, "close");
    assert.equal(code, 1008);
    await bridge.close();
  });

  it("shares one bridge between local MCP clients", async (t) => {
    const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
    const { openBridgeClient } = await import("../bridge/mcp-client.mjs");
    const token = "d".repeat(64);
    const bridge = new ExtensionBridge(
      { port: 0, token, extensionId: "", configPath: "test" },
      { requestTimeoutMs: 1000 }
    );
    await bridge.start();
    t.after(() => bridge.close());
    const port = bridge.server.address().port;
    const config = { port, token };

    const extension = new WebSocket(`ws://127.0.0.1:${port}`, {
      origin: "chrome-extension://abcdefghijklmnop"
    });
    await once(extension, "open");
    extension.send(JSON.stringify({ type: "hello", token, client: { name: "extension" } }));
    await once(extension, "message");
    extension.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type !== "request") return;
      extension.send(
        JSON.stringify({
          type: "response",
          id: message.id,
          ok: true,
          result:
            message.action === "list_tabs" ? [{ id: 4 }] : { action: message.action, from: "extension" }
        })
      );
    });

    const browserClient = new WebSocket(`ws://127.0.0.1:${port}/mcp`, {
      origin: "https://example.com"
    });
    const [browserCode] = await once(browserClient, "close");
    assert.equal(browserCode, 1008);

    const first = await openBridgeClient(config, { requestTimeoutMs: 1000 });
    const second = await openBridgeClient(config, { requestTimeoutMs: 1000 });
    const status = await first.status();
    assert.equal(status.connected, true);
    assert.equal(status.mcpClients, 2);

    const left = await first.request("list_tabs");
    const right = await second.request("snapshot", { tabId: 4 });
    assert.equal(left[0].id, 4);
    assert.deepEqual(right, { action: "snapshot", from: "extension" });

    first.close();
    second.close();
    extension.close();
  });
});

// One unpacked extension in two Chrome profiles: same origin and token, different instance id.
async function startBridge(t, options) {
  const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
  const token = "e".repeat(64);
  const bridge = new ExtensionBridge({ port: 0, token, extensionId: "", configPath: "test" }, options);
  await bridge.start();
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.stop();
    await bridge.close();
  });

  // Mirrors the service worker: say hello, and reconnect whenever the socket closes.
  function fakeExtension(instanceId, { reconnectMs = 20, label = "", tabs, autoPong = true } = {}) {
    const client = { connects: 0, closes: [], requests: [], socket: null };
    let stopped = false;
    let timer = null;
    let ready;
    client.ready = new Promise((resolve) => (ready = resolve));
    const connect = () => {
      const socket = new WebSocket(`ws://127.0.0.1:${bridge.server.address().port}`, {
        origin: "chrome-extension://abcdefghijklmnop",
        autoPong
      });
      client.socket = socket;
      socket.on("open", () => socket.send(JSON.stringify({ type: "hello", token, instanceId, label })));
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.type === "ready") {
          client.connects += 1;
          ready();
        }
        if (message.type !== "request") return;
        client.requests.push(message);
        if (!tabs) return; // a profile that never answers
        const result =
          message.action === "list_tabs" ? tabs.map((id) => ({ id }))
          : message.action === "tab_open" ? { tabId: 99 }
          : { from: instanceId };
        socket.send(JSON.stringify({ type: "response", id: message.id, ok: true, result }));
      });
      socket.on("close", (code, reason) => {
        client.closes.push({ code, reason: reason.toString() });
        if (!stopped) timer = setTimeout(connect, reconnectMs);
      });
      socket.on("error", () => {});
    };
    client.stop = () => {
      stopped = true;
      clearTimeout(timer);
      client.socket.terminate();
    };
    clients.push(client);
    connect();
    return client;
  }

  return { bridge, fakeExtension };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("extension bridge with two Chrome profiles", () => {
  it("does not let a second profile evict the first", async (t) => {
    const { fakeExtension } = await startBridge(t);
    const first = fakeExtension("profile-default");
    await first.ready;
    fakeExtension("profile-1");
    await sleep(400);
    assert.equal(first.closes.length, 0, `first profile was disconnected ${first.closes.length} times`);
    assert.equal(first.connects, 1);
  });

  it("fails an in-flight request as soon as its connection is replaced", async (t) => {
    const { bridge, fakeExtension } = await startBridge(t, { requestTimeoutMs: 5000 });
    const old = fakeExtension("profile-default", { reconnectMs: 60_000 });
    await old.ready;
    const outcome = bridge.request("list_tabs").then(
      () => "resolved",
      (error) => error.message
    );
    // The same profile reclaims its slot, as after a service worker restart.
    await fakeExtension("profile-default", { reconnectMs: 60_000 }).ready;
    assert.match(await Promise.race([outcome, sleep(500).then(() => "still pending")]), /replaced|disconnected/i);
  });
});

describe("extension bridge routing", () => {
  async function twoProfiles(t, options) {
    const { bridge, fakeExtension } = await startBridge(t, options);
    const work = fakeExtension("profile-work", { label: "work", tabs: [1], reconnectMs: 60_000 });
    const home = fakeExtension("profile-home", { label: "home", tabs: [2], reconnectMs: 60_000 });
    await Promise.all([work.ready, home.ready]);
    return { bridge, fakeExtension, work, home };
  }
  const actions = (client) => client.requests.map((request) => request.action);

  it("lists tabs from every profile and names each one", async (t) => {
    const { bridge } = await twoProfiles(t);
    const tabs = await bridge.request("list_tabs");
    assert.deepEqual(tabs.map(({ id, profile }) => `${id}:${profile}`).sort(), ["1:work", "2:home"]);
    assert.deepEqual(bridge.status().profiles.map((profile) => profile.label).sort(), ["home", "work"]);
  });

  it("routes each tab action to the profile that owns the tab", async (t) => {
    const { bridge } = await twoProfiles(t);
    await bridge.request("list_tabs");
    assert.deepEqual(await bridge.request("snapshot", { tabId: 2 }), { from: "profile-home" });
    assert.deepEqual(await bridge.request("snapshot", { tabId: 1 }), { from: "profile-work" });
  });

  it("opens a tab in the named profile and can act on it straight away", async (t) => {
    const { bridge, work } = await twoProfiles(t);
    const opened = await bridge.request("tab_open", { url: "https://a.test/", profile: "home" });
    assert.equal(opened.profile, "home");
    assert.deepEqual(await bridge.request("click", { tabId: 99, ref: "e1" }), { from: "profile-home" });
    assert.deepEqual(actions(work), []);
  });

  it("never sends a disconnected profile's tab to another profile", async (t) => {
    const { bridge, work, home } = await twoProfiles(t);
    await bridge.request("list_tabs");
    home.stop();
    await sleep(100);
    await assert.rejects(bridge.request("click", { tabId: 2, ref: "e1" }), /not connected/i);
    assert.deepEqual(actions(work), ["list_tabs"]);
  });

  it("ignores a reply from a connection the request was not sent to", async (t) => {
    const { bridge, fakeExtension } = await startBridge(t, { requestTimeoutMs: 200 });
    const silent = fakeExtension("profile-silent");
    await silent.ready;
    const outcome = assert.rejects(bridge.request("list_tabs"), /timed out/);
    const other = fakeExtension("profile-other");
    await other.ready;
    await sleep(20);
    other.socket.send(JSON.stringify({ type: "response", id: silent.requests[0].id, ok: true, result: [] }));
    await outcome;
  });

  it("drops a dead connection that stops answering pings", async (t) => {
    const { bridge, fakeExtension } = await startBridge(t, { heartbeatMs: 50 });
    await fakeExtension("profile-dead", { autoPong: false, reconnectMs: 60_000 }).ready;
    await sleep(200);
    assert.equal(bridge.connected(), false);
  });
});
