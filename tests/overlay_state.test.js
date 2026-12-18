const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { labelFor, createSessions } = require("../extension/lib/overlay-state.js");

// Timers the test fires by hand, so no test waits 30 real seconds.
function fakeTimers() {
  const pending = new Map();
  let nextId = 0;
  return {
    pending,
    setTimer(fn) {
      pending.set(++nextId, fn);
      return nextId;
    },
    clearTimer(id) {
      pending.delete(id);
    },
    fireAll() {
      for (const [id, fn] of [...pending]) {
        pending.delete(id);
        fn();
      }
    }
  };
}

function setup(options = {}) {
  const timers = fakeTimers();
  const expired = [];
  const sessions = createSessions({
    ...options,
    onExpire: (tabId) => expired.push(tabId),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });
  return { sessions, timers, expired };
}

describe("labelFor", () => {
  it("names each visible action", () => {
    const cases = [
      ["click", {}, "Clicking"],
      ["fill", {}, "Typing"],
      ["type", {}, "Typing"],
      ["select", {}, "Selecting"],
      ["press", {}, "Pressing a key"],
      ["upload", {}, "Uploading"],
      ["navigate", {}, "Opening a page"],
      ["scroll", { deltaY: 200 }, "Scrolling down"],
      ["scroll", { deltaY: -200 }, "Scrolling up"],
      ["snapshot", {}, "Reading the page"],
      ["screenshot", {}, "Reading the page"],
      ["list_tabs", {}, null],
      ["status", {}, null]
    ];
    for (const [action, params, label] of cases) {
      assert.equal(labelFor(action, params), label, action);
    }
  });
});

describe("createSessions", () => {
  it("reports the first action as started and the next as active", () => {
    const { sessions } = setup();
    assert.equal(sessions.begin(1), "started");
    assert.equal(sessions.begin(1), "active");
  });

  it("arms the idle timer only when every action has finished", () => {
    const { sessions, timers, expired } = setup();
    sessions.begin(1);
    sessions.begin(1);
    sessions.finish(1);
    assert.equal(timers.pending.size, 0);
    sessions.finish(1);
    timers.fireAll();
    assert.deepEqual(expired, [1]);
    assert.equal(sessions.begin(1), "started");
  });

  it("cancels the idle timer when a new action begins", () => {
    const { sessions, timers, expired } = setup();
    sessions.begin(1);
    sessions.finish(1);
    assert.equal(sessions.begin(1), "active");
    timers.fireAll();
    assert.deepEqual(expired, []);
  });

  it("refuses actions on a stopped tab until it is resumed", () => {
    const { sessions, timers, expired } = setup();
    sessions.begin(1);
    sessions.stop(1);
    assert.equal(sessions.isStopped(1), true);
    assert.equal(sessions.begin(1), "stopped");
    sessions.finish(1);
    timers.fireAll();
    assert.deepEqual(expired, []);
    sessions.resume(1);
    assert.equal(sessions.begin(1), "started");
  });

  it("remembers stopped tabs across a service worker restart", () => {
    const { sessions } = setup({ stopped: [7] });
    assert.equal(sessions.begin(7), "stopped");
    assert.deepEqual(sessions.stoppedIds(), [7]);
  });

  it("knows whether a tab has a live session", () => {
    const { sessions, timers } = setup();
    assert.equal(sessions.isActive(1), false);
    sessions.begin(1);
    sessions.finish(1);
    assert.equal(sessions.isActive(1), true);
    timers.fireAll();
    assert.equal(sessions.isActive(1), false);
  });

  it("forgets a closed tab", () => {
    const { sessions, timers, expired } = setup({ stopped: [7] });
    sessions.begin(1);
    sessions.finish(1);
    sessions.forget(1);
    sessions.forget(7);
    timers.fireAll();
    assert.deepEqual(expired, []);
    assert.deepEqual(sessions.stoppedIds(), []);
  });
});
