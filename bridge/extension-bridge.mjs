import crypto from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

export class ExtensionBridge {
  constructor(config, options = {}) {
    this.config = config;
    this.requestTimeoutMs = options.requestTimeoutMs || 15_000;
    this.idleShutdownMs = options.idleShutdownMs || 0;
    this.onIdle = options.onIdle || null;
    this.server = null;
    this.client = null;
    this.mcpClients = new Set();
    this.pending = new Map();
    this.connectionInfo = null;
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
    this.#noteMcpClients();
  }

  connected() {
    return Boolean(this.client && this.client.readyState === WebSocket.OPEN);
  }

  status() {
    return {
      listening: Boolean(this.server),
      connected: this.connected(),
      mcpClients: this.mcpClients.size,
      client: this.connectionInfo
    };
  }

  async request(action, params = {}) {
    if (!this.connected()) {
      throw new Error(
        "Chrome extension is not connected. Load the unpacked extension, then keep Chrome running."
      );
    }

    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser action timed out: ${action}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.client.send(JSON.stringify({ type: "request", id, action, params }), (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  async close() {
    clearTimeout(this.idleTimer);
    this.#failPending("Browser Automate bridge closed.");
    for (const socket of this.mcpClients) socket.close(1001, "Bridge shutting down");
    this.mcpClients.clear();
    if (this.client) this.client.close(1001, "Bridge shutting down");
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
    this.client = null;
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
        if (this.client && this.client !== socket) {
          this.client.close(1001, "Replaced by a new extension connection");
        }
        this.client = socket;
        this.connectionInfo = {
          name: message.client?.name || "chrome-extension",
          version: message.client?.version || "",
          connectedAt: new Date().toISOString()
        };
        socket.send(JSON.stringify({ type: "ready" }));
        return;
      }

      if (message.type === "response" && message.id) {
        this.#settle(message);
      }
    });

    socket.on("close", () => {
      clearTimeout(authTimer);
      if (this.client === socket) {
        this.client = null;
        this.connectionInfo = null;
        this.#failPending("Chrome extension disconnected.");
      }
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
      for (const [id, pending] of this.pending) {
        if (pending.mcpSocket !== socket) continue;
        clearTimeout(pending.timer);
        this.pending.delete(id);
      }
      this.#noteMcpClients();
    });
  }

  #forwardToExtension(mcpSocket, message) {
    if (!this.connected()) {
      mcpSocket.send(
        JSON.stringify({
          type: "response",
          id: message.id,
          ok: false,
          error:
            "Chrome extension is not connected. Load the unpacked extension, then keep Chrome running."
        })
      );
      return;
    }

    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      if (mcpSocket.readyState === WebSocket.OPEN) {
        mcpSocket.send(
          JSON.stringify({
            type: "response",
            id: message.id,
            ok: false,
            error: `Browser action timed out: ${message.action}`
          })
        );
      }
    }, this.requestTimeoutMs);
    this.pending.set(id, { timer, mcpSocket, clientId: message.id });
    this.client.send(
      JSON.stringify({
        type: "request",
        id,
        action: message.action,
        params: message.params || {}
      })
    );
  }

  #settle(message) {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (pending.mcpSocket) {
      if (pending.mcpSocket.readyState !== WebSocket.OPEN) return;
      pending.mcpSocket.send(
        JSON.stringify({
          type: "response",
          id: pending.clientId,
          ok: Boolean(message.ok),
          result: message.result,
          error: message.error
        })
      );
      return;
    }
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error || "Browser action failed."));
  }

  #failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      if (pending.mcpSocket && pending.mcpSocket.readyState === WebSocket.OPEN) {
        pending.mcpSocket.send(
          JSON.stringify({
            type: "response",
            id: pending.clientId,
            ok: false,
            error
          })
        );
      } else if (pending.reject) {
        pending.reject(new Error(error));
      }
    }
    this.pending.clear();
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
