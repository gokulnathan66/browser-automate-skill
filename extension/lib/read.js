// Reads pages through the accessibility tree, across shadow roots and frames.
(() => {
  const ROLES = new Set([
    "button", "link", "textbox", "searchbox", "checkbox", "radio", "tab", "combobox", "listbox",
    "menuitem", "menuitemcheckbox", "menuitemradio", "switch", "slider", "spinbutton"
  ]);
  const MAX_CONTROLS = 250;
  const PAGE_TEXT = 16_000;

  function findMatches(controls, query, limit = 20) {
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    return controls
      .filter((c) => {
        const haystack = `${c.role} ${c.name} ${c.value}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .slice(0, limit);
  }

  // Runs in the page with `this` set to a node; describes the control it belongs to.
  function describeNode() {
    const CONTROL =
      'button,a[href],input,select,textarea,summary,label,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[contenteditable]';
    const start = this.nodeType === 1 ? this : this.parentElement || this.parentNode?.host;
    let el = start;
    while (el && !el.matches(CONTROL)) el = el.parentElement || el.getRootNode().host;
    el = el || start;
    if (el.tagName === "LABEL" && el.control) el = el.control;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const form = el.form || el.closest("form");
    const submitter = form?.querySelector('button:not([type="button"]):not([type="reset"]),input[type="submit"]');
    const buttonValue = ["button", "submit", "reset"].includes(type) ? el.value : "";
    const rect = el.getBoundingClientRect();
    return {
      tag,
      type,
      role: (el.getAttribute("role") || "").toLowerCase(),
      text: String(el.innerText || buttonValue || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt") || "").trim().slice(0, 200),
      value: type === "password" ? "[redacted]" : String(el.value ?? "").slice(0, 300),
      checked: "checked" in el ? Boolean(el.checked) : undefined,
      disabled: Boolean(el.disabled),
      href: el.href ? String(el.href).slice(0, 500) : "",
      inForm: Boolean(form),
      formMethod: form ? form.method : "",
      formSubmitText: submitter ? String(submitter.innerText || submitter.value || "").trim() : "",
      submits: Boolean(form) && (tag === "button" || tag === "input") && (el.type === "submit" || el.type === "image"),
      editable: el.isContentEditable,
      visible: rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden"
    };
  }

  function createReader(session) {
    const refs = new Map(); // tabId -> Map(ref -> { sessionId, backendNodeId })
    const names = new Map(); // tabId -> { next, byNode: Map("session:node" -> ref) }

    // A ref keeps pointing at the same element until the page navigates, so a later
    // snapshot (even from find) never silently re-aims an earlier ref at another control.
    function namesFor(tabId) {
      if (!names.has(tabId)) names.set(tabId, { next: 1 + Math.floor(Math.random() * 400), byNode: new Map() });
      return names.get(tabId);
    }

    async function call(tabId, sessionId, backendNodeId, fn, args = []) {
      const { object } = await session.send(tabId, "DOM.resolveNode", { backendNodeId }, sessionId);
      const { result, exceptionDetails } = await session.send(
        tabId,
        "Runtime.callFunctionOn",
        {
          objectId: object.objectId,
          functionDeclaration: fn.toString(),
          arguments: args.map((value) => (value?.objectId ? value : { value })),
          returnByValue: true
        },
        sessionId
      );
      if (exceptionDetails) throw new Error("The page rejected the operation.");
      return result.value;
    }

    // Accessibility nodes of every frame in the page and its cross-origin children.
    async function axNodes(tabId) {
      const tab = await session.attach(tabId);
      const nodes = [];
      const seen = new Set();
      for (const sessionId of [undefined, ...tab.children.keys()]) {
        const tree = await session.send(tabId, "Page.getFrameTree", {}, sessionId).catch(() => null);
        const pending = tree ? [tree.frameTree] : [];
        while (pending.length) {
          const { frame, childFrames = [] } = pending.shift();
          pending.push(...childFrames);
          if (seen.has(frame.id)) continue;
          const ax = await session
            .send(tabId, "Accessibility.getFullAXTree", { frameId: frame.id }, sessionId)
            .catch(() => null);
          if (!ax) continue;
          seen.add(frame.id);
          nodes.push(...ax.nodes.map((node) => ({ ...node, sessionId })));
        }
      }
      return nodes;
    }

    // Top-level viewport position of a frame session's origin.
    async function offsetOf(tabId, sessionId) {
      if (!sessionId) return { x: 0, y: 0 };
      const tab = await session.attach(tabId);
      const child = tab.children.get(sessionId);
      if (!child) throw new Error("That frame is gone; take a new snapshot.");
      const parent = child.parentSessionId;
      const owner = await session.send(tabId, "DOM.getFrameOwner", { frameId: child.frameId }, parent);
      const { model } = await session.send(tabId, "DOM.getBoxModel", { backendNodeId: owner.backendNodeId }, parent);
      const base = await offsetOf(tabId, parent);
      return { x: base.x + model.content[0], y: base.y + model.content[1] };
    }

    async function boundsOf(tabId, { sessionId, backendNodeId }) {
      const { quads } = await session.send(tabId, "DOM.getContentQuads", { backendNodeId }, sessionId);
      if (!quads?.length) return null;
      const offset = await offsetOf(tabId, sessionId);
      const xs = quads[0].filter((_value, i) => i % 2 === 0);
      const ys = quads[0].filter((_value, i) => i % 2 === 1);
      return {
        x: Math.round(Math.min(...xs) + offset.x),
        y: Math.round(Math.min(...ys) + offset.y),
        width: Math.round(Math.max(...xs) - Math.min(...xs)),
        height: Math.round(Math.max(...ys) - Math.min(...ys))
      };
    }

    function entry(tabId, ref) {
      const found = refs.get(tabId)?.get(ref);
      if (!found) throw new Error(`Element ${ref} is stale; take a new snapshot.`);
      return found;
    }

    const describe = (tabId, node) => call(tabId, node.sessionId, node.backendNodeId, describeNode);

    // Scrolls a ref into view and returns its centre in the top-level viewport.
    async function locate(tabId, ref) {
      const node = entry(tabId, ref);
      try {
        await session.send(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId: node.backendNodeId }, node.sessionId);
        const bounds = await boundsOf(tabId, node);
        const info = await describe(tabId, node);
        const point = bounds && { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        return { node, info, point };
      } catch (error) {
        if (error.dialog) throw error;
        throw new Error(`Element ${ref} is stale; take a new snapshot.`);
      }
    }

    // The node a real click at (x, y) would hit, following shadow roots and cross-origin frames.
    async function hitNode(tabId, x, y, sessionId) {
      // Chrome hit-tests in page coordinates, so add how far this frame is scrolled.
      const { cssVisualViewport: view } = await session.send(tabId, "Page.getLayoutMetrics", {}, sessionId);
      const hit = await session.send(
        tabId,
        "DOM.getNodeForLocation",
        { x: Math.round(x + view.pageX), y: Math.round(y + view.pageY) },
        sessionId
      );
      const { node } = await session.send(tabId, "DOM.describeNode", { backendNodeId: hit.backendNodeId }, sessionId);
      const tab = await session.attach(tabId);
      const child = [...tab.children].find(([, frame]) => frame.frameId === node.frameId);
      if (child && node.nodeName === "IFRAME") {
        const { model } = await session.send(tabId, "DOM.getBoxModel", { backendNodeId: hit.backendNodeId }, sessionId);
        return hitNode(tabId, x - model.content[0], y - model.content[1], child[0]);
      }
      return { sessionId, backendNodeId: hit.backendNodeId };
    }

    const hitTest = async (tabId, x, y) => {
      const hit = await hitNode(tabId, x, y);
      return { ...(await describe(tabId, hit)), hit };
    };

    // Runs in the page: is the node `target` this element, inside it, or the label of it?
    function isWithin(target) {
      for (let node = target; node; node = node.parentNode || node.host) {
        if (node === this || node.control === this) return true;
      }
      return false;
    }

    // Right before the mouse acts: make sure what is under the point is still what was chosen.
    // `ref` is checked by containment (the page may legitimately put a child on top);
    // coordinates are checked against the node first found there.
    async function verifyTarget(tabId, { ref, point, expected }) {
      const hit = await hitNode(tabId, point.x, point.y);
      let same;
      if (ref) {
        const node = entry(tabId, ref);
        if (hit.sessionId === node.sessionId) {
          const { object } = await session.send(tabId, "DOM.resolveNode", { backendNodeId: hit.backendNodeId }, hit.sessionId);
          same = await call(tabId, node.sessionId, node.backendNodeId, isWithin, [{ objectId: object.objectId }]);
        }
      } else {
        same = hit.sessionId === expected?.sessionId && hit.backendNodeId === expected?.backendNodeId;
      }
      if (!same) throw new Error(`${ref ? `Element ${ref}` : "That point"} is covered by something else; take a new snapshot.`);
      return describe(tabId, hit);
    }

    // The element that has keyboard focus, in whichever frame holds it. Read from an
    // isolated world, so a page cannot lie about it by overriding its own DOM methods.
    async function focused(tabId) {
      const tab = await session.attach(tabId);
      const expression = `(() => {
        if (!document.hasFocus()) return null;
        let el = document.activeElement;
        while (el) {
          if (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
          else if (el.tagName === "IFRAME" && el.contentDocument?.activeElement) el = el.contentDocument.activeElement;
          else break;
        }
        if (el?.tagName === "IFRAME" && !el.contentDocument) return "uninspectable";
        return el;
      })()`;
      const frames = [...[...tab.children].map(([sessionId, child]) => [sessionId, child.frameId]), [undefined, tab.mainFrame]];
      for (const [sessionId, frameId] of frames) {
        const world = await session
          .send(tabId, "Page.createIsolatedWorld", { frameId, worldName: "browserAutomateFocus" }, sessionId)
          .catch(() => null);
        if (!world) continue;
        const { result } = await session.send(
          tabId,
          "Runtime.evaluate",
          { expression, contextId: world.executionContextId },
          sessionId
        );
        if (result.value === "uninspectable") {
          // A frame whose document we cannot read: refuse rather than guess it is harmless.
          throw new Error("Cannot inspect which field has focus inside this frame; use a ref instead of a key press.");
        }
        if (!result.objectId) continue;
        const described = await session.send(
          tabId,
          "Runtime.callFunctionOn",
          { objectId: result.objectId, functionDeclaration: describeNode.toString(), returnByValue: true },
          sessionId
        );
        return described.result.value;
      }
      return { tag: "body", type: "", text: "" };
    }

    function textOf(nodes) {
      return nodes
        .filter((n) => !n.ignored && n.role?.value === "StaticText" && n.name?.value)
        .map((n) => n.name.value)
        .join("\n");
    }

    async function snapshot(tabId) {
      const nodes = await axNodes(tabId);
      const wanted = nodes.filter((n) => {
        if (n.ignored || !n.backendDOMNodeId || n.role?.value === "RootWebArea") return false;
        return ROLES.has(n.role?.value) || n.properties?.some((p) => p.name === "editable") &&
          n.properties.some((p) => p.name === "focusable" && p.value.value);
      });
      const map = new Map();
      const controls = [];
      const naming = namesFor(tabId);
      const kept = new Map();
      for (let start = 0; start < wanted.length && controls.length < MAX_CONTROLS; start += 20) {
        const batch = await Promise.all(
          wanted.slice(start, start + 20).map(async (n) => {
            const node = { sessionId: n.sessionId, backendNodeId: n.backendDOMNodeId };
            try {
              const info = await describe(tabId, node);
              const bounds = info.visible && (await boundsOf(tabId, node));
              return bounds && { node, n, info, bounds };
            } catch {
              return null; // The node disappeared while we were reading.
            }
          })
        );
        for (const item of batch) {
          if (!item || controls.length >= MAX_CONTROLS) continue;
          const { node, n, info, bounds } = item;
          const key = `${node.sessionId || ""}:${node.backendNodeId}`;
          let ref = naming.byNode.get(key);
          if (!ref) ref = `e${naming.next++}`;
          kept.set(key, ref);
          map.set(ref, node);
          controls.push({
            ref,
            tag: info.tag,
            role: n.role.value,
            type: info.type,
            name: String(n.name?.value || info.text).trim().replace(/\s+/g, " ").slice(0, 180),
            value: info.type === "password" ? "[redacted]" : String(n.value?.value ?? info.value).slice(0, 300),
            checked: info.checked,
            disabled: info.disabled,
            href: info.href,
            bounds
          });
        }
      }
      naming.byNode = kept;
      refs.set(tabId, map);
      const { url, title } = await session.tabInfo(tabId);
      return { url, title, text: textOf(nodes).slice(0, PAGE_TEXT), controls };
    }

    return {
      snapshot,
      locate,
      hitTest,
      verifyTarget,
      focused,
      call,
      async text(tabId, offset = 0, length = 20_000) {
        const full = textOf(await axNodes(tabId));
        return { total: full.length, offset, text: full.slice(offset, offset + length) };
      },
      async find(tabId, query) {
        return { matches: findMatches((await snapshot(tabId)).controls, query) };
      },
      forget: (tabId) => {
        refs.delete(tabId);
        names.delete(tabId);
      }
    };
  }

  const api = { createReader, findMatches };
  globalThis.BARead = api;
  if (typeof module !== "undefined") module.exports = api;
})();
