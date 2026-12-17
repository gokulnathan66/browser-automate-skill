import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

export class BridgeClient {
  constructor(socket, options = {}) {
    this.socket = socket;
    this.requestTimeoutMs = options.requestTimeoutMs || 15_000;
    this.pending = new Map();
    this.closed = false;
    socket.on("message", (raw) => this.#onMessage(raw));
    socket.on("close", () => {
      this.closed = true;
      this.#failAll("Browser Automate bridge disconnected.");
      this.onDisconnect?.();
    });
  }

  status() {
    return this.#call({ type: "status" });
  }

  request(action, params = {}) {
    return this.#call({ type: "request", action, params });
  }

  close() {
    this.socket.close(1000, "MCP client closing");
  }

  #call(message) {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Browser Automate bridge disconnected."));
    }
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser action timed out: ${message.action || message.type}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ ...message, id }), (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  #onMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    if (!message.id) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error || "Browser action failed."));
  }

  #failAll(error) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(error));
    }
    this.pending.clear();
  }
}

export async function connectBridge(config, options = {}) {
  const attempts = options.attempts ?? 30;
  const delayMs = options.delayMs ?? 100;
  let spawned = false;
  let lastError = new Error("Browser Automate bridge did not become ready.");

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await openBridgeClient(config, options);
    } catch (error) {
      lastError = error;
      if (!isConnectionRefused(error)) throw error;
      if (!spawned && options.spawn !== false) {
        spawnDaemon();
        spawned = true;
      }
      await delay(delayMs);
    }
  }

  throw lastError;
}

export function openBridgeClient(config, options = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${config.port}/mcp`, {
    maxPayload: 20 * 1024 * 1024
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => {
      socket.close();
      fail(new Error("Timed out connecting to the Browser Automate bridge."));
    }, options.connectTimeoutMs || 1000);

    socket.once("open", () => {
      socket.send(
        JSON.stringify({
          type: "hello",
          role: "mcp",
          token: config.token,
          client: { name: "browser-automate-mcp", version: "0.1.0" }
        })
      );
    });
    socket.once("message", (raw) => {
      if (settled) return;
      let message;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        socket.close();
        fail(new Error("Browser Automate bridge sent invalid JSON."));
        return;
      }
      if (message.type !== "ready") {
        socket.close();
        fail(new Error("Browser Automate bridge rejected the MCP client."));
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      resolve(new BridgeClient(socket, options));
    });
    socket.once("error", (error) => fail(error));
    socket.once("close", (code) => {
      const error = new Error(
        code === 1008
          ? "Browser Automate bridge rejected this MCP client. Check the pairing token."
          : "Browser Automate bridge connection closed."
      );
      if (code === 1006) error.code = "ECONNREFUSED";
      fail(error);
    });
  });
}

export function spawnDaemon() {
  const daemonPath = fileURLToPath(new URL("./daemon.mjs", import.meta.url));
  const child = spawn(process.execPath, [daemonPath], {
    detached: true,
    stdio: "ignore",
    env: process.env
  });
  child.unref();
  return child;
}

function isConnectionRefused(error) {
  return (
    error?.code === "ECONNREFUSED" ||
    error?.code === "ECONNRESET" ||
    /ECONNREFUSED|ECONNRESET/.test(error?.message || "")
  );
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
