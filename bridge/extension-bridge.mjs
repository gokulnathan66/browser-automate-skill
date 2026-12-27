import crypto from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { chooseProfile } from "./route.mjs";

const NOT_CONNECTED =
  "Chrome extension is not connected. Load the unpacked extension, then keep Chrome running.";

export class ExtensionBridge {
  constructor(config, options = {}) {
    this.config = config;
    this.requestTimeoutMs = options.requestTimeoutMs || 15_000;
    this.idleShutdownMs = options.idleShutdownMs || 0;
    this.onIdle = options.onIdle || null;
    this.server = null;
    this.heartbeatMs = options.heartbeatMs || 10_000;
    this.heartbeat = null;
    this.profiles = new Map(); // instance id -> { socket, id, label, version, connectedAt }
    this.owners = new Map(); // tab id -> ids of the profiles that reported it
    this.mcpClients = new Set();
    this.pending = new Map();
    this.idleTimer = null;
  }

  async start() {
    if (this.server) return;
    this.server = new WebSocketServer({
      host: "127.0.0.1",
      port: this.config.port,
      maxPayload: 20 * 1024 * 1024
    });

    this.server.on("connection", (socket, request) => this.#handleConnection(socket, request));
    this.server.on("error", (error) => {
      console.error(`[browser-automate] bridge error: ${error.message}`);
    });

    await new Promise((resolve, reject) => {
      this.server.once("listening", resolve);
      this.server.once("error", reject);
    });
    const address = this.server.address();
    const port = typeof address === "object" && address ? address.port : this.config.port;
    console.error(`[browser-automate] bridge listening on 127.0.0.1:${port}`);
    this.heartbeat = setInterval(() => this.#checkAlive(), this.heartbeatMs);
    this.heartbeat.unref?.();
    this.#noteMcpClients();
  }

  connected() {
    return this.profiles.size > 0;
  }

  status() {
    return {
      listening: Boolean(this.server),
      connected: this.connected(),
      mcpClients: this.mcpClients.size,
      profiles: [...this.profiles.values()].map(({ socket, ...info }) => info)
    };
  }

  async request(action, params = {}) {
    if (!this.connected()) throw new Error(NOT_CONNECTED);
    const { profile: requested, ...rest } = params;
    if (action === "list_tabs") return this.#listTabs();

    const id = chooseProfile({
      action,
      tabId: rest.tabId,
      requested,
      connected: [...this.profiles.values()].map(({ id, label }) => ({ id, label })),
      owners: [...(this.owners.get(rest.tabId) || [])]
    });
    const name = this.#nameOf(id);
    const result = await this.#send(id, action, rest);
    if (action !== "tab_open") return result;
    this.#claim(result.tabId, id);
    return { ...result, profile: name };
  }

  async close() {
    clearTimeout(this.idleTimer);
    clearInterval(this.heartbeat);
    this.#failPending("Browser Automate bridge closed.");
    for (const socket of this.mcpClients) socket.close(1001, "Bridge shutting down");
    this.mcpClients.clear();
    for (const { socket } of this.profiles.values()) socket.close(1001, "Bridge shutting down");
    this.profiles.clear();
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
  }

  async #listTabs() {
    const ids = [...this.profiles.keys()];
    const names = ids.map((id) => this.#nameOf(id));
    const lists = await Promise.all(ids.map((id) => this.#send(id, "list_tabs", {})));
    return lists.flatMap((tabs, index) => {
      const id = ids[index];
      for (const owners of this.owners.values()) owners.delete(id);
      return tabs.map((tab) => {
        this.#claim(tab.id, id);
        return { ...tab, profile: names[index] };
      });
    });
  }

  #claim(tabId, id) {
    if (!this.owners.has(tabId)) this.owners.set(tabId, new Set());
    this.owners.get(tabId).add(id);
  }

  #nameOf(id) {
    return this.profiles.get(id)?.label || id.slice(0, 8);
  }

  #send(id, action, params) {
    const socket = this.profiles.get(id)?.socket;
    if (socket?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("That Chrome profile is not connected."));
    }
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Browser action timed out: ${action}`));
      }, this.requestTimeoutMs);

      this.pending.set(requestId, { resolve, reject, timer, socket });
      socket.send(JSON.stringify({ type: "request", id: requestId, action, params }), (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      });
    });
  }

  #register(socket, message) {
    // An extension that has not been reloaded sends no id; give it its own slot so it evicts nobody.
    const id = String(message.instanceId || crypto.randomUUID());
    const previous = this.profiles.get(id)?.socket;
    this.profiles.set(id, {
      socket,
      id,
      label: String(message.label || ""),
      version: message.client?.version || "",
      connectedAt: new Date().toISOString()
    });
    if (previous && previous !== socket) {
      this.#failPending("Chrome extension connection was replaced.", previous);
      previous.close(1001, "Replaced by a new connection from the same profile");
    }
    socket.isAlive = true;
    socket.on("pong", () => (socket.isAlive = true));
  }

  #drop(socket) {
    for (const [id, profile] of this.profiles) {
      if (profile.socket === socket) this.profiles.delete(id);
    }
    this.#failPending("Chrome extension disconnected.", socket);
  }

  #checkAlive() {
    for (const { socket } of this.profiles.values()) {
      if (!socket.isAlive) {
        this.#drop(socket);
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }

  #handleConnection(socket, request) {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    if (pathname === "/mcp") {
      this.#handleMcpConnection(socket, request.headers.origin || "");
      return;
    }

    const origin = request.headers.origin || "";
    if (origin && !origin.startsWith("chrome-extension://")) {
      socket.close(1008, "Chrome extension origin required");
      return;
    }
    if (
      this.config.extensionId &&
      origin &&
      origin !== `chrome-extension://${this.config.extensionId}`
    ) {
      socket.close(1008, "Unexpected extension");
      return;
    }

