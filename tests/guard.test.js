const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { clickNeedsConfirm, keyNeedsConfirm } = require("../extension/lib/guard.js");
const { parseKey } = require("../extension/lib/keys.js");

const button = { tag: "button", type: "", text: "Save draft", submits: false, inForm: false };
const field = { tag: "input", type: "text", text: "", submits: false, inForm: true, formMethod: "post", formSubmitText: "Save" };

describe("guard", () => {
  it("guards risky words and anything that submits a form", () => {
    assert.equal(clickNeedsConfirm(button), false);
    assert.equal(clickNeedsConfirm({ ...button, text: "Delete account" }), true);
    assert.equal(clickNeedsConfirm({ ...button, submits: true }), true);
    assert.equal(clickNeedsConfirm({ ...button, type: "submit" }), true);
  });

  it("guards Enter and Space on a risky control", () => {
    const risky = { ...button, text: "Publish" };
    assert.equal(keyNeedsConfirm(parseKey("Enter"), risky), true);
    assert.equal(keyNeedsConfirm(parseKey("Space"), risky), true);
    assert.equal(keyNeedsConfirm(parseKey("Enter"), button), false);
    assert.equal(keyNeedsConfirm(parseKey("Tab"), risky), false);
  });

  it("guards Enter in a form that would submit, but not a search box", () => {
    assert.equal(keyNeedsConfirm(parseKey("Enter"), field), true);
    const search = { ...field, formMethod: "get", formSubmitText: "Search" };
    assert.equal(keyNeedsConfirm(parseKey("Enter"), search), false);
    assert.equal(keyNeedsConfirm(parseKey("Enter"), { ...search, formSubmitText: "Delete" }), true);
    assert.equal(keyNeedsConfirm(parseKey("Space"), field), false);
  });

  it("guards Enter and Space on ARIA buttons", () => {
    const fake = { tag: "div", role: "button", type: "", text: "Delete" };
    assert.equal(keyNeedsConfirm(parseKey("Enter"), fake), true);
    assert.equal(keyNeedsConfirm(parseKey("Space"), { ...fake, role: "menuitem" }), true);
  });

  it("refuses shortcuts that close or open browser windows", () => {
    for (const key of ["Meta+w", "Control+w", "Meta+t", "Meta+q", "Control+Shift+n"]) {
      assert.throws(() => parseKey(key), /Unsupported key/, key);
    }
  });

  it("guards the send shortcut anywhere", () => {
    const box = { tag: "div", type: "", text: "", editable: true };
    assert.equal(keyNeedsConfirm(parseKey("Enter"), box), false);
    assert.equal(keyNeedsConfirm(parseKey("Meta+Enter"), box), true);
    assert.equal(keyNeedsConfirm(parseKey("Control+Enter"), box), true);
  });
});

describe("parseKey", () => {
  it("sends the data Chrome needs for native behaviour", () => {
    assert.deepEqual(parseKey("Enter"), {
      key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 0, text: "\r"
    });
    assert.equal(parseKey("Backspace").windowsVirtualKeyCode, 8);
    assert.equal(parseKey(" ").text, " ");
    assert.equal(parseKey("Space").key, " ");
  });

  it("accepts modifier combinations without typing text", () => {
    const selectAll = parseKey("Meta+a");
    assert.equal(selectAll.modifiers, 4);
    assert.equal(selectAll.text, undefined);
    assert.deepEqual(selectAll.commands, ["selectAll"]);
    assert.equal(parseKey("Control+Shift+k").modifiers, 10);
  });

  it("rejects unknown keys and bare characters", () => {
    assert.throws(() => parseKey("a"), /Unsupported key/);
    assert.throws(() => parseKey("F13"), /Unsupported key/);
    assert.throws(() => parseKey("Hyper+a"), /Unsupported key/);
  });
});
