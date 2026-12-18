const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const load = () => import("../mcp-server/recording.mjs");

function frame(rgb) {
  const { PNG } = require("pngjs");
  const png = new PNG({ width: 4, height: 2 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...rgb, 255], i);
  return PNG.sync.write(png).toString("base64");
}

describe("recording", () => {
  it("writes the frames as an animated GIF", async () => {
    const { createRecorder } = await load();
    const recorder = createRecorder();
    recorder.start(1);
    recorder.add(1, frame([255, 0, 0]));
    recorder.add(1, frame([0, 0, 255]));
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rec-")), "task.gif");
    assert.deepEqual(recorder.save(1, file), { path: file, frames: 2 });
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.subarray(0, 6).toString(), "GIF89a");
    assert.equal(bytes.readUInt16LE(6), 4);
    assert.equal(recorder.recording(1), false);
  });

  it("keeps only the newest 50 frames", async () => {
    const { createRecorder } = await load();
    const recorder = createRecorder();
    recorder.start(1);
    for (let i = 0; i < 60; i += 1) recorder.add(1, frame([i, 0, 0]));
    assert.equal(recorder.count(1), 50);
  });

  it("refuses to overwrite a file or write anything but a .gif", async () => {
    const { createRecorder } = await load();
    const recorder = createRecorder();
    recorder.start(1);
    recorder.add(1, frame([1, 2, 3]));
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
    const existing = path.join(directory, "a.gif");
    fs.writeFileSync(existing, "keep");
    assert.throws(() => recorder.save(1, existing), /EEXIST/);
    assert.equal(fs.readFileSync(existing, "utf8"), "keep");
    assert.throws(() => recorder.save(1, path.join(directory, "notes.txt")), /\.gif/);
  });

  it("refuses a relative save path", async () => {
    const { createRecorder } = await load();
    const recorder = createRecorder();
    recorder.start(1);
    recorder.add(1, frame([1, 2, 3]));
    assert.throws(() => recorder.save(1, "task.gif"), /absolute/);
  });
});
