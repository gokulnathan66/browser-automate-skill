// The on-page overlay. install() is injected into the page as source text, so it must
// not reference anything outside its own body.
(() => {
  function install({ bindingName, idleMs }) {
    const HOST = "data-browser-automate-overlay";
    if (window.__baOverlay?.attached()) return;
    document.querySelectorAll(`[${HOST}]`).forEach((stale) => stale.remove());

    const host = document.createElement("div");
    host.setAttribute(HOST, "");
    host.setAttribute("aria-hidden", "true");
    // Inline !important beats any !important rule a page's own stylesheet can carry.
    let shown = true;
    function pin() {
      const rules = {
        position: "fixed", inset: "0", "z-index": "2147483647", "pointer-events": "none",
        display: shown ? "block" : "none", visibility: "visible", opacity: "1",
        transform: "none", clip: "auto", "clip-path": "none", filter: "none", width: "auto", height: "auto"
      };
      for (const [name, value] of Object.entries(rules)) host.style.setProperty(name, value, "important");
      pinned = host.getAttribute("style");
    }
    let pinned = null;
    pin();
    const root = host.attachShadow({ mode: "closed" });

    // Constructed stylesheets are not blocked by a page's Content Security Policy.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      * { box-sizing: border-box; font: 600 14px/1.2 system-ui, sans-serif; }
      .frame { position: fixed; inset: 0; border: 3px solid #4f6bed;
        box-shadow: inset 0 0 18px rgba(79,107,237,.55); }
      .banner { position: fixed; top: 0; left: 50%; transform: translateX(-50%);
        display: flex; gap: 16px; align-items: center; padding: 9px 10px 9px 16px;
        background: #4f6bed; color: #fff; border-radius: 0 0 12px 12px; white-space: nowrap; }
      button { pointer-events: auto; cursor: pointer; border: 0; border-radius: 8px;
        padding: 6px 12px; background: #14161f; color: #fff; }
      .pointer { position: fixed; left: 0; top: 0; display: none;
        transition: transform .3s ease-out; }
      .label { position: absolute; left: 18px; top: 24px; padding: 5px 10px; border-radius: 8px;
        background: #4f6bed; color: #fff; white-space: nowrap; }
      .label:empty { display: none; }
      .ripple { position: fixed; width: 36px; height: 36px; margin: -18px 0 0 -18px;
        border: 3px solid #4f6bed; border-radius: 50%; animation: ripple .5s ease-out forwards; }
      @keyframes ripple { from { transform: scale(.2); opacity: 1 } to { transform: scale(1.4); opacity: 0 } }
    `);
    root.adoptedStyleSheets = [sheet];

    function element(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    const banner = element("div", "banner", "");
    const stop = element("button", "", "\u25A0 Stop");
    stop.type = "button";
    stop.tabIndex = -1; // the page's own focus order stays untouched
    stop.addEventListener("click", (event) => {
      if (event.isTrusted) window[bindingName]?.("stop");
    });
    banner.append(element("span", "", "Agent is working here"), stop);

    const pointer = element("div", "pointer");
    const SVG = "http://www.w3.org/2000/svg";
    const arrow = document.createElementNS(SVG, "svg");
    arrow.setAttribute("width", "24");
    arrow.setAttribute("height", "24");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", "M2 2 L22 10 L13 13 L10 22 Z");
    path.setAttribute("fill", "#4f6bed");
    path.setAttribute("stroke", "#fff");
    path.setAttribute("stroke-width", "2");
    arrow.append(path);
    const label = element("div", "label");
    pointer.append(arrow, label);

    root.append(element("div", "frame"), banner, pointer);
    document.documentElement.append(host);

    // A page can remove the host or restyle it; the person's Stop button must survive both.
    const guard = new MutationObserver(() => {
      if (!host.isConnected) document.documentElement.append(host);
      if (host.getAttribute("style") !== pinned) pin(); // only when the page changed it
    });
    guard.observe(document.documentElement, { childList: true });
    guard.observe(host, { attributes: true });

    let position = null;
    let expiry = null;
    let savedIcons = null;
    let iconMark = null;

    function remove() {
      clearTimeout(expiry);
      guard.disconnect();
      host.remove();
      if (iconMark) {
        iconMark.remove();
        savedIcons.forEach((icon) => document.head.append(icon));
        iconMark = null;
      }
      delete window.__baOverlay;
    }

    // If the service worker dies, nothing else would take the overlay down.
    function alive() {
      clearTimeout(expiry);
      expiry = setTimeout(remove, idleMs + 15_000);
    }

    const actions = {
      show() {
        shown = true;
        pin();
      },
      hide() {
        shown = false;
        pin();
      },
      label(text) {
        label.textContent = text || "";
      },
      moveTo(x, y) {
        position = { x, y };
        pointer.style.display = "block";
        pointer.style.transform = `translate(${x}px, ${y}px)`;
      },
      ripple() {
        if (!position) return;
        const ring = element("div", "ripple");
        ring.style.left = `${position.x}px`;
        ring.style.top = `${position.y}px`;
        ring.addEventListener("animationend", () => ring.remove());
        root.append(ring);
      },
      passThrough(on) {
        stop.style.pointerEvents = on ? "none" : "auto";
      },
      markIcon() {
        if (iconMark || !document.head) return;
        savedIcons = [...document.querySelectorAll('link[rel~="icon"]')];
        savedIcons.forEach((icon) => icon.remove());
        iconMark = element("link");
        iconMark.rel = "icon";
        iconMark.href =
          "data:image/svg+xml," +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
              '<path d="M2 2 L22 10 L13 13 L10 22 Z" fill="#4f6bed"/></svg>'
          );
        document.head.append(iconMark);
      }
    };

    const api = { remove, attached: () => host.isConnected };
    for (const [name, action] of Object.entries(actions)) {
      api[name] = (...args) => {
        alive();
        action(...args);
      };
    }
    window.__baOverlay = api;
    alive();
  }

  const api = { install };
  globalThis.BAOverlayPage = api;
  if (typeof module !== "undefined") module.exports = api;
})();
