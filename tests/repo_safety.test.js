const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
const scripts = path.join(root, "skills/browser-automate/scripts");
const extension = path.join(root, "extension");

describe("repo safety", () => {
  it("cleanup.sh does not use pkill -f", () => {
    const body = fs.readFileSync(path.join(scripts, "cleanup.sh"), "utf8");
    assert.equal(body.includes("pkill -f"), false);
  });

  it("resolve_playwright does not read npx cache", () => {
    const body = fs.readFileSync(path.join(scripts, "resolve_playwright.js"), "utf8");
    assert.equal(body.includes("_npx"), false);
  });

  it("list_profiles.py output has no cookie values", () => {
    const chromeFixture = path.join(root, "tests/fixtures/chrome");
    const out = execSync(`python3 "${path.join(scripts, "list_profiles.py")}" --site example.com`, {
      encoding: "utf8",
      env: { ...process.env, BROWSER_AUTOMATE_CHROME_DIR: chromeFixture },
    });
    assert.match(out, /cookies:/);
    assert.match(out, /_example/);
    assert.doesNotMatch(out, /plaintext-should-never-print/);
    assert.doesNotMatch(out, /=[A-Za-z0-9._-]{20,}/);
  });

  it("rejects invalid profile folder names", () => {
    const cmd = `source "${path.join(scripts, "session_common.sh")}" && validate_profile_folder '../Default'`;
    assert.throws(() => execSync(`bash -c '${cmd}'`, { stdio: "pipe" }), /Invalid profile/);
  });

  it("rejects non-http start URLs", () => {
    const cmd = `source "${path.join(scripts, "session_common.sh")}" && validate_start_url 'file:///etc/passwd'`;
    assert.throws(() => execSync(`bash -c '${cmd}'`, { stdio: "pipe" }), /http or https/);
  });

  it("does not request cookie or browsing-history permissions", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(extension, "manifest.json"), "utf8")
    );
    assert.equal(manifest.permissions.includes("cookies"), false);
    assert.equal(manifest.permissions.includes("history"), false);
    assert.equal(manifest.permissions.includes("tabGroups"), true);
    assert.deepEqual(manifest.host_permissions, ["http://127.0.0.1/*"]);
  });

  it("keeps generated extension pairing config out of git", () => {
    const ignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
    assert.match(ignore, /^extension\/config\.js$/m);
    const example = fs.readFileSync(path.join(extension, "config.example.js"), "utf8");
    assert.doesNotMatch(example, /[a-f0-9]{32,}/i);
  });

  it("enables http tabs automatically and blocks password fields", () => {
    const lib = path.join(extension, "lib");
    const worker = [path.join(extension, "service-worker.js"), ...fs.readdirSync(lib).map((f) => path.join(lib, f))]
      .map((file) => fs.readFileSync(file, "utf8"))
      .join("\n");
    assert.match(worker, /Only http and https pages can be controlled/);
    assert.match(worker, /enabledTabs\.add\(tab\.id\)/);
    assert.match(worker, /password-blocked/);
    assert.match(worker, /requiresConfirmation/);
    assert.doesNotMatch(worker, /chrome\.cookies/);
  });
});
