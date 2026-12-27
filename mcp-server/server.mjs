#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { connectBridge } from "../bridge/mcp-client.mjs";
import { loadConfig } from "../bridge/config.mjs";
import { createRecorder } from "./recording.mjs";

const config = loadConfig();
let bridge;
try {
  bridge = await connectBridge(config);
} catch (error) {
  console.error(`[browser-automate] ${error.message}`);
  process.exit(1);
}

const recorder = createRecorder();
// Actions that change what is on screen, and so earn a frame while recording.
const RECORDED = new Set([
  "browser_click", "browser_hover", "browser_drag", "browser_fill", "browser_type",
  "browser_select_option", "browser_press_key", "browser_upload", "browser_navigate", "browser_scroll"
]);

async function recordFrame(tabId) {
  if (!recorder.recording(tabId)) return;
  try {
    recorder.add(tabId, (await bridge.request("frame", { tabId })).data);
  } catch {
    // A missed frame must not fail the action.
  }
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
      const result = await handler(args);
      if (RECORDED.has(name)) await recordFrame(args.tabId);
      return result;
    } catch (error) {
      return failure(error);
    }
  });
}

browserTool(
  "browser_status",
  {
    description:
      "Check which Chrome profiles have the Browser Automate extension connected to the local bridge.",
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  async () => text(await bridge.status())
);

browserTool(
  "browser_tabs",
  {
    description:
      "List controllable tabs from every connected Chrome profile; each tab names its profile. Tab actions go to the profile that owns the tab, so list tabs before using a tabId. Every http and https tab is controllable. If the user presses Stop on a tab, actions there fail until the user resumes it from the extension icon; do not work around it.",
    inputSchema: {},
    annotations: { readOnlyHint: true }
  },
  async () => text(await bridge.request("list_tabs"))
);

browserTool(
  "browser_snapshot",
  {
    description:
      "Read the visible text and interactive controls in a Chrome tab. Returns short element refs used by other tools.",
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
      button: z.enum(["left", "right", "middle"]).optional(),
      count: z.number().int().min(1).max(3).optional(),
      confirmed: z.boolean().optional().default(false)
    }
  },
  async ({ tabId, ref, x, y, button, count, confirmed }) => {
    if (!ref && (x === undefined || y === undefined)) {
      return failure(new Error("Provide either ref or both x and y."));
    }
    if (ref && (x !== undefined || y !== undefined)) {
      return failure(new Error("Provide a ref or coordinates, not both."));
    }
    return text(await bridge.request("click", { tabId, ref, x, y, button, count, confirmed }));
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
      "Press a key in a Chrome tab: Enter, Tab, Escape, arrows, Backspace, Delete, Home, End, PageUp, PageDown, Space, or a combination such as Meta+a. Enter or Space that would submit or activate a risky control needs confirmed=true after the user confirms.",
    inputSchema: {
      tabId: z.number().int(),
      key: z.string().min(1),
      confirmed: z.boolean().optional().default(false)
    }
  },
  async ({ tabId, key, confirmed }) => text(await bridge.request("press", { tabId, key, confirmed }))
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
    description: "Navigate a Chrome tab to an http or https URL.",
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
    description: "Scroll a tab, or the scrollable area holding ref, by signed pixel amounts.",
    inputSchema: {
      tabId: z.number().int(),
      deltaY: z.number().int().min(-10000).max(10000).optional(),
      deltaX: z.number().int().min(-10000).max(10000).optional(),
      ref: z.string().min(1).optional()
    }
  },
  async (args) => text(await bridge.request("scroll", args))
);

browserTool(
  "browser_screenshot",
  {
    description: "Capture the visible viewport of a Chrome tab.",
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

const tabId = z.number().int();
const point = {
  ref: z.string().min(1).optional(),
  x: z.number().nonnegative().optional(),
  y: z.number().nonnegative().optional()
};

// Tools that pass their arguments straight to the extension action of the same job.
function forward(name, action, description, inputSchema, readOnly = false) {
  browserTool(
    name,
    { description, inputSchema, ...(readOnly && { annotations: { readOnlyHint: true } }) },
    async (args) => text(await bridge.request(action, args))
  );
}

forward("browser_get_text", "get_text", "Read all text of the page and its frames, 20000 characters at a time.", { tabId, offset: z.number().int().nonnegative().optional() }, true);
forward("browser_find", "find", "Find controls whose role, name or value contain every word of the query. Returns refs.", { tabId, query: z.string().min(1) }, true);
forward("browser_hover", "hover", "Hover over a ref or coordinates.", { tabId, ...point });
forward("browser_drag", "drag", "Drag from one ref or point to another. Risky endpoints need confirmed=true after the user confirms.", { tabId, from: z.object(point), to: z.object(point), confirmed: z.boolean().optional() });
forward("browser_wait", "wait", "Wait up to 10000 ms, or until text appears on the page.", { tabId, ms: z.number().int().min(0).max(10000).optional(), text: z.string().min(1).optional() }, true);
forward("browser_tab_open", "tab_open", "Open a new tab at an http or https URL. With more than one Chrome profile connected, name one in profile; ask the person which if unclear.", { url: z.string().url(), profile: z.string().min(1).optional() });
forward("browser_tab_close", "tab_close", "Close a tab. Tabs the agent did not open need confirmed=true after the user confirms.", { tabId, confirmed: z.boolean().optional() });
forward("browser_tab_switch", "tab_switch", "Bring a tab to the front.", { tabId });
forward("browser_resize", "resize", "Resize the window holding a tab.", { tabId, width: z.number().int().min(320).max(4000), height: z.number().int().min(240).max(3000) });
forward("browser_dialog", "dialog", "Answer an open alert, confirm or prompt. accept=true needs confirmed=true after the user confirms.", { tabId, accept: z.boolean(), promptText: z.string().optional(), confirmed: z.boolean().optional() });
forward("browser_console", "console", "Read console messages and errors since the agent first touched the tab.", { tabId, filter: z.string().optional() }, true);
forward("browser_network", "network", "Read network requests since the agent first touched the tab. Credentials are redacted.", { tabId, filter: z.string().optional() }, true);
forward("browser_javascript", "javascript", "Run JavaScript in the page. Off unless the person enabled it in the extension options; never try to work around that.", { tabId, code: z.string().min(1) });

function image(result, extra) {
  return {
    content: [
      { type: "image", data: result.data, mimeType: result.mimeType },
      { type: "text", text: JSON.stringify(extra, null, 2) }
    ]
  };
}

browserTool(
  "browser_zoom",
  {
    description: "Capture a region of the viewport, in CSS pixels, at twice the detail.",
    inputSchema: {
      tabId,
      x: z.number().nonnegative(),
      y: z.number().nonnegative(),
      width: z.number().positive(),
      height: z.number().positive()
    },
    annotations: { readOnlyHint: true }
  },
  async (args) => image(await bridge.request("zoom", args), { region: args })
);

browserTool(
  "browser_record",
  {
    description:
      "Record a task as a GIF. start before acting; stop saves it. path must be an absolute path to a new .gif file, and defaults to the temporary directory.",
    inputSchema: { tabId, action: z.enum(["start", "stop"]), path: z.string().min(1).optional() }
  },
  async ({ tabId: id, action, path: file }) => {
    if (action === "stop") return text(recorder.save(id, file));
    recorder.start(id);
    await recordFrame(id);
    return text({ recording: id });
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
