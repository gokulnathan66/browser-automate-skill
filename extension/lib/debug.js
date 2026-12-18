// Bounded console and network history per tab. Pure: it is fed debugger events.
(() => {
  const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie)$|token|secret|api-?key|session|csrf|xsrf/i;
  const SECRET_PARAM = /([?&#](?:[^=&#]*(?:token|key|secret|password|passwd|pwd|session|signature|sig|auth|code|jwt|bearer|credential)[^=&#]*)=)[^&#]*/gi;

  const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
  const USERINFO = /(\/\/)[^/\s@]*:[^/\s@]*@/g;

  const redactText = (text) => String(text).replace(JWT, "[redacted]").replace(USERINFO, "$1[redacted]@");
  const redactUrl = (url) => redactText(String(url).replace(SECRET_PARAM, "$1[redacted]")).slice(0, 1000);

  function redactHeaders(headers = {}) {
    return Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        SECRET_HEADER.test(name) ? "[redacted]" : redactUrl(value)
      ])
    );
  }

  function createDebugLog({ limit = 200 } = {}) {
    const tabs = new Map(); // tabId -> { origin, console: [], network: Map }

    function state(tabId) {
      if (!tabs.has(tabId)) tabs.set(tabId, { origin: null, console: [], network: new Map() });
      return tabs.get(tabId);
    }

    function record(tabId, level, text) {
      const messages = state(tabId).console;
      messages.push({ level, text: redactText(text).slice(0, 2000) });
      if (messages.length > limit) messages.shift();
    }

    function onEvent(tabId, method, params, { mainFrame } = {}) {
      if (method === "Runtime.consoleAPICalled") {
        const text = params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(" ");
        record(tabId, params.type === "warning" ? "warn" : params.type, text);
      } else if (method === "Runtime.exceptionThrown") {
        const { exceptionDetails: details } = params;
        record(tabId, "error", details.exception?.description || details.text);
      } else if (method === "Network.requestWillBeSent") {
        const current = state(tabId);
        if (params.type === "Document" && params.frameId === mainFrame) {
          const { origin } = new URL(params.request.url);
          if (current.origin && current.origin !== origin) {
            current.console.length = 0;
            current.network.clear();
          }
          current.origin = origin;
        }
        current.network.set(params.requestId, {
          method: params.request.method,
          url: redactUrl(params.request.url),
          type: params.type,
          status: null,
          headers: redactHeaders(params.request.headers)
        });
        if (current.network.size > limit) current.network.delete(current.network.keys().next().value);
      } else if (method === "Network.responseReceived") {
        const entry = state(tabId).network.get(params.requestId);
        if (entry) entry.status = params.response.status;
      } else if (method === "Network.loadingFailed") {
        const entry = state(tabId).network.get(params.requestId);
        if (entry) entry.error = params.errorText;
      }
    }

    const matching = (entries, filter, text) =>
      filter ? entries.filter((entry) => text(entry).toLowerCase().includes(filter.toLowerCase())) : entries;

    return {
      onEvent,
      console: (tabId, filter) => matching(tabs.get(tabId)?.console ?? [], filter, (m) => m.text),
      network: (tabId, filter) =>
        matching([...(tabs.get(tabId)?.network.values() ?? [])], filter, (n) => n.url),
      forget: (tabId) => void tabs.delete(tabId)
    };
  }

  const api = { createDebugLog, redactUrl };
  globalThis.BADebug = api;
  if (typeof module !== "undefined") module.exports = api;
})();