    let authenticated = false;
    const authTimer = setTimeout(() => socket.close(1008, "Authentication timeout"), 3000);

    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        socket.close(1003, "Invalid JSON");
        return;
      }

      if (!authenticated) {
        if (
          message.type !== "hello" ||
          typeof message.token !== "string" ||
          !safeEqual(message.token, this.config.token)
        ) {
          socket.close(1008, "Authentication failed");
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        this.#register(socket, message);
        socket.send(JSON.stringify({ type: "ready" }));
        return;
      }

      if (message.type === "response" && message.id) {
        this.#settle(socket, message);
      }
    });

    socket.on("close", () => {
      clearTimeout(authTimer);
      this.#drop(socket);
    });
  }

  #handleMcpConnection(socket, origin) {
    if (origin) {
      socket.close(1008, "MCP clients must be local processes");
      return;
    }

    let authenticated = false;
    const authTimer = setTimeout(() => socket.close(1008, "Authentication timeout"), 3000);
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        socket.close(1003, "Invalid JSON");
        return;
      }

      if (!authenticated) {
        if (
          message.type !== "hello" ||
          message.role !== "mcp" ||
          typeof message.token !== "string" ||
          !safeEqual(message.token, this.config.token)
        ) {
          socket.close(1008, "Authentication failed");
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        this.mcpClients.add(socket);
        this.#noteMcpClients();
        socket.send(JSON.stringify({ type: "ready" }));
        return;
      }

      if (message.type === "status" && message.id) {
        socket.send(
          JSON.stringify({ type: "status", id: message.id, ok: true, result: this.status() })
        );
        return;
      }

      if (message.type === "request" && message.id) {
        this.#forwardToExtension(socket, message);
      }
    });

    socket.on("close", () => {
      clearTimeout(authTimer);
      this.mcpClients.delete(socket);
      this.#noteMcpClients();
    });
  }

  async #forwardToExtension(mcpSocket, message) {
    let reply;
    try {
      reply = { ok: true, result: await this.request(message.action, message.params || {}) };
    } catch (error) {
      reply = { ok: false, error: error.message };
    }
    if (mcpSocket.readyState !== WebSocket.OPEN) return;
    mcpSocket.send(JSON.stringify({ type: "response", id: message.id, ...reply }));
  }

  // Only the connection a request was sent on may answer it.
  #settle(socket, message) {
    const pending = this.pending.get(message.id);
    if (!pending || pending.socket !== socket) return;
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error || "Browser action failed."));
  }

  // Fails everything in flight, or only what was sent on one connection.
  #failPending(error, socket) {
    for (const [id, pending] of this.pending) {
      if (socket && pending.socket !== socket) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(new Error(error));
    }
  }

  #noteMcpClients() {
    if (!this.idleShutdownMs || !this.onIdle) return;
    clearTimeout(this.idleTimer);
    if (this.mcpClients.size > 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.mcpClients.size === 0) this.onIdle();
    }, this.idleShutdownMs);
    this.idleTimer.unref?.();
  }
}

export function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length &&
    crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
}
