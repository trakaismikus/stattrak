/* Tests of the Get started page (start/index.html): the "Copy the text" button and the idea field
 * in the text for an AI tool, in a real headless Chrome. Run: node --test "tests/*.test.js"
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { Browser, serve, findChrome } = require("./browser.js");
const { ROOT } = require("./helpers.js");

const SKIP = findChrome() ? false : "no Chrome, Chromium or Edge on this computer";
const DICE = "My idea: a dice. I press the right button, and it shows a number from 1 to 6.";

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

// The page with a stand-in clipboard: window.__copied is the last text that the page copied
async function open(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setInitScript(`
    window.__copied = null;
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async (text) => { window.__copied = text; } } });
  `);
  await page.goto(site.url + "/start/index.html");
  return page;
}

async function copy(page) {
  await page.evaluate(`window.__copied = null; document.querySelector('[data-copy="appPrompt"]').click()`);
  await page.waitFor("window.__copied !== null");
  return page.evaluate("window.__copied");
}

test("the empty idea field shows the hint, and the copied text has the dice as the idea", { skip: SKIP }, async (t) => {
  const page = await open(t);
  assert.equal(await page.evaluate("document.getElementById('appIdea').textContent"), "");
  assert.equal(await page.evaluate("getComputedStyle(document.getElementById('appIdea'), '::before').content"),
    '"[write your idea here]"');
  const text = await copy(page);
  assert.ok(text.startsWith("I have a StatTrak kill counter."), text);
  assert.ok(text.includes("\n" + DICE + "\n"), text);
  assert.ok(!text.includes("write your idea here"), text);
  assert.ok(text.trim().endsWith("Use plain words."), text);
  // The field on the page stays empty: the person can still write an idea
  assert.equal(await page.evaluate("document.getElementById('appIdea').textContent"), "");
});

test("the copied text has the idea that the person wrote", { skip: SKIP }, async (t) => {
  const page = await open(t);
  assert.equal(await page.evaluate("document.getElementById('appIdea').isContentEditable"), true);
  await page.evaluate(`(() => { const idea = document.getElementById('appIdea');
    idea.focus(); document.execCommand('insertText', false, 'a timer for the respawn wait'); })()`);
  const text = await copy(page);
  assert.ok(text.includes("\nMy idea: a timer for the respawn wait\n"), text);
  assert.ok(!text.includes("a dice"), text);
});

test("an idea of only spaces counts as empty", { skip: SKIP }, async (t) => {
  const page = await open(t);
  await page.evaluate("document.getElementById('appIdea').textContent = '   '");
  assert.ok((await copy(page)).includes("\n" + DICE + "\n"));
});
