// Collects screenshots of a task and writes them as an animated GIF.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import gifenc from "gifenc";
import { PNG } from "pngjs";

const { GIFEncoder, quantize, applyPalette } = gifenc;
const MAX_FRAMES = 50;
const FRAME_MS = 900;

export function createRecorder() {
  const tabs = new Map(); // tabId -> base64 PNG frames

  return {
    start: (tabId) => void tabs.set(tabId, []),
    recording: (tabId) => tabs.has(tabId),
    count: (tabId) => tabs.get(tabId)?.length ?? 0,
    add(tabId, data) {
      const frames = tabs.get(tabId);
      if (!frames) return;
      frames.push(data);
      if (frames.length > MAX_FRAMES) frames.shift();
    },
    save(tabId, file = path.join(os.tmpdir(), `browser-automate-${Date.now()}.gif`)) {
      const frames = tabs.get(tabId);
      if (!frames?.length) throw new Error("Nothing was recorded for this tab.");
      if (!path.isAbsolute(file)) throw new Error("The path must be absolute.");
      if (path.extname(file).toLowerCase() !== ".gif") throw new Error("The path must end in .gif.");

      const gif = GIFEncoder();
      for (const data of frames) {
        const { width, height, data: pixels } = PNG.sync.read(Buffer.from(data, "base64"));
        const palette = quantize(pixels, 256);
        gif.writeFrame(applyPalette(pixels, palette), width, height, { palette, delay: FRAME_MS });
      }
      gif.finish();
      // "wx" refuses to replace an existing file.
      fs.writeFileSync(file, gif.bytes(), { flag: "wx" });
      tabs.delete(tabId);
      return { path: file, frames: frames.length };
    }
  };
}
