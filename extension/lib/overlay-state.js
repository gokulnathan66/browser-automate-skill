// Pure state for the on-page feedback: no chrome.* calls, so Node can test it.
(() => {
  const LABELS = {
    click: "Clicking",
    fill: "Typing",
    type: "Typing",
    select: "Selecting",
    press: "Pressing a key",
    upload: "Uploading",
    navigate: "Opening a page",
    snapshot: "Reading the page",
    screenshot: "Reading the page",
    get_text: "Reading the page",
    find: "Reading the page",
    zoom: "Zooming",
    hover: "Hovering",
    drag: "Dragging",
    wait: "Waiting",
    resize: "Resizing the window",
    tab_switch: "Switching tabs",
    javascript: "Running a script"
  };

  function labelFor(action, params = {}) {
    if (action === "scroll") return params.deltaY < 0 ? "Scrolling up" : "Scrolling down";
    return LABELS[action] ?? null;
  }

  function createSessions({
    idleMs = 30_000,
    stopped = [],
    onExpire,
    setTimer = setTimeout,
    clearTimer = clearTimeout
  }) {
    const stoppedTabs = new Set(stopped);
    const active = new Map(); // tabId -> { running: number, timer: id | null }

    function drop(tabId) {
      const session = active.get(tabId);
      if (session?.timer != null) clearTimer(session.timer);
      active.delete(tabId);
    }

    function begin(tabId) {
      if (stoppedTabs.has(tabId)) return "stopped";
      const session = active.get(tabId);
      if (!session) {
        active.set(tabId, { running: 1, timer: null });
        return "started";
      }
      if (session.timer != null) clearTimer(session.timer);
      session.timer = null;
      session.running += 1;
      return "active";
    }

    function finish(tabId) {
      const session = active.get(tabId);
      if (!session) return;
      session.running -= 1;
      if (session.running > 0) return;
      session.timer = setTimer(() => {
        active.delete(tabId);
        onExpire?.(tabId);
      }, idleMs);
    }

    function stop(tabId) {
      drop(tabId);
      stoppedTabs.add(tabId);
    }

    return {
      begin,
      finish,
      stop,
      resume: (tabId) => void stoppedTabs.delete(tabId),
      forget(tabId) {
        drop(tabId);
        stoppedTabs.delete(tabId);
      },
      isActive: (tabId) => active.has(tabId),
      isStopped: (tabId) => stoppedTabs.has(tabId),
      stoppedIds: () => [...stoppedTabs]
    };
  }

  const api = { labelFor, createSessions };
  globalThis.BAOverlayState = api;
  if (typeof module !== "undefined") module.exports = api;
})();
