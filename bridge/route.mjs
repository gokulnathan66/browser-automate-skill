// Decides which Chrome profile an action goes to. Throwing refuses the action.
//
//   action     the extension action, e.g. "snapshot" or "tab_open"
//   tabId      the tab it targets, or undefined for actions such as "tab_open"
//   requested  the profile id or label the caller named, or undefined
//   connected  [{ id, label }] for the profiles connected right now
//   owners     ids of the profiles that reported tabId; they may no longer be connected
//
// Returns the id of one connected profile.
export function chooseProfile({ action, tabId, requested, connected, owners }) {
  const names = () => connected.map((profile) => profile.label || profile.id).join(", ");
  const named = requested ? connected.filter((p) => p.id === requested || p.label === requested) : [];
  if (requested && named.length === 0) {
    throw new Error(`No connected profile is called "${requested}". Connected: ${names()}.`);
  }
  if (named.length > 1) {
    throw new Error(`Several profiles share that label. Use an id: ${named.map((p) => p.id).join(", ")}.`);
  }

  if (tabId === undefined) {
    if (named.length) return named[0].id;
    if (connected.length === 1) return connected[0].id;
    throw new Error(`Several Chrome profiles are connected. Pass profile, one of: ${names()}.`);
  }

  if (owners.length === 0) throw new Error(`Unknown tab ${tabId}. Call browser_tabs first.`);
  if (owners.length > 1) {
    throw new Error(`Tab ${tabId} was reported by more than one profile. Call browser_tabs again.`);
  }
  const [owner] = owners;
  if (named.length && named[0].id !== owner) throw new Error(`That profile does not own tab ${tabId}.`);
  if (!connected.some((p) => p.id === owner)) {
    throw new Error(`The profile that owns tab ${tabId} is not connected.`);
  }
  return owner;
}
