// Input: mouse, keyboard, forms, uploads, scrolling and screenshots.
(() => {
  // Input types that Input.insertText cannot fill.
  const VALUE_ONLY = ["date", "time", "datetime-local", "month", "week", "color", "range"];

  function createActor({ session, reader, indicator }) {
    const confirmation = (target) => ({
      requiresConfirmation: true,
      reason: `Potentially irreversible action: ${target.text || target.type || target.tag}`
    });

    const mouse = (tabId, type, point, extra = {}) =>
      session.send(tabId, "Input.dispatchMouseEvent", { type, x: point.x, y: point.y, ...extra });

    // A dialog opened by an action can be reported a moment after the action returns.
    // Give it that moment, then ask something simple: that call fails with the dialog.
    async function settle(tabId) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      await session.send(tabId, "Runtime.evaluate", { expression: "0" });
    }

    // The banner must not stand between the guard, or the mouse, and the page.
    async function through(tabId, fn) {
      await indicator.passThrough(tabId, true);
      try {
        return await fn();
      } finally {
        await indicator.passThrough(tabId, false);
      }
    }

    async function resolve(tabId, { ref, x, y }) {
      if (ref) {
        const { point, info } = await reader.locate(tabId, ref);
        if (!point) throw new Error(`Element ${ref} is not visible.`);
        return { point, info, ref };
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
        throw new Error("Provide an element ref or non-negative x and y coordinates.");
      }
      const viewport = await evaluate(tabId, "({ width: innerWidth, height: innerHeight })");
      if (x > viewport.width || y > viewport.height) {
        throw new Error(`Coordinates are outside the ${viewport.width}x${viewport.height} CSS-pixel viewport.`);
      }
      const { hit, ...info } = await reader.hitTest(tabId, x, y);
      return { point: { x, y }, info, expected: hit };
    }

    async function evaluate(tabId, expression) {
      const { result } = await session.send(tabId, "Runtime.evaluate", { expression, returnByValue: true });
      return result.value;
    }

    const click = (tabId, { ref, x, y, button = "left", count = 1, confirmed = false }) =>
      through(tabId, async () => {
        const target = await resolve(tabId, { ref, x, y });
        const { point, info } = target;
        await indicator.pointTo(tabId, point.x, point.y);
        // The pointer glides for a moment; the page can change under it. Look again, then judge.
        const now = await reader.verifyTarget(tabId, { ...target, point });
        const risky = [info, now].find((candidate) => BAGuard.clickNeedsConfirm(candidate));
        if (risky && !confirmed) return confirmation(risky);
        await mouse(tabId, "mouseMoved", point);
        for (let clickCount = 1; clickCount <= count; clickCount += 1) {
          await mouse(tabId, "mousePressed", point, { button, clickCount });
          await mouse(tabId, "mouseReleased", point, { button, clickCount });
        }
        await indicator.click(tabId);
        await settle(tabId);
        return { clicked: ref || point };
      });

    const hover = (tabId, params) =>
      through(tabId, async () => {
        const { point } = await resolve(tabId, params);
        await indicator.pointTo(tabId, point.x, point.y);
        await mouse(tabId, "mouseMoved", point);
        return { hovered: params.ref || point };
      });

    const drag = (tabId, { from, to, confirmed = false }) =>
      through(tabId, async () => {
        const start = await resolve(tabId, from);
        const end = await resolve(tabId, to);
        await indicator.pointTo(tabId, start.point.x, start.point.y);
        const seen = [
          await reader.verifyTarget(tabId, { ...start, point: start.point }),
          await reader.verifyTarget(tabId, { ...end, point: end.point })
        ];
        const risky = [start.info, end.info, ...seen].find((info) => BAGuard.clickNeedsConfirm(info));
        if (risky && !confirmed) return confirmation(risky);
        await mouse(tabId, "mouseMoved", start.point);
        await mouse(tabId, "mousePressed", start.point, { button: "left", clickCount: 1 });
        for (let step = 1; step <= 10; step += 1) {
          const point = {
            x: start.point.x + ((end.point.x - start.point.x) * step) / 10,
            y: start.point.y + ((end.point.y - start.point.y) * step) / 10
          };
          await mouse(tabId, "mouseMoved", point, { button: "left", buttons: 1 });
        }
        await indicator.pointTo(tabId, end.point.x, end.point.y);
        await mouse(tabId, "mouseReleased", end.point, { button: "left", clickCount: 1 });
        return { dragged: { from: start.point, to: end.point } };
      });

    // Runs in the page: focus the field and place the selection where typing should go.
    function prepare(append) {
      this.focus();
      if (this.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(this);
        if (append) range.collapse(false);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } else if (!append) {
        this.select?.();
      } else if (this.setSelectionRange && this.selectionStart !== null) {
        this.setSelectionRange(this.value.length, this.value.length);
      }
    }

    function assignValue(value) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(this, value);
      this.dispatchEvent(new Event("input", { bubbles: true }));
      this.dispatchEvent(new Event("change", { bubbles: true }));
    }

    async function key(tabId, parsed) {
      await session.send(tabId, "Input.dispatchKeyEvent", { type: parsed.text ? "keyDown" : "rawKeyDown", ...parsed });
      const { text, commands, ...up } = parsed;
      await session.send(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...up });
    }

    const PASSWORD = "Password fields are intentionally blocked. (password-blocked)";

    async function write(tabId, ref, value, append) {
      const { node, info, point } = await reader.locate(tabId, ref);
      if (info.type === "password") throw new Error(PASSWORD);
      const field = info.tag === "input" || info.tag === "textarea" || info.editable;
      if (!field) throw new Error(`Element ${ref} does not accept text.`);
      if (point) await indicator.pointTo(tabId, point.x, point.y);
      if (VALUE_ONLY.includes(info.type)) {
        await reader.call(tabId, node.sessionId, node.backendNodeId, assignValue, [value]);
      } else {
        await reader.call(tabId, node.sessionId, node.backendNodeId, prepare, [append]);
        // A page can move focus on us; never let the text land in a password field.
        if ((await reader.focused(tabId)).type === "password") throw new Error(PASSWORD);
        if (value) await session.send(tabId, "Input.insertText", { text: value });
        else if (!append) await key(tabId, BAKeys.parseKey("Backspace"));
      }
      const after = await reader.locate(tabId, ref);
      return { value: after.info.editable ? after.info.text : after.info.value };
    }

    async function select(tabId, ref, value) {
      const { node, info, point } = await reader.locate(tabId, ref);
      if (info.tag !== "select") throw new Error("not-select");
      if (point) await indicator.pointTo(tabId, point.x, point.y);
      return reader.call(tabId, node.sessionId, node.backendNodeId, function (next) {
        this.value = next;
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return { value: this.value };
      }, [value]);
    }

    async function press(tabId, { key: input, confirmed = false }) {
      const parsed = BAKeys.parseKey(input);
      const target = await reader.focused(tabId);
      if (target.type === "password" && parsed.text && parsed.key !== "Enter") throw new Error(PASSWORD);
      if (BAGuard.keyNeedsConfirm(parsed, target) && !confirmed) return confirmation(target);
      await key(tabId, parsed);
      await settle(tabId);
      return { pressed: input };
    }

    async function upload(tabId, ref, files) {
      if (!Array.isArray(files) || files.length === 0) throw new Error("At least one file is required.");
      const { node, point } = await reader.locate(tabId, ref);
      if (point) await indicator.pointTo(tabId, point.x, point.y);
      await session.send(tabId, "DOM.setFileInputFiles", { backendNodeId: node.backendNodeId, files }, node.sessionId);
      return { uploaded: files.map((file) => file.split("/").pop()) };
    }

    async function scroll(tabId, { deltaY = 0, deltaX = 0, ref }) {
      if (ref) {
        const { node } = await reader.locate(tabId, ref);
        return reader.call(tabId, node.sessionId, node.backendNodeId, function (x, y) {
          let el = this;
          while (el && !(el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) el = el.parentElement;
          (el || document.scrollingElement).scrollBy({ left: x, top: y, behavior: "instant" });
          return { scrollX: (el || document.scrollingElement).scrollLeft, scrollY: (el || document.scrollingElement).scrollTop };
        }, [Number(deltaX), Number(deltaY)]);
      }
      return evaluate(
        tabId,
        `window.scrollBy({left: ${Number(deltaX)}, top: ${Number(deltaY)}, behavior: "instant"}); ({scrollX, scrollY})`
      );
    }

    const viewportOf = (tabId) =>
      evaluate(tabId, "({width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio, x: scrollX, y: scrollY})");

    async function capture(tabId, clip) {
      const { data } = await session.send(tabId, "Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
        ...(clip && { clip })
      });
      const { x, y, ...viewport } = await viewportOf(tabId);
      return { data, mimeType: "image/png", viewport };
    }

    return {
      click,
      hover,
      drag,
      fill: (tabId, ref, value) => write(tabId, ref, value, false),
      type: (tabId, ref, value) => write(tabId, ref, value, true),
      select,
      press,
      upload,
      scroll,
      screenshot: (tabId) => indicator.whileHidden(tabId, () => capture(tabId)),
      zoom: (tabId, { x, y, width, height }) =>
        indicator.whileHidden(tabId, async () => {
          const view = await viewportOf(tabId);
          return capture(tabId, { x: view.x + x, y: view.y + y, width, height, scale: 2 });
        }),
      // A small frame for recording, with the overlay left visible.
      async frame(tabId) {
        const view = await viewportOf(tabId);
        const scale = Math.min(1, 800 / view.width) / view.deviceScaleFactor;
        return capture(tabId, { x: view.x, y: view.y, width: view.width, height: view.height, scale });
      }
    };
  }

  const api = { createActor };
  globalThis.BAActor = api;
  if (typeof module !== "undefined") module.exports = api;
})();
