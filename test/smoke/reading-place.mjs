#!/usr/bin/env node
// Reading position in the packaged macOS app, with cedia's scripted model.
// Usage: node test/smoke/reading-place.mjs <Cedian.app> [light|dark]
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { FAUX_MODEL, offline, repo } from "./gate-c-faux.mjs";

const [app, onlyTheme] = process.argv.slice(2);
if (!app || (onlyTheme && !["light", "dark"].includes(onlyTheme))) {
  console.error("usage: node test/smoke/reading-place.mjs <Cedian.app> [light|dark]");
  process.exit(2);
}

const ASK = "READING-PLACE";
const END = "End of the scripted answer.";
const PARAGRAPH = "Reading paragraph 4.";
const OFFSET = 5;
const TOLERANCE = 1;
const ready = { timeout: 30_000 };
const fixture = Array.from({ length: 10 }, (_, i) => [
  `## Section ${i + 1}`,
  `Reading paragraph ${i + 1}. ` + "This line of text rewraps when an editor opens or a thread floats. ".repeat(6),
  "```ts\nexport const port = 8080;\n```",
].join("\n\n")).join("\n\n") + `\n\n${END}`;
const step = { when: ASK, blocks: [{ type: "thinking", text: "Preparing the answer." }, { type: "text", text: fixture }] };

async function waitFor(label, measure, accept) {
  const deadline = Date.now() + ready.timeout;
  let last;
  do {
    last = await measure();
    if (accept(last)) return last;
    await pause(50);
  } while (Date.now() < deadline);
  assert.fail(`${label}: last measured ${JSON.stringify(last)}`);
}

function measure(log) {
  return log.evaluate((node, paragraph) => {
    const edge = node.getBoundingClientRect().top;
    const target = [...node.querySelectorAll(".ans p")].find(p => p.textContent.startsWith(paragraph));
    return {
      width: node.clientWidth,
      top: node.scrollTop,
      gap: node.scrollHeight - node.clientHeight - node.scrollTop,
      offset: target ? target.getBoundingClientRect().top - edge : null,
    };
  }, PARAGRAPH, ready);
}

function setReadingPlace(log) {
  return log.evaluate(async (node, { paragraph, offset }) => {
    const target = [...node.querySelectorAll(".ans p")].find(p => p.textContent.startsWith(paragraph));
    if (!target) throw new Error(`Missing ${paragraph}`);
    node.scrollTop += target.getBoundingClientRect().top - node.getBoundingClientRect().top - offset;
    // Let Chromium deliver the scroll event before opening the file or moving the thread.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { paragraph: PARAGRAPH, offset: OFFSET }, ready);
}

const atParagraph = ({ offset }) => offset !== null && Math.abs(offset - OFFSET) <= TOLERANCE;
const atBottom = ({ gap }) => Math.abs(gap) <= TOLERANCE;

async function run(theme) {
  // The daemon socket needs a short path. The fixture never touches the user's Cedia home.
  const scratch = realpathSync(mkdtempSync("/tmp/cedian-read-"));
  const folder = repo(scratch, "app");
  writeFileSync(join(folder, "server.ts"), "export const port = 8080;\n");
  const env = offline(scratch, { app: folder });
  writeFileSync(join(env.CEDIA_HOME, "settings.json"), JSON.stringify({ desktop: { theme } }));
  writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(Array.from({ length: 12 }, () => step)));
  Object.assign(process.env, env);
  const { launch, stopDaemon } = await import("./app.mjs");
  try {
    return await check(theme, await launch(app, {}, { folder }));
  } finally {
    stopDaemon(env.CEDIAN_STATE_DIR);
  }
}

async function check(theme, { electronApp, window }) {
  const main = window.locator(".cedian-agent-pane.live").first();
  const log = main.locator(".log");
  const editor = main.locator(".composer textarea");
  const float = window.locator('.cedian-pip[data-kind="agent"]');
  const floatingLog = float.locator(".log");
  const done = main.locator(".status.st-done");
  const thread = window.locator(".part.sidebar").getByText(ASK, { exact: false }).first();
  const marker = target => target.getByText(END, { exact: true });
  const openThread = async () => {
    await thread.click(ready);
    await marker(log).first().waitFor(ready);
    await log.locator(".loading").waitFor({ ...ready, state: "hidden" });
    await done.waitFor(ready);
  };

  try {
    await main.waitFor(ready);
    await main.locator('select[data-chip="model"]').selectOption(FAUX_MODEL, ready);
    await editor.fill(`${ASK}: show a long answer for the reading-position check.`);
    await editor.press("Enter");
    await marker(log).first().waitFor(ready);
    await done.waitFor(ready);

    await setReadingPlace(log);
    const wide = await waitFor("initial reading position", () => measure(log), atParagraph);
    await window.keyboard.press("Meta+P");
    const quick = window.locator(".quick-input-widget input");
    await quick.fill("server.ts", ready);
    await window.locator(".quick-input-widget").getByText("server.ts", { exact: true }).first().waitFor(ready);
    await quick.press("Enter");
    const narrow = await waitFor("file open preserves the paragraph", () => measure(log),
      place => place.width < wide.width && atParagraph(place));

    await window.locator(".part.sidebar").getByText("Project chat", { exact: true }).first().click(ready);
    await marker(log).first().waitFor({ ...ready, state: "detached" });
    await openThread();
    const restored = await waitFor("switching back restores the scroll position", () => measure(log),
      place => Math.abs(place.top - narrow.top) <= TOLERANCE && atParagraph(place));

    await main.locator(".ib.float").click(ready);
    await marker(floatingLog).first().waitFor(ready);
    const floated = await waitFor("floating preserves the rewrapped paragraph", () => measure(floatingLog),
      place => place.width !== narrow.width && atParagraph(place));

    const draft = float.locator("textarea");
    const emptyHeight = await draft.evaluate(node => node.getBoundingClientRect().height);
    await draft.fill("One\nTwo\nThree");
    await waitFor("the floating composer grows with the draft",
      () => draft.evaluate(node => node.getBoundingClientRect().height), height => height > emptyHeight);
    await waitFor("composer growth keeps the paragraph in view", () => measure(floatingLog), atParagraph);
    await draft.fill("");

    await float.getByRole("button", { name: "Close", exact: true }).click(ready);
    await float.waitFor({ ...ready, state: "detached" });
    await openThread();
    await log.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await waitFor("ready to send from the bottom", () => measure(log), atBottom);
    await editor.fill(`${ASK}: show the answer again so the log follows new output.`);
    await editor.press("Enter");
    await marker(log).nth(1).waitFor(ready);
    await done.waitFor(ready);
    const streamed = await waitFor("new output stays at the bottom", () => measure(log), atBottom);

    await main.locator(".ib.float").click(ready);
    await marker(floatingLog).nth(1).waitFor(ready);
    const floatedBottom = await waitFor("floating from the bottom stays there", () => measure(floatingLog), atBottom);
    return { theme, wide, narrow, restored, floated, streamed, floatedBottom };
  } finally {
    await electronApp.close();
  }
}

for (const theme of onlyTheme ? [onlyTheme] : ["light", "dark"]) {
  console.log(JSON.stringify(await run(theme)));
}
