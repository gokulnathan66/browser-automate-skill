const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { WebSocket } = require("ws");

describe("extension bridge", () => {
  it("authenticates the extension and routes a request", async () => {
    const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
    const token = "a".repeat(64);
    const bridge = new ExtensionBridge(
      { port: 0, token, extensionId: "", configPath: "test" },
      { requestTimeoutMs: 1000 }
    );
    await bridge.start();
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
    assert.deepEqual(result, [{ id: 7, enabled: true }]);
    socket.close();
    await bridge.close();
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

  it("shares one bridge between local MCP clients", async () => {
    const { ExtensionBridge } = await import("../bridge/extension-bridge.mjs");
    const { openBridgeClient } = await import("../bridge/mcp-client.mjs");
    const token = "d".repeat(64);
    const bridge = new ExtensionBridge(
      { port: 0, token, extensionId: "", configPath: "test" },
      { requestTimeoutMs: 1000 }
    );
    await bridge.start();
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
          result: { action: message.action, from: "extension" }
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

    const [left, right] = await Promise.all([
      first.request("list_tabs"),
      second.request("snapshot", { tabId: 4 })
    ]);
    assert.deepEqual(left, { action: "list_tabs", from: "extension" });
    assert.deepEqual(right, { action: "snapshot", from: "extension" });

    first.close();
    second.close();
    extension.close();
    await bridge.close();
  });
});
