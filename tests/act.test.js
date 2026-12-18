const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
require("../extension/lib/guard.js");
require("../extension/lib/keys.js");
const { createActor } = require("../extension/lib/act.js");

function actor({ dialogAfterClick }) {
  const state = { clicked: false, sent: [] };
  const info = { tag: "button", type: "", role: "", text: "Ask", submits: false };
  const session = {
    send: async (_tab, method, params) => {
      state.sent.push(method);
      if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased") state.clicked = true;
      if (method === "Runtime.evaluate" && state.clicked && dialogAfterClick) {
        const error = new Error("A dialog is open");
        error.dialog = { type: "confirm", message: "Sure?" };
        throw error;
      }
      return { result: { value: { width: 1000, height: 800 } } };
    }
  };
  const reader = {
    locate: async () => ({ point: { x: 10, y: 10 }, info }),
    verifyTarget: async () => info
  };
  const indicator = {
    passThrough: async () => {}, pointTo: async () => {}, click: async () => {}, whileHidden: (_t, fn) => fn()
  };
  return { act: createActor({ session, reader, indicator }), state };
}

describe("click", () => {
  it("reports a dialog that opens just after the mouse is released", async () => {
    const { act } = actor({ dialogAfterClick: true });
    await assert.rejects(act.click(1, { ref: "e1" }), (error) => error.dialog?.type === "confirm");
  });

  it("returns normally when no dialog opens", async () => {
    const { act } = actor({ dialogAfterClick: false });
    assert.deepEqual(await act.click(1, { ref: "e1" }), { clicked: "e1" });
  });
});
