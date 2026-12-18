// Decides which activations need the person's confirmation. Pure.
(() => {
  const DANGEROUS =
    /\b(apply|submit|publish|send|pay|purchase|buy|delete|remove|sign out|log out|change password|confirm order|place order|checkout|transfer|donate|unsubscribe|post)\b/i;

  const clickNeedsConfirm = (target) =>
    Boolean(target.submits || target.type === "submit" || DANGEROUS.test(target.text || ""));

  const ACTIVATING_ROLES = ["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "checkbox", "switch", "radio"];

  const activatable = (target) =>
    ["button", "a", "summary"].includes(target.tag) ||
    ACTIVATING_ROLES.includes(target.role) ||
    (target.tag === "input" && ["button", "submit", "image", "reset", "checkbox", "radio"].includes(target.type));

  function keyNeedsConfirm(key, target) {
    const enter = key.key === "Enter";
    if (!enter && key.key !== " ") return false;
    // Control/Command+Enter sends in most editors.
    if (enter && key.modifiers & 6) return true;
    if (activatable(target)) return clickNeedsConfirm(target);
    if (enter && target.tag === "input" && target.inForm) {
      // A GET form is a search; anything else changes something.
      return target.formMethod !== "get" || DANGEROUS.test(target.formSubmitText || "");
    }
    return false;
  }

  const api = { clickNeedsConfirm, keyNeedsConfirm };
  globalThis.BAGuard = api;
  if (typeof module !== "undefined") module.exports = api;
})();
