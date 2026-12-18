const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createSession } = require("../extension/lib/session.js");

function setup() {
  const calls = [];
  let emit;
  const browser = {
    debugger: {
      attach: async () => {},
      sendCommand: async (target, method, params) => {
        calls.push({ target, method, params });
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        return {};
      },
      onEvent: { addListener: (fn) => (emit = fn) },
      onDetach: { addListener: () => {} }
    }
  };
  const debugLog = { onEvent: () => {} };
  const session = createSession({ browser, assertAllowed: async () => {}, debugLog });
  return { session, calls, emit: (...args) => emit(...args) };
}

describe("dialogs", () => {
  it("are answered in the frame that opened them", async () => {
    const { session, calls, emit } = setup();
    await session.attach(1);
    emit({ tabId: 1, sessionId: "child" }, "Page.javascriptDialogOpening", { type: "confirm", message: "Sure?" });
    const closed = await session.closeDialog(1, true);
    const handled = calls.find((call) => call.method === "Page.handleJavaScriptDialog");
    assert.equal(handled.target.sessionId, "child");
    assert.deepEqual(closed.dialog, { type: "confirm", message: "Sure?" });
  });

  it("do not leak session ids to the agent", async () => {
    const { session, emit } = setup();
    await session.attach(1);
    emit({ tabId: 1, sessionId: "child" }, "Page.javascriptDialogOpening", { type: "alert", message: "Hi" });
    await assert.rejects(session.send(1, "Page.reload"), (error) => {
      assert.deepEqual(error.dialog, { type: "alert", message: "Hi" });
      return true;
    });
  });
});

describe("navigation", () => {
  it("is announced when the main frame navigates", async () => {
    const { session, emit } = setup();
    const seen = [];
    session.onEvent((tabId, method) => seen.push(method));
    await session.attach(1);
    emit({ tabId: 1 }, "Page.frameNavigated", { frame: { id: "other" } });
    emit({ tabId: 1 }, "Page.frameNavigated", { frame: { id: "main" } });
    assert.deepEqual(seen.filter((method) => method === "mainNavigated"), ["mainNavigated"]);
  });
});
