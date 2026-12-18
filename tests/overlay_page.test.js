const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");
const { install } = require("../extension/lib/overlay-page.js");

const options = { bindingName: "__baStop", idleMs: 30_000 };
const missing = !fs.existsSync(chromium.executablePath()) && "Chromium is not installed";

describe("page overlay", { skip: missing }, () => {
  let browser;
  let page;
  before(async () => {
    browser = await chromium.launch();
  });
  after(async () => browser.close());
  beforeEach(async () => {
    page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.setContent(`<link rel="icon" href="data:,original">
      <style>body{margin:0}button{position:fixed;inset:0;width:100%;height:100%}</style>
      <button id="under" onclick="window.clicked = true">Page button</button>`);
    await page.evaluate(() => {
      window.stops = [];
      window.__baStop = (value) => window.stops.push(value);
    });
    await page.evaluate(install, options);
  });
  afterEach(async () => page.close());

  const hostCount = () =>
    page.locator("html > [data-browser-automate-overlay]").count();

  // Only the Stop button accepts the pointer, so it is the only place the host is hit.
  const findStop = () =>
    page.evaluate(() => {
      for (let y = 4; y < 80; y += 4) {
        for (let x = 4; x < innerWidth; x += 4) {
          if (document.elementFromPoint(x, y)?.hasAttribute("data-browser-automate-overlay")) {
            return { x: x + 4, y: y + 4 };
          }
        }
      }
      return null;
    });

  it("lives outside the page text in a closed shadow root", async () => {
    assert.equal(await hostCount(), 1);
    assert.equal(await page.evaluate(() => document.querySelector("[data-browser-automate-overlay]").shadowRoot), null);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /Agent is working here/);
  });

  it("lets clicks through everywhere but Stop", async () => {
    await page.evaluate(() => window.__baOverlay.moveTo(500, 400));
    assert.equal(await page.evaluate(() => document.elementFromPoint(500, 400).id), "under");
    await page.mouse.click(500, 400);
    assert.equal(await page.evaluate(() => window.clicked), true);
    const stop = await findStop();
    await page.mouse.click(stop.x, stop.y);
    assert.deepEqual(await page.evaluate(() => window.stops), ["stop"]);
  });

  it("lets the agent click beneath Stop while passing through", async () => {
    const stop = await findStop();
    await page.evaluate(() => window.__baOverlay.passThrough(true));
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).id, stop), "under");
    await page.mouse.click(stop.x, stop.y);
    assert.deepEqual(await page.evaluate(() => window.stops), []);
  });

  it("hides completely and comes back", async () => {
    await page.evaluate(() => window.__baOverlay.hide());
    assert.equal(await findStop(), null);
    await page.evaluate(() => window.__baOverlay.show());
    assert.notEqual(await findStop(), null);
  });

  it("restores the page icon when removed", async () => {
    const icons = () =>
      page.evaluate(() => [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.getAttribute("href")));
    await page.evaluate(() => window.__baOverlay.markIcon());
    assert.match((await icons()).join(), /^data:image\/svg\+xml/);
    await page.evaluate(() => window.__baOverlay.remove());
    assert.deepEqual(await icons(), ["data:,original"]);
    assert.equal(await hostCount(), 0);
  });

  it("stays visible against page styles and removal", async () => {
    await page.addStyleTag({
      content: "[data-browser-automate-overlay]{display:none!important;visibility:hidden!important;opacity:0!important}"
    });
    assert.notEqual(await findStop(), null);
    await page.evaluate(() => document.querySelector("[data-browser-automate-overlay]").remove());
    assert.equal(await hostCount(), 1);
  });

  it("installs only once", async () => {
    await page.evaluate(install, options);
    assert.equal(await hostCount(), 1);
  });

  it("removes itself when the worker goes quiet", async () => {
    await page.evaluate(() => window.__baOverlay.remove());
    await page.clock.install();
    await page.evaluate(install, { ...options, idleMs: 1000 });
    await page.clock.fastForward(17_000);
    assert.equal(await hostCount(), 0);
  });
});
