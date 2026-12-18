// Debugger sessions: attach, cross-origin frames, dialogs and events.
(() => {
  class DialogOpened extends Error {
    constructor(dialog) {
      super(`A dialog is open: ${dialog.type} "${dialog.message}". Use browser_dialog.`);
      this.dialog = dialog;
    }
  }

  function createSession({ browser, assertAllowed, debugLog }) {
    const tabs = new Map(); // tabId -> { children, dialog, waiters, mainFrame, ready }
    const listeners = [];
    const FRAMES = {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: "iframe", exclude: false }]
    };

    const target = (tabId, sessionId) => (sessionId ? { tabId, sessionId } : { tabId });
    const raw = (tabId, method, params = {}, sessionId) =>
      browser.debugger.sendCommand(target(tabId, sessionId), method, params);

    async function enable(tabId, sessionId) {
      for (const domain of ["Page", "DOM", "Runtime", "Network"]) {
        await raw(tabId, `${domain}.enable`, {}, sessionId).catch(() => {});
      }
      await raw(tabId, "Target.setAutoAttach", FRAMES, sessionId).catch(() => {});
    }

    function attach(tabId) {
      let tab = tabs.get(tabId);
      if (!tab) {
        tab = { children: new Map(), dialog: null, waiters: new Set(), mainFrame: null };
        tabs.set(tabId, tab);
        tab.ready = (async () => {
          await browser.debugger.attach({ tabId }, "1.3");
          await enable(tabId);
          const { frameTree } = await raw(tabId, "Page.getFrameTree");
          tab.mainFrame = frameTree.frame.id;
        })().catch((error) => {
          tabs.delete(tabId);
          throw error;
        });
      }
      return tab.ready.then(() => tab);
    }

    // A command that opens a dialog never returns until it closes, so the dialog wins the race.
    async function send(tabId, method, params = {}, sessionId) {
      await assertAllowed(tabId);
      const tab = await attach(tabId);
      if (tab.dialog) throw new DialogOpened(tab.dialog);
      let waiter;
      const dialog = new Promise((_resolve, reject) => {
        waiter = (opened) => reject(new DialogOpened(opened));
        tab.waiters.add(waiter);
      });
      try {
        return await Promise.race([raw(tabId, method, params, sessionId), dialog]);
      } finally {
        tab.waiters.delete(waiter);
      }
    }

    browser.debugger.onEvent.addListener(({ tabId, sessionId }, method, params) => {
      const tab = tabs.get(tabId);
      if (!tab) return;
      if (method === "Target.attachedToTarget") {
        tab.children.set(params.sessionId, {
          frameId: params.targetInfo.targetId,
          parentSessionId: sessionId
        });
        enable(tabId, params.sessionId).catch(() => {});
      } else if (method === "Target.detachedFromTarget") {
        tab.children.delete(params.sessionId);
      } else if (method === "Page.javascriptDialogOpening") {
        tab.dialog = { type: params.type, message: params.message };
        tab.dialogSession = sessionId; // the frame that must answer it
        tab.waiters.forEach((reject) => reject(tab.dialog));
      } else if (method === "Page.javascriptDialogClosed") {
        tab.dialog = null;
        tab.dialogSession = undefined;
      } else if (method === "Page.frameNavigated" && params.frame.id === tab.mainFrame) {
        listeners.forEach((listener) => listener(tabId, "mainNavigated", {}));
      }
      debugLog.onEvent(tabId, method, params, { mainFrame: tab.mainFrame });
      listeners.forEach((listener) => listener(tabId, method, params));
    });

    browser.debugger.onDetach.addListener(({ tabId }) => {
      tabs.delete(tabId);
      listeners.forEach((listener) => listener(tabId, "detached", {}));
    });

    return {
      attach,
      send,
      async raw(tabId, method, params) {
        await attach(tabId);
        return raw(tabId, method, params);
      },
      async closeDialog(tabId, accept, promptText) {
        await assertAllowed(tabId);
        const tab = await attach(tabId);
        if (!tab.dialog) throw new Error("No dialog is open.");
        const { type, message } = tab.dialog;
        await raw(tabId, "Page.handleJavaScriptDialog", { accept, promptText }, tab.dialogSession);
        tab.dialog = null;
        tab.dialogSession = undefined;
        return { dialog: { type, message }, accepted: accept };
      },
      onEvent: (listener) => listeners.push(listener),
      forget: (tabId) => void tabs.delete(tabId)
    };
  }

  const api = { createSession, DialogOpened };
  globalThis.BASession = api;
  if (typeof module !== "undefined") module.exports = api;
})();
