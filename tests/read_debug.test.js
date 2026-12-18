const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { findMatches } = require("../extension/lib/read.js");
const { createDebugLog, redactUrl } = require("../extension/lib/debug.js");

const controls = [
  { ref: "e1", role: "button", name: "Save profile", value: "" },
  { ref: "e2", role: "link", name: "Saved jobs", value: "" },
  { ref: "e3", role: "textbox", name: "Headline", value: "Engineer" }
];

describe("findMatches", () => {
  it("matches every word against name, value and role", () => {
    assert.deepEqual(findMatches(controls, "save button").map((c) => c.ref), ["e1"]);
    assert.deepEqual(findMatches(controls, "engineer").map((c) => c.ref), ["e3"]);
    assert.deepEqual(findMatches(controls, "save").map((c) => c.ref), ["e1", "e2"]);
    assert.deepEqual(findMatches(controls, "missing"), []);
  });
});

const request = (id, url, extra = {}) => ({
  requestId: id, type: "Fetch", frameId: "main",
  request: { url, method: "GET", headers: {} }, ...extra
});

describe("debug log", () => {
  it("redacts credentials in headers and URLs", () => {
    const log = createDebugLog();
    log.onEvent(1, "Network.requestWillBeSent", request("1", "https://a.test/x?access_token=abc&q=1", {
      request: {
        url: "https://a.test/x?access_token=abc&q=1", method: "GET",
        headers: { Authorization: "Bearer abc", Cookie: "s=1", "X-Api-Key": "k", Accept: "*/*" }
      }
    }));
    log.onEvent(1, "Network.responseReceived", { requestId: "1", response: { status: 201 } });
    const [entry] = log.network(1);
    assert.equal(entry.status, 201);
    assert.equal(entry.headers.Authorization, "[redacted]");
    assert.equal(entry.headers.Cookie, "[redacted]");
    assert.equal(entry.headers["X-Api-Key"], "[redacted]");
    assert.equal(entry.headers.Accept, "*/*");
    assert.doesNotMatch(entry.url, /abc/);
    assert.match(redactUrl("https://a.test/#id_token=zzz"), /redacted/);
  });

  it("records console messages and errors, filtered and bounded", () => {
    const log = createDebugLog({ limit: 3 });
    for (const text of ["one", "two", "three", "four"]) {
      log.onEvent(1, "Runtime.consoleAPICalled", { type: "log", args: [{ value: text }] });
    }
    log.onEvent(1, "Runtime.exceptionThrown", { exceptionDetails: { text: "Uncaught boom" } });
    assert.deepEqual(log.console(1).map((m) => m.text), ["three", "four", "Uncaught boom"]);
    assert.deepEqual(log.console(1, "boom").map((m) => m.level), ["error"]);
    assert.deepEqual(log.console(2), []);
  });

  it("clears when the page moves to another site", () => {
    const log = createDebugLog();
    const page = (id, url) => request(id, url, { type: "Document" });
    log.onEvent(1, "Network.requestWillBeSent", page("1", "https://a.test/"), { mainFrame: "main" });
    log.onEvent(1, "Network.requestWillBeSent", page("2", "https://a.test/next"), { mainFrame: "main" });
    assert.equal(log.network(1).length, 2);
    log.onEvent(1, "Network.requestWillBeSent", page("3", "https://b.test/"), { mainFrame: "main" });
    assert.deepEqual(log.network(1).map((n) => n.url), ["https://b.test/"]);
  });
});

describe("redaction gaps", () => {
  it("hides signatures, bearer values, URL passwords and bare JWTs", () => {
    assert.doesNotMatch(redactUrl("https://a.test/x?sig=abc&jwt=def&pwd=ghi&bearer=jkl"), /abc|def|ghi|jkl/);
    assert.doesNotMatch(redactUrl("https://user:hunter2@a.test/"), /hunter2/);
    const log = createDebugLog();
    log.onEvent(1, "Runtime.consoleAPICalled", {
      type: "log",
      args: [{ value: "token " + ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join(".") + " here" }]
    });
    assert.doesNotMatch(JSON.stringify(log.console(1)), /eyJhbGci/);
  });
});
