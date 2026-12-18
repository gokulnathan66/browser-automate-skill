// Turns "Enter" or "Meta+a" into the data Chrome needs to behave like a real key press. Pure.
(() => {
  const KEYS = {
    Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Home: 36, End: 35,
    PageUp: 33, PageDown: 34, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, " ": 32
  };
  const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
  // Paste is left out on purpose: it would put the clipboard into the page.
  const COMMANDS = { a: "selectAll", z: "undo" };

  const BROWSER_SHORTCUTS = new Set(["w", "t", "n", "q"]);

  function parseKey(input) {
    const parts = String(input) === " " ? [" "] : String(input).split("+");
    let key = parts.pop();
    if (key === "Space") key = " ";
    let modifiers = 0;
    for (const part of parts) {
      if (!Object.hasOwn(MODIFIERS, part)) throw new Error(`Unsupported key: ${input}`);
      modifiers |= MODIFIERS[part];
    }
    // These would close, open or quit browser windows, which no page action should do.
    if (modifiers & (MODIFIERS.Control | MODIFIERS.Meta) && BROWSER_SHORTCUTS.has(key.toLowerCase())) {
      throw new Error(`Unsupported key: ${input}`);
    }
    const named = Object.hasOwn(KEYS, key);
    const character = /^[a-z0-9]$/i.test(key) && modifiers !== 0;
    if (!named && !character) throw new Error(`Unsupported key: ${input}`);

    const upper = key.toUpperCase();
    const parsed = {
      key,
      code: key === " " ? "Space" : named ? key : /\d/.test(key) ? `Digit${key}` : `Key${upper}`,
      windowsVirtualKeyCode: named ? KEYS[key] : upper.charCodeAt(0),
      modifiers
    };
    const shortcut = modifiers & (MODIFIERS.Control | MODIFIERS.Meta);
    if (!shortcut) {
      if (key === "Enter") parsed.text = "\r";
      else if (key === " " || character) parsed.text = modifiers & MODIFIERS.Shift ? upper : key;
    } else if (COMMANDS[key.toLowerCase()]) {
      parsed.commands = [COMMANDS[key.toLowerCase()]];
    }
    return parsed;
  }

  const api = { parseKey };
  globalThis.BAKeys = api;
  if (typeof module !== "undefined") module.exports = api;
})();
