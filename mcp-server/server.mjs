#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { connectBridge } from "../bridge/mcp-client.mjs";
import { loadConfig } from "../bridge/config.mjs";

const config = loadConfig();
let bridge;
try {
  bridge = await connectBridge(config);
} catch (error) {
  console.error(`[browser-automate] ${error.message}`);
  process.exit(1);
}

const server = new McpServer({
  name: "browser-automate",
  version: "0.1.0"
});

function text(value) {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2)
      }
    ]
  };
}

function failure(error) {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error)
      }
    ]
  };
}

function browserTool(name, definition, handler) {
  server.registerTool(name, definition, async (args) => {
    try {
      return await handler(args);
    } catch (error) {
      return failure(error);
    }
  });
}

browserTool(
  "browser_status",
  {
    description:
      "Check whether the Browser Automate Chrome extension is connected to the local bridge.",
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  async () => text(await bridge.status())
);

browserTool(
  "browser_tabs",
  {
    description:
      "List controllable Chrome tabs. A tab must show enabled=true before any action; the user enables it by clicking the Browser Automate extension icon in that tab.",
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  async () => text(await bridge.request("list_tabs"))
);

browserTool(
  "browser_snapshot",
  {
    description:
      "Read the visible text and interactive controls in an explicitly enabled Chrome tab. Returns short element refs used by other tools.",
    inputSchema: { tabId: z.number().int() },
    annotations: { readOnlyHint: true }
  },
  async ({ tabId }) => text(await bridge.request("snapshot", { tabId }))
);

browserTool(
  "browser_click",
  {
    description:
      "Click either an element ref from the latest snapshot or CSS-viewport x/y coordinates derived from browser_screenshot metadata. Submit, Apply, Publish, Send, payment, deletion, logout, and security actions require confirmed=true after explicit user confirmation in the same turn.",
    inputSchema: {
      tabId: z.number().int(),
      ref: z.string().min(1).optional(),
      x: z.number().nonnegative().optional(),
      y: z.number().nonnegative().optional(),
      confirmed: z.boolean().optional().default(false)
    }
  },
  async ({ tabId, ref, x, y, confirmed }) => {
    if (!ref && (x === undefined || y === undefined)) {
      return failure(new Error("Provide either ref or both x and y."));
    }
    if (ref && (x !== undefined || y !== undefined)) {
      return failure(new Error("Provide a ref or coordinates, not both."));
    }
    return text(await bridge.request("click", { tabId, ref, x, y, confirmed }));
  }
);

browserTool(
  "browser_fill",
  {
    description:
      "Replace the value of a non-password input or textarea referenced by the latest snapshot.",
    inputSchema: {
      tabId: z.number().int(),
      ref: z.string().min(1),
      value: z.string()
    }
  },
  async ({ tabId, ref, value }) =>
    text(await bridge.request("fill", { tabId, ref, value }))
);

browserTool(
  "browser_type",
  {
    description:
      "Append text to a non-password input or textarea referenced by the latest snapshot.",
    inputSchema: {
      tabId: z.number().int(),
      ref: z.string().min(1),
      text: z.string()
    }
  },
  async ({ tabId, ref, text: value }) =>
    text(await bridge.request("type", { tabId, ref, text: value }))
);

browserTool(
  "browser_select_option",
  {
    description: "Select a value in a native select element referenced by the latest snapshot.",
    inputSchema: {
      tabId: z.number().int(),
      ref: z.string().min(1),
      value: z.string()
    }
  },
  async ({ tabId, ref, value }) =>
    text(await bridge.request("select", { tabId, ref, value }))
);

browserTool(
  "browser_press_key",
  {
    description:
      "Press a navigation key in the enabled Chrome tab. Supported keys include Enter, Tab, Escape, arrows, Backspace, Delete, Home, End, PageUp, PageDown, and Space.",
    inputSchema: {
      tabId: z.number().int(),
      key: z.string().min(1)
    }
  },
  async ({ tabId, key }) => text(await bridge.request("press", { tabId, key }))
);

browserTool(
  "browser_upload",
  {
    description:
      "Attach named local files to a file input referenced by the latest snapshot. Only upload files the user explicitly requested.",
    inputSchema: {
      tabId: z.number().int(),
      ref: z.string().min(1),
      files: z.array(z.string().min(1)).min(1)
    }
  },
  async ({ tabId, ref, files }) =>
    text(await bridge.request("upload", { tabId, ref, files }))
);

browserTool(
  "browser_navigate",
  {
    description: "Navigate an explicitly enabled Chrome tab to an http or https URL.",
    inputSchema: {
      tabId: z.number().int(),
      url: z.string().url()
    }
  },
  async ({ tabId, url }) => text(await bridge.request("navigate", { tabId, url }))
);

browserTool(
  "browser_scroll",
  {
    description: "Scroll an enabled tab vertically by a signed pixel amount.",
    inputSchema: {
      tabId: z.number().int(),
      deltaY: z.number().int().min(-10000).max(10000)
    }
  },
  async ({ tabId, deltaY }) =>
    text(await bridge.request("scroll", { tabId, deltaY }))
);

browserTool(
  "browser_screenshot",
  {
    description: "Capture the visible viewport of an explicitly enabled Chrome tab.",
    inputSchema: { tabId: z.number().int() },
    annotations: { readOnlyHint: true }
  },
  async ({ tabId }) => {
    const result = await bridge.request("screenshot", { tabId });
    const png = Buffer.from(result.data, "base64");
    const imageWidth = png.length >= 24 ? png.readUInt32BE(16) : null;
    const imageHeight = png.length >= 24 ? png.readUInt32BE(20) : null;
    const metadata = {
      imagePixels: { width: imageWidth, height: imageHeight },
      cssViewport: result.viewport,
      coordinateMapping:
        "browser_click uses CSS pixels: x = imageX * cssViewport.width / imagePixels.width; y = imageY * cssViewport.height / imagePixels.height"
    };
    return {
      content: [
        { type: "image", data: result.data, mimeType: result.mimeType },
        { type: "text", text: JSON.stringify(metadata, null, 2) }
      ]
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);

let closing = false;

async function shutdown() {
  closing = true;
  bridge.close();
  process.exit(0);
}

bridge.onDisconnect = () => {
  if (!closing) {
    console.error("[browser-automate] bridge disconnected; waiting for Cursor to reconnect");
    process.exit(1);
  }
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("end", shutdown);
