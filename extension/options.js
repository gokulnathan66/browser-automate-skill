const box = document.querySelector("#javascript");
chrome.storage.local.get("allowJavascript").then(({ allowJavascript }) => {
  box.checked = Boolean(allowJavascript);
});
box.addEventListener("change", () => chrome.storage.local.set({ allowJavascript: box.checked }));
