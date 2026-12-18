const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createReader } = require("../extension/lib/read.js");

// A tiny stand-in for the debugger: one frame, controls given by backend node id.
function fakeSession(state) {
  const info = (id) => ({
    tag: "button", type: "", role: "", text: `b${id}`, value: "", disabled: false, href: "",
    visible: true, inForm: false, formMethod: "", formSubmitText: "", submits: false, editable: false
  });
  return {
    attach: async () => ({ children: new Map(), mainFrame: "F" }),
    tabInfo: async () => ({ url: "https://x.test/", title: "x" }),
    send: async (_tab, method, params) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F" } } };
      if (method === "Accessibility.getFullAXTree") {
        return { nodes: state.ids.map((id) => ({ role: { value: "button" }, name: { value: `b${id}` }, backendDOMNodeId: id })) };
      }
      if (method === "DOM.resolveNode") return { object: { objectId: `o${params.backendNodeId}` } };
      if (method === "Runtime.callFunctionOn") {
        if (state.contained !== undefined && /\bcontains\b|isSameNode|===\s*this/.test(params.functionDeclaration)) {
          return { result: { value: state.contained } };
        }
        return { result: { value: info(Number(params.objectId.slice(1))) } };
      }
      if (method === "DOM.getContentQuads") return { quads: [[0, 0, 10, 0, 10, 10, 0, 10]] };
      if (method === "DOM.getNodeForLocation") return { backendNodeId: state.hit ?? 1 };
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0 } };
      if (method === "DOM.describeNode") return { node: { frameId: "F", nodeName: "BUTTON" } };
      return {};
    }
  };
}

describe("refs", () => {
  it("keep their element when later snapshots add controls", async () => {
    const state = { ids: [10, 20] };
    const reader = createReader(fakeSession(state));
    const first = await reader.snapshot(1);
    const second20 = first.controls.find((c) => c.name === "b20").ref;
    state.ids = [5, 10, 20];
    const again = await reader.snapshot(1);
    assert.equal(again.controls.find((c) => c.name === "b20").ref, second20);
    assert.notEqual(again.controls.find((c) => c.name === "b5").ref, second20);
  });

  it("go stale after the page navigates", async () => {
    const reader = createReader(fakeSession({ ids: [10] }));
    const { controls } = await reader.snapshot(1);
    reader.forget(1);
    await assert.rejects(reader.locate(1, controls[0].ref), /stale/);
  });

  it("refuse a point that another element covers", async () => {
    const state = { ids: [10], contained: false };
    const reader = createReader(fakeSession(state));
    const { controls } = await reader.snapshot(1);
    await assert.rejects(reader.verifyTarget(1, { ref: controls[0].ref, point: { x: 5, y: 5 } }), /covered/);
    state.contained = true;
    const info = await reader.verifyTarget(1, { ref: controls[0].ref, point: { x: 5, y: 5 } });
    assert.equal(info.tag, "button");
  });
});

describe("focused", () => {
  function focusSession(evaluate) {
    const calls = [];
    return {
      calls,
      attach: async () => ({ children: new Map(), mainFrame: "F" }),
      send: async (_tab, method, params) => {
        calls.push({ method, params });
        if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
        if (method === "Runtime.evaluate") return evaluate(params);
        if (method === "Runtime.callFunctionOn") return { result: { value: { tag: "input", type: "password" } } };
        return {};
      }
    };
  }

  it("is read in an isolated world the page cannot script", async () => {
    const session = focusSession(() => ({ result: { objectId: "obj" } }));
    const info = await createReader(session).focused(1);
    assert.equal(info.type, "password");
    const evaluated = session.calls.find((call) => call.method === "Runtime.evaluate");
    assert.equal(evaluated.params.contextId, 7);
  });

  it("refuses to guess when focus is inside a frame it cannot inspect", async () => {
    const session = focusSession(() => ({ result: { type: "string", value: "uninspectable" } }));
    await assert.rejects(createReader(session).focused(1), /cannot inspect/i);
  });
});
