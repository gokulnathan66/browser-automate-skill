const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const work = { id: "id-work", label: "work" };
const home = { id: "id-home", label: "home" };

describe("chooseProfile", () => {
  const choose = async (input) => {
    const { chooseProfile } = await import("../bridge/route.mjs");
    return () => chooseProfile({ action: "snapshot", connected: [work, home], owners: [], ...input });
  };

  it("sends a tab action to the profile that owns the tab", async () => {
    assert.equal((await choose({ tabId: 1, owners: ["id-home"] }))(), "id-home");
  });

  it("refuses a tab no profile has reported, even with one profile", async () => {
    assert.throws(await choose({ tabId: 1, connected: [work] }), /browser_tabs/);
  });

  it("refuses when the owner is disconnected instead of using another profile", async () => {
    assert.throws(await choose({ tabId: 1, owners: ["id-home"], connected: [work] }), /not connected/i);
  });

  it("refuses a tab id reported by two profiles", async () => {
    assert.throws(await choose({ tabId: 1, owners: ["id-work", "id-home"] }), /more than one/i);
  });

  it("refuses a named profile that does not own the tab", async () => {
    assert.throws(await choose({ tabId: 1, owners: ["id-home"], requested: "work" }), /does not own/i);
  });

  it("uses the only profile when an action has no tab", async () => {
    assert.equal((await choose({ action: "tab_open", connected: [home] }))(), "id-home");
  });

  it("accepts a profile named by label or id", async () => {
    assert.equal((await choose({ action: "tab_open", requested: "home" }))(), "id-home");
    assert.equal((await choose({ action: "tab_open", requested: "id-work" }))(), "id-work");
  });

  it("asks which profile when an action has no tab and several are connected", async () => {
    assert.throws(await choose({ action: "tab_open" }), /work.*home/);
  });

  it("refuses an unknown or shared label", async () => {
    assert.throws(await choose({ action: "tab_open", requested: "nope" }), /work.*home/);
    const twin = { id: "id-twin", label: "work" };
    assert.throws(await choose({ action: "tab_open", requested: "work", connected: [work, twin] }), /id-work.*id-twin/);
  });
});
