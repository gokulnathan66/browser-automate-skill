import crypto from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

export class ExtensionBridge {
  constructor(config, options = {}) {
    this.config = config;
    this.requestTimeoutMs = options.requestTimeoutMs || 15_000;
    this.server = null;
    this.client = null;
    this.pending = new Map();
    this.connectionInfo = null;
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
  }

  connected() {
    return Boolean(this.client && this.client.readyState === WebSocket.OPEN);
  }

  status() {
    return {
      listening: Boolean(this.server),
      connected: this.connected(),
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
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("Browser Automate bridge closed."));
    }
    this.pending.clear();
    if (this.client) this.client.close(1001, "Bridge shutting down");
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
    this.client = null;
  }

  #handleConnection(socket, request) {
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
        const pending = this.pending.get(message.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(message.id);
        if (message.ok) pending.resolve(message.result);
        else pending.reject(new Error(message.error || "Browser action failed."));
      }
    });

    socket.on("close", () => {
      clearTimeout(authTimer);
      if (this.client === socket) {
        this.client = null;
        this.connectionInfo = null;
        for (const { reject, timer } of this.pending.values()) {
          clearTimeout(timer);
          reject(new Error("Chrome extension disconnected."));
        }
        this.pending.clear();
      }
    });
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
