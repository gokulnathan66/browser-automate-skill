// Draws the overlay through the debugger. Feedback is best effort: nothing here throws.
(() => {
  const WORLD = "browserAutomate";
  const BINDING = "__browserAutomateStop";
  const GLIDE_MS = 300;

  const MARKS = "agentMarks";
  const GROUP_TITLE = "\u23F3 Agent";

  function createIndicator({ sendRaw, browser = globalThis.chrome, idleMs = 30_000, timeoutMs = 1000 }) {
    const worlds = new Map(); // tabId -> execution context id
    const labels = new Map(); // tabId -> last label, to redraw after navigation
    let writes = Promise.resolve();

    // tabId -> id of the group we created, or null. Stored so a restarted worker can clean up.
    const readMarks = async () => (await browser.storage.session.get(MARKS))[MARKS] || {};
    function updateMarks(change) {
      writes = writes
        .then(async () => {
          const marks = await readMarks();
          await change(marks);
          await browser.storage.session.set({ [MARKS]: marks });
        })
        .catch(() => {});
      return writes;
    }

    const markTab = (tabId) =>
      updateMarks(async (marks) => {
        if (tabId in marks) return;
        marks[tabId] = null;
        // A tab the person already grouped is left exactly as it is.
        if ((await browser.tabs.get(tabId)).groupId !== -1) return;
        const groupId = await browser.tabs.group({ tabIds: tabId });
        marks[tabId] = groupId;
        await browser.tabGroups.update(groupId, { title: GROUP_TITLE, color: "blue" });
      });

    const unmarkTab = (tabId) =>
      updateMarks(async (marks) => {
        const groupId = marks[tabId];
        delete marks[tabId];
        if (groupId == null) return;
        if ((await browser.tabs.get(tabId)).groupId === groupId) await browser.tabs.ungroup(tabId);
      });

    async function createWorld(tabId) {
      await sendRaw(tabId, "Runtime.enable");
      await sendRaw(tabId, "Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
      const { frameTree } = await sendRaw(tabId, "Page.getFrameTree");
      const { executionContextId } = await sendRaw(tabId, "Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: WORLD
      });
      worlds.set(tabId, executionContextId);
      return executionContextId;
    }

    async function evaluate(tabId, expression) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const contextId = worlds.get(tabId) ?? (await createWorld(tabId));
          const { exceptionDetails } = await sendRaw(tabId, "Runtime.evaluate", {
            expression,
            contextId
          });
          if (!exceptionDetails) return;
        } catch {
          // A navigation destroys the world; build a new one and try once more.
        }
        worlds.delete(tabId);
      }
    }

    function bounded(promise) {
      let timer;
      const limit = new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      return Promise.race([promise.catch(() => {}), limit]).finally(() => clearTimeout(timer));
    }

    // draw() puts the overlay up first; touch() only talks to one that is already there.
    const draw = (tabId, calls) => {
      const options = JSON.stringify({ bindingName: BINDING, idleMs });
      const install = globalThis.BAOverlayPage.install.toString();
      return bounded(evaluate(tabId, `(${install})(${options});${calls}`));
    };
    const touch = (tabId, call) => bounded(evaluate(tabId, `window.__baOverlay?.${call}`));

    return {
      stopBindingName: BINDING,
      async begin(tabId, label) {
        labels.set(tabId, label);
        await bounded(markTab(tabId));
        await this.redraw(tabId);
      },
      redraw: (tabId) =>
        draw(
          tabId,
          `__baOverlay.show();__baOverlay.markIcon();__baOverlay.label(${JSON.stringify(labels.get(tabId) ?? "")})`
        ),
      async pointTo(tabId, x, y) {
        await draw(tabId, `__baOverlay.moveTo(${Number(x)}, ${Number(y)})`);
        await new Promise((resolve) => setTimeout(resolve, GLIDE_MS));
      },
      click: (tabId) => touch(tabId, "ripple()"),
      passThrough: (tabId, on) => touch(tabId, `passThrough(${Boolean(on)})`),
      async whileHidden(tabId, fn) {
        await touch(tabId, "hide()");
        try {
          return await fn();
        } finally {
          await touch(tabId, "show()");
        }
      },
      async end(tabId) {
        labels.delete(tabId);
        await touch(tabId, "remove()");
        await unmarkTab(tabId);
      },
      // Clean up whatever a previous service worker left on screen.
      async endAll() {
        for (const tabId of Object.keys(await readMarks())) await this.end(Number(tabId));
      },
      forget: (tabId) => void worlds.delete(tabId)
    };
  }

  const api = { createIndicator };
  globalThis.BAIndicator = api;
  if (typeof module !== "undefined") module.exports = api;
})();
