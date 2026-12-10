/* Tests of "My device" (index.html#device), the StatTrak button in the header (js/devbar.js) and
 * the interface for added scripts (AppsTab.api, the event "stattrak:device"), in a real headless
 * Chrome with the stand-in device. Run: node --test "tests/*.test.js"
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Browser, serve, findChrome } = require("./browser.js");
const { ROOT } = require("./helpers.js");

const FAKE_SOURCE = fs.readFileSync(path.join(__dirname, "fake-device.js"), "utf8");
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, "apps", "catalog.json"), "utf8"));
const SKIP = findChrome() ? false : "no Chrome, Chromium or Edge on this computer";
const SPEED = 20;

let browser = null;
let site = null;

test.before(async () => {
  if (SKIP) return;
  site = await serve(ROOT);
  browser = await Browser.launch();
});
test.after(async () => {
  if (browser) await browser.close();
  if (site) await site.close();
});

function initScript(deviceOptions) {
  const o = Object.assign({ apps: true, screen: "appsync", install: [] }, deviceOptions);
  return `
    (() => {
      const real = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...args) => real(fn, (ms || 0) / ${SPEED}, ...args);
      for (const name of ["alert", "confirm", "prompt"]) window[name] = () => { throw new Error("a browser dialog: " + name); };
    })();
    ${FAKE_SOURCE}
    (() => {
      const o = ${JSON.stringify(o)};
      const read = (name) => { const x = new XMLHttpRequest(); x.open("GET", "/apps/" + name, false); x.overrideMimeType("text/plain; charset=x-user-defined"); x.send();
        return Uint8Array.from(x.responseText, (c) => c.charCodeAt(0) & 0xFF); };
      const catalog = (() => { const x = new XMLHttpRequest(); x.open("GET", "/apps/catalog.json", false); x.send(); return JSON.parse(x.responseText); })();
      o.installedApps = o.install.map((name) => read(catalog.apps.find((a) => a.name === name).file));
      window.__device = new FakeStatTrak(o);
      if (o.screen === "appsync") { window.__device.screen = "counter"; window.__device.openAppSync(); }
      Object.defineProperty(navigator, "bluetooth", { value: window.__device.bluetooth(), configurable: true });
      const realFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => /api\\.github\\.com/.test(String(url)) ? new Response("[]", { status: 200 }) : realFetch(url, init);
      window.__events = [];
      window.addEventListener("stattrak:device", (e) => window.__events.push(e.detail));
    })();
  `;
}

async function open(t, deviceOptions, hash) {
  const page = await browser.newPage();
  await page.setInitScript(initScript(deviceOptions || {}));
  await page.goto(site.url + "/index.html");
  await page.evaluate(`BleOta.RECONNECT_GIVE_UP_MS = ${300000 / SPEED}; StatTrakApps.QUESTION_WAIT_MS = ${40000 / SPEED}`);
  if (hash) await page.evaluate(`location.hash = ${JSON.stringify(hash)}`);
  t.after(async () => {
    if (process.env.SCREENSHOTS) {
      const name = "devbar-" + t.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 80);
      await page.screenshot(path.join(process.env.SCREENSHOTS, name + ".png"));
    }
    assert.deepEqual(page.errors, [], "errors in the page");
    await page.close();
  });
  return page;
}

const has = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const act = (page, selector) => page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("not there: " + ${JSON.stringify(selector)}); el.click(); })()`);
// The text of an element, with a space between the texts of its parts
const textOf = (page, selector) => page.evaluate(`(() => { const el = ${has(selector)}; if (!el) return "";
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), parts = []; while (w.nextNode()) parts.push(w.currentNode.textContent);
  return parts.join(" ").replace(/\\s+/g, " ").trim(); })()`);
const row = (name) => `[...document.querySelectorAll("#appsList .row")].find((r) => r.querySelector(".row__name").textContent === ${JSON.stringify(name)})`;

async function connectFromHeader(page) {
  await act(page, '#devBar [data-dev="toggle"]');
  await page.waitFor(has('#devBar [data-dev="connect"]'));
  await act(page, '#devBar [data-dev="connect"]');
  await page.waitFor(`AppsTab.state.conn === "on"`);
}

test("My device: the tab name, the address #device, and the old #apps", { skip: SKIP }, async (t) => {
  const page = await open(t, {}, "#device");
  await page.waitFor(`!document.getElementById("appsView").hidden`);
  assert.equal(await textOf(page, "#tabApps"), "My device");
  assert.equal(await page.evaluate(`document.getElementById("tabApps").getAttribute("aria-current")`), "page");
  await page.evaluate(`location.hash = "#firmware"`);
  await page.waitFor(`document.getElementById("appsView").hidden`);
  await page.evaluate(`location.hash = "#apps"`);
  await page.waitFor(`!document.getElementById("appsView").hidden`);
});

test("the StatTrak button: Connect from any tab, then the name, serial, firmware and storage; Disconnect", { skip: SKIP }, async (t) => {
  const page = await open(t, { deviceName: "BRAVO-6", install: ["ROUND TIMER"] });
  assert.equal(await textOf(page, "#devBar .devbtn"), "Connect");
  // From the firmware tab, Connect opens My device and connects in Apps: SYNC
  await connectFromHeader(page);
  await page.waitFor(`!document.getElementById("appsView").hidden`);
  await page.waitFor(`/BRAVO-6/.test(document.querySelector("#devBar .devbtn").textContent)`);
  assert.equal(await page.evaluate(`!!${has("#devBar .devbtn__count")}`), false, "no updates");
  await act(page, '#devBar [data-dev="toggle"]');
  const panel = await textOf(page, "#devBar .devmenu");
  assert.match(panel, /BRAVO-6 Connected/);
  assert.match(panel, /Serial 34B7DA010203/);
  assert.match(panel, /Firmware \S+/);
  assert.match(panel, /Apps 1\.1 KB \/ 24 KB/);
  // Escape closes the panel; a click outside too
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  assert.equal(await page.evaluate(`!!${has("#devBar .devmenu")}`), false);
  await act(page, '#devBar [data-dev="toggle"]');
  await page.evaluate(`document.querySelector("footer").click()`);
  assert.equal(await page.evaluate(`!!${has("#devBar .devmenu")}`), false);
  // Disconnect from the panel
  await act(page, '#devBar [data-dev="toggle"]');
  await act(page, '#devBar [data-dev="disconnect"]');
  await page.waitFor(`AppsTab.state.conn === "off"`);
  assert.equal(await textOf(page, "#devBar .devbtn"), "Connect");
});

test("an app with a newer version: 'Update available' on My device, a count on the button, Update installs it", { skip: SKIP }, async (t) => {
  const round = CATALOG.apps.find((a) => a.name === "ROUND TIMER");
  const page = await open(t, { install: ["ROUND TIMER"], appQuestionMs: 60000 }, "#device");
  await act(page, '[data-act="connect"]');
  await page.waitFor(has("#appsList"));
  assert.equal(await page.evaluate(`!!${row("ROUND TIMER")}.querySelector('[data-act="update"]')`), false);
  // An added script knows a newer ROUND TIMER
  const next = round.version + 1;
  await page.evaluate(`AppsTab.api.addCatalog("test", [{ key: "test-round", id: 0x${round.id}, name: "ROUND TIMER", version: ${next},
    bytes: FakeStatTrak.makeApp({ name: "ROUND TIMER", id: 0x${round.id}, version: ${next} }),
    size: FakeStatTrak.makeApp({ name: "ROUND TIMER", id: 0x${round.id}, version: ${next} }).length }])`);
  assert.match(await page.evaluate(`${row("ROUND TIMER")}.textContent`), new RegExp(`Update available \\(v${round.version} → v${next}\\)`));
  assert.equal(await textOf(page, "#devBar .devbtn__count"), "1");
  await act(page, '#devBar [data-dev="toggle"]');
  assert.match(await textOf(page, "#devBar .devmenu"), new RegExp(`1 update ROUND TIMER v${round.version} → v${next}`));
  // Update from the panel: the device asks, the button says so, yes installs it
  await act(page, '#devBar [data-dev="update"]');
  await page.waitFor(`/Confirm on StatTrak/.test(document.querySelector("#devBar .devbtn").textContent)`);
  await page.evaluate("window.__device.holdButton2()");
  await page.waitFor(`${row("ROUND TIMER")} && !${row("ROUND TIMER")}.querySelector('[data-act="update"]')`, 20000);
  assert.equal(await page.evaluate(`!!${has("#devBar .devbtn__count")}`), false);
  assert.equal(await page.evaluate(`AppsTab.state.list.find((a) => a.name === "ROUND TIMER").version`), next);
});

test("an added tab keeps the Apps: SYNC connection; the firmware tab ends it", { skip: SKIP }, async (t) => {
  const page = await open(t, {}, "#store/app/bomb-timer");
  await page.evaluate(`(() => {
    const tab = document.createElement("a"); tab.className = "tab"; tab.href = "#store"; tab.id = "tabStore"; tab.textContent = "App store";
    document.querySelector(".site-nav").appendChild(tab);
    const view = document.createElement("div"); view.id = "storeView"; view.hidden = true; view.textContent = "STORE";
    document.querySelector(".app").insertBefore(view, document.querySelector("footer"));
    window.__shown = [];
    AppsTab.api.addTab("store", { tab, view, onShow: () => window.__shown.push(location.hash) });
  })()`);
  // The address of the added tab opens it, also with more after the name
  await page.waitFor(`!document.getElementById("storeView").hidden`);
  assert.deepEqual(await page.evaluate("window.__shown"), ["#store/app/bomb-timer"]);
  assert.equal(await page.evaluate(`document.getElementById("tabStore").classList.contains("tab--on")`), true);
  assert.equal(await page.evaluate(`document.getElementById("firmwareView").hidden && document.getElementById("appsView").hidden`), true);
  await connectFromHeader(page);
  // Still the added tab: Connect does not leave it
  assert.equal(await page.evaluate(`!document.getElementById("storeView").hidden`), true);
  await page.evaluate(`location.hash = "#device"`);
  await page.waitFor(`!document.getElementById("appsView").hidden`);
  assert.equal(await page.evaluate("AppsTab.state.conn"), "on");
  await page.evaluate(`location.hash = "#store"`);
  await page.waitFor(`!document.getElementById("storeView").hidden`);
  assert.equal(await page.evaluate("AppsTab.state.conn"), "on");
  await page.evaluate(`location.hash = "#firmware"`);
  await page.waitFor(`!document.getElementById("firmwareView").hidden`);
  assert.equal(await page.evaluate("AppsTab.state.conn"), "off");
});

test("the event stattrak:device: connected with serial, firmware and name; disconnected", { skip: SKIP }, async (t) => {
  const page = await open(t, { deviceName: "ALPHA" }, "#device");
  await act(page, '[data-act="connect"]');
  await page.waitFor(`AppsTab.state.conn === "on"`);
  const events = await page.evaluate("window.__events");
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "connected");
  assert.equal(events[0].serial, "34B7DA010203");
  assert.equal(events[0].name, "ALPHA");
  assert.match(events[0].fw, /^\d+\.\d+\.\d+/);
  assert.equal(await page.evaluate("SiteEvents.device.serial"), "34B7DA010203");
  await act(page, '[data-act="disconnect"]');
  assert.deepEqual((await page.evaluate("window.__events")).map((e) => e.event), ["connected", "disconnected"]);
  const gone = (await page.evaluate("window.__events"))[1];
  assert.equal(gone.serial, "34B7DA010203");
  assert.equal(gone.name, "ALPHA");
  assert.equal(gone.fw, events[0].fw);
  assert.equal(await page.evaluate("SiteEvents.device"), null);
});

test("the other pages: the same StatTrak button, and it connects there (Designer)", { skip: SKIP }, async (t) => {
  const page = await browser.newPage();
  await page.setInitScript(initScript({ deviceName: "BRAVO-6" }));
  await page.goto(site.url + "/designer/index.html");
  t.after(async () => { assert.deepEqual(page.errors, [], "errors in the page"); await page.close(); });
  assert.equal(await textOf(page, "#devBar .devbtn"), "Connect");
  await act(page, '#devBar [data-dev="toggle"]');
  // The way on the device: the shared boxes, as on My device
  assert.deepEqual(await page.evaluate('[...document.querySelectorAll("#devBar .path-crumb")].map((e) => e.textContent)'), ["Settings", "Apps: SYNC", "Hold right button"]);
  await act(page, '#devBar [data-dev="connect"]');
  await page.waitFor(`/BRAVO-6/.test(document.querySelector("#devBar .devbtn").textContent)`);
  await act(page, '#devBar [data-dev="toggle"]');
  assert.match(await textOf(page, "#devBar .devmenu"), /Serial 34B7DA010203/);
  // My device is a link to index.html
  assert.equal(await page.evaluate(`!!document.querySelector('#devBar [data-dev="console"]')`), false);
  assert.match(await page.evaluate(`document.querySelector('#devBar [data-dev="close"]').getAttribute("href")`), /^\.\.\/index\.html#device$/);
});

test("the header fits the window at every width, also with an added tab and button; the frame of Get started is not cut", { skip: SKIP }, async (t) => {
  // The widest header: a StatTrak with a name of 12 characters and an app update (a count on the button)
  const round = CATALOG.apps.find((a) => a.name === "ROUND TIMER");
  const page = await open(t, { install: ["ROUND TIMER"], deviceName: "WWWWWWWWWWWW", appQuestionMs: 60000 }, "#device");
  // What a site adds at site:nav and site:meta (updater/README.md): one tab and one button
  await page.evaluate(`(() => {
    document.getElementById("tabApps").insertAdjacentHTML("afterend", '<a class="tab" id="tabAdded" href="#added">App store</a>');
    document.querySelector(".site-header__meta").insertAdjacentHTML("beforeend", '<button class="devbtn" type="button">A long name</button>');
  })()`);
  const WIDTHS = [[320, 700], [390, 844], [701, 900], [820, 1100], [960, 800], [1001, 800], [1100, 800], [1280, 900]];
  const fits = async (state) => {
    for (const [width, height] of WIDTHS) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      const fit = await page.evaluate(`(() => { const de = document.documentElement, box = (s) => document.querySelector(s).getBoundingClientRect();
        const m = box(".site-header__meta"), b = box(".site-header__brand"), n = box(".site-nav");
        return { page: de.scrollWidth, window: de.clientWidth, metaRight: Math.round(m.right), metaOnLogoRow: m.top < b.bottom && m.bottom > b.top,
          rows: n.top >= b.bottom - 1 ? 2 : 1, header: Math.round(box(".site-header").height) }; })()`);
      assert.ok(fit.page <= fit.window, `${state}, ${width} px: the page is ${fit.page} px wide`);
      assert.ok(fit.metaRight <= fit.window, `${state}, ${width} px: the buttons end at ${fit.metaRight}`);
      // Never a third row: the buttons stay next to the logo (the panel of a phone opens under that row)
      assert.equal(fit.metaOnLogoRow, true, `${state}, ${width} px: the buttons are not on the logo row`);
      assert.equal(fit.rows, width > 1000 ? 1 : 2, `${state}, ${width} px`);
      assert.ok(fit.header <= (width > 1000 ? 66 : 110), `${state}, ${width} px: the header is ${fit.header} px high`);
    }
  };
  await fits("not connected");
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await act(page, '[data-act="connect"]');
  await page.waitFor(has("#appsList"));
  await page.evaluate(`AppsTab.api.addCatalog("test", [{ key: "test-round", id: 0x${round.id}, name: "ROUND TIMER", version: ${round.version + 1},
    bytes: FakeStatTrak.makeApp({ name: "ROUND TIMER", id: 0x${round.id}, version: ${round.version + 1} }),
    size: FakeStatTrak.makeApp({ name: "ROUND TIMER", id: 0x${round.id}, version: ${round.version + 1} }).length }])`);
  await page.waitFor(has("#devBar .devbtn__count"));
  assert.equal(await textOf(page, "#devBar .devbtn__name"), "WWWWWWWWWWWW");
  await fits("connected, a long name, one update");
  // The frame of Get started fills the window also when the window is shorter than "100vh" (the
  // bars of a phone browser): css/main.css gives the body a minimum of 100vh on the other tabs
  await page.evaluate('location.hash = "#start"');
  await page.waitFor('document.body.classList.contains("frame-on")');
  assert.equal(await page.evaluate("getComputedStyle(document.body).minHeight"), "0px");
  await page.evaluate('location.hash = "#device"');
  // Get started inside this page: the frame ends at the bottom of the window (a phone has the header in two rows)
  for (const [width, height] of [[390, 844], [820, 1100], [1280, 900]]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await page.evaluate('location.hash = "#start"');
    await page.waitFor('!document.getElementById("startView").hidden && document.querySelector("#startView iframe")');
    const box = await page.evaluate(`(() => { const r = document.getElementById("startView").getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), window: innerHeight,
      header: Math.round(document.querySelector(".site-header").getBoundingClientRect().bottom) }; })()`);
    assert.equal(box.bottom, box.window, `${width} px: the frame ends at ${box.bottom} of ${box.window}`);
    assert.equal(box.top, box.header, `${width} px: the frame starts under the header`);
    await page.evaluate('location.hash = "#device"');
  }
});

test("no console on the page; the way on the device uses the shared boxes", { skip: SKIP }, async (t) => {
  const page = await open(t, {}, "#device");
  assert.equal(await page.evaluate('document.querySelectorAll("#appsMain .path-crumb").length'), 3);
  await act(page, '[data-act="connect"]');
  await page.waitFor(`AppsTab.state.conn === "on"`);
  await act(page, '#devBar [data-dev="toggle"]');
  assert.equal(await page.evaluate(`!!document.querySelector('#devBar [data-dev="console"]')`), false);
  assert.equal(await page.evaluate(`!!document.getElementById("consoleModalTpl") || typeof SiteConsole !== "undefined"`), false);
});

test("an update that does not fit: the reason in place of Update, on My device and in the header", { skip: SKIP }, async (t) => {
  const round = CATALOG.apps.find((a) => a.name === "ROUND TIMER");
  const page = await open(t, { install: ["ROUND TIMER"] }, "#device");
  await act(page, '[data-act="connect"]');
  await page.waitFor(has("#appsList"));
  await page.evaluate(`AppsTab.api.addCatalog("test", [{ key: "big-round", id: 0x${round.id}, name: "ROUND TIMER", version: ${round.version + 1}, size: 30000, file: "apps/none.stapp" }])`);
  assert.equal(await page.evaluate(`!!${row("ROUND TIMER")}.querySelector('[data-act="update"]')`), false);
  assert.match(await page.evaluate(`${row("ROUND TIMER")}.querySelector(".need").textContent`), /Needs 29\.3 KB/);
  await act(page, '#devBar [data-dev="toggle"]');
  assert.equal(await page.evaluate(`!!${has('#devBar [data-dev="update"]')}`), false);
  assert.match(await textOf(page, "#devBar .devmenu"), /Needs 29\.3 KB/);
});

test("the header Connect is locked while a firmware update runs", { skip: SKIP }, async (t) => {
  const page = await open(t, {});
  await page.evaluate(`state.flashState = "verifying"; DevBar.render()`);
  await act(page, '#devBar [data-dev="toggle"]');
  assert.equal(await page.evaluate(`document.querySelector('#devBar [data-dev="connect"]').disabled`), true);
  assert.match(await textOf(page, "#devBar .devmenu"), /A firmware update is in progress/);
  await page.evaluate("AppsTab.api.connect()");
  assert.equal(await page.evaluate("AppsTab.state.conn"), "off");
  assert.deepEqual(await page.evaluate("window.__device.events"), []);
  await page.evaluate(`state.flashState = "ready"`);
});

test("the other pages: old firmware and a failed update are explained in the panel", { skip: SKIP }, async (t) => {
  const old = await browser.newPage();
  await old.setInitScript(initScript({ version: "1.0.1", apps: false }));
  await old.goto(site.url + "/designer/index.html");
  t.after(async () => { assert.deepEqual(old.errors, [], "errors in the page"); await old.close(); });
  await act(old, '#devBar [data-dev="toggle"]');
  await act(old, '#devBar [data-dev="connect"]');
  await old.waitFor(`AppsTab.state.conn === "oldfw"`);
  await act(old, '#devBar [data-dev="toggle"]');
  assert.match(await textOf(old, "#devBar .devmenu"), /Update firmware first Firmware 1\.0\.1 doesn't support apps yet\./);
  assert.match(await old.evaluate(`document.querySelector('#devBar a.btn').getAttribute("href")`), /^\.\.\/index\.html#firmware$/);

  const round = CATALOG.apps.find((a) => a.name === "ROUND TIMER");
  const page = await browser.newPage();
  await page.setInitScript(initScript({ install: ["ROUND TIMER"], appQuestionMs: 60000 }));
  await page.goto(site.url + "/designer/index.html");
  t.after(async () => { assert.deepEqual(page.errors, [], "errors in the page"); await page.close(); });
  await page.evaluate(`StatTrakApps.QUESTION_WAIT_MS = ${40000 / SPEED}`);
  await act(page, '#devBar [data-dev="toggle"]');
  await act(page, '#devBar [data-dev="connect"]');
  await page.waitFor(`AppsTab.state.conn === "on"`);
  // A newer ROUND TIMER that the device refuses: a package with a wrong name
  await page.evaluate(`AppsTab.api.addCatalog("test", [{ key: "bad-round", id: 0x${round.id}, name: "ROUND TIMER", version: ${round.version + 1},
    bytes: FakeStatTrak.makeApp({ name: "OTHER NAME", id: 0x${round.id}, version: ${round.version + 1} }),
    size: FakeStatTrak.makeApp({ name: "OTHER NAME", id: 0x${round.id}, version: ${round.version + 1} }).length }])`);
  await act(page, '#devBar [data-dev="toggle"]');
  await act(page, '#devBar [data-dev="update"]');
  await page.waitFor(`AppsTab.state.err`, 20000);
  if (!(await page.evaluate("DevBar.isOpen()"))) await act(page, '#devBar [data-dev="toggle"]');
  await page.waitFor(`document.querySelector("#devBar .devmenu__msg--error")`);
  assert.equal(await textOf(page, "#devBar .devmenu__msg--error"), await page.evaluate("AppsTab.state.err.text"));
});
