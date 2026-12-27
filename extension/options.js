const box = document.querySelector("#javascript");
chrome.storage.local.get("allowJavascript").then(({ allowJavascript }) => {
  box.checked = Boolean(allowJavascript);
});
box.addEventListener("change", () => chrome.storage.local.set({ allowJavascript: box.checked }));

const label = document.querySelector("#label");
chrome.storage.local.get("profileLabel").then(({ profileLabel = "" }) => {
  label.value = profileLabel;
});
label.addEventListener("change", () => chrome.storage.local.set({ profileLabel: label.value.trim() }));
