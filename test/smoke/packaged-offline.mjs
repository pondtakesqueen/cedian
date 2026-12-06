#!/usr/bin/env node
// Usage: node test/smoke/packaged-offline.mjs <Cedian.app>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repo, slug } from "./gate-c-faux.mjs";

const [app] = process.argv.slice(2);
if (!app) throw new Error("usage: node test/smoke/packaged-offline.mjs <Cedian.app>");

const root = fileURLToPath(new URL("../..", import.meta.url));
// Keep the Unix socket below macOS's path-length limit, including on CI.
const scratch = realpathSync(mkdtempSync("/tmp/cedian-ci-"));
const folder = repo(scratch, "app");
const home = join(scratch, "home");
const user = join(scratch, "user");
const protocol = join(root, "daemon/crates/cedian_protocol/cedia");
const fixture = join(scratch, "fixture");
const answer = "f.txt now says good, and grep -q good f.txt passes.";
const paragraph = "Reading paragraph 6.";
const longAnswer = [answer, ...Array.from({ length: 16 }, (_, i) =>
  `Reading paragraph ${i + 1}. ` + "The recorded fixture exercises the same renderer as a live answer. ".repeat(12),
)].join("\n\n");

cpSync(join(protocol, "sessions/edit-and-check"), fixture, { recursive: true });
const sessions = join(fixture, "sessions");
for (const file of [join(fixture, "stream.jsonl"), ...readdirSync(sessions).map(name => join(sessions, name))]) {
  const input = readFileSync(file, "utf8");
  assert.ok(input.includes(answer), "the source fixture still has the expected answer");
  writeFileSync(file, input.replaceAll(answer, JSON.stringify(longAnswer).slice(1, -1)));
}
const modes = ["read-only", "workspace", "auto", "plan"];
const permissions = join(scratch, "permissions.json");
writeFileSync(permissions, JSON.stringify({
  default: modes[0],
  modes: modes.map(mode => ({ mode, label: mode, description: mode })),
}));
Object.assign(process.env, {
  CEDIA_HOME: home,
  CEDIAN_STATE_DIR: join(scratch, "daemon"),
  CEDIAN_CEDIA_BIN: join(root, "daemon/crates/cedian_daemon/tests/fake/cedia"),
  FAKE_CAPS: '"models","permissions"',
  FAKE_PROTOCOL: createHash("sha256").update(readFileSync(join(protocol, "protocol.schema.json"))).digest("hex").slice(0, 16),
  FAKE_FIXTURE: fixture,
  FAKE_THREADS: join(home, "projects", slug(folder), "threads"),
  FAKE_SESSIONS: join(home, "sessions", slug(folder)),
  FAKE_PERMISSIONS: permissions,
});
mkdirSync(home, { recursive: true });
writeFileSync(join(home, "settings.json"), JSON.stringify({ desktop: { prWatch: false } }));

const site = createServer((_, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end("<!doctype html><title>Offline preview</title><h1>Offline preview</h1>");
});
await new Promise((resolve, reject) => {
  site.once("error", reject);
  site.listen(0, "127.0.0.1", resolve);
});
const route = `http://127.0.0.1:${site.address().port}/preview`;
mkdirSync(join(user, "User"), { recursive: true });
writeFileSync(join(user, "User", "keybindings.json"), JSON.stringify([
  { key: "ctrl+alt+b", command: "workbench.action.browser.open", args: route + "?private=fixture#anchor" },
]));

const { launch, stopDaemon } = await import("./app.mjs");
const ready = { timeout: 30_000 };
let electronApp;
try {
  const launched = await launch(app, {}, { folder, user });
  ({ electronApp } = launched);
  const { window } = launched;
  assert.equal(await electronApp.evaluate(({ app }) => app.getName()), "Cedian");
  const pane = window.locator(".cedian-agent-pane.live").first();
  const log = pane.locator(".log");
  const composer = pane.locator(".composer textarea");
  const modeOptions = pane.locator('select[data-chip="permission"] option');
  await modeOptions.first().waitFor({ ...ready, state: "attached" });
  const offered = await modeOptions.evaluateAll(options => options.map(option => option.value));
  for (const mode of modes) assert.ok(offered.includes(mode), `the daemon offers ${mode}`);
  await composer.fill("Play the offline fixture");
  await composer.press("Enter");
  const line = log.getByText(paragraph, { exact: false });
  await line.waitFor(ready);
  await pane.locator(".status.st-done").waitFor(ready);
  const scroll = await log.evaluate(node => {
    const { scrollbarWidth, scrollbarColor, scrollbarGutter } = getComputedStyle(node);
    return { scrollbarWidth, scrollbarColor, scrollbarGutter, hasOverflow: node.scrollHeight > node.clientHeight };
  });
  assert.equal(scroll.hasOverflow, true, "the long answer exercises the transcript scrollbar");
  assert.equal(scroll.scrollbarWidth, "thin", "the transcript uses a compact scrollbar");
  assert.match(scroll.scrollbarColor, /rgba\(0, 0, 0, 0\)$/, "the transcript scrollbar track is transparent");
  assert.equal(scroll.scrollbarGutter, "stable both-edges", "the transcript stays centered over the composer");
  const jump = pane.getByRole("button", { name: "Jump to latest message" });
  await log.evaluate(node => { node.scrollTop = 0; });
  await jump.waitFor(ready);
  await jump.press("Enter");
  await jump.waitFor({ ...ready, state: "hidden" });
  await log.evaluate(node => {
    if (node.scrollHeight - node.scrollTop - node.clientHeight > 2) throw new Error("The transcript did not return to the latest message");
    if (node.ownerDocument.activeElement !== node) throw new Error("Focus did not return to the transcript");
  });
  console.log("launch, recorded agent turn, and jump to latest passed");

  await window.keyboard.press("Control+Alt+b");
  const record = window.getByRole("button", { name: "Record preview", exact: true });
  await record.waitFor(ready);
  await electronApp.evaluate(async ({ webContents }, url) => {
    const deadline = Date.now() + 10_000;
    do {
      if (webContents.getAllWebContents().some(page =>
        page.getURL() === url && !page.isLoadingMainFrame())) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error(`The native Browser did not load ${url}`);
  }, route + "?private=fixture#anchor");
  await record.click();
  const card = log.locator(".preview-evidence");
  await card.waitFor(ready);
  assert.ok((await card.textContent()).includes(route));
  assert.ok(!(await card.textContent()).includes("private=fixture"));
  await card.getByText("Screenshot", { exact: true }).click();
  await window.waitForFunction(() => document.querySelector(".preview-evidence img")?.naturalWidth > 0, null, ready);

  const offset = () => line.evaluate(node => node.getBoundingClientRect().top - node.closest(".log").getBoundingClientRect().top);
  await line.evaluate(async node => {
    const log = node.closest(".log");
    log.scrollTop += node.getBoundingClientRect().top - log.getBoundingClientRect().top + 8;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const before = await offset();
  assert.ok(Math.abs(before + 8) <= 1, `positioned the paragraph at the top: ${before}`);
  const sidebar = window.locator(".part.sidebar");
  await sidebar.getByText("Project chat", { exact: true }).first().click(ready);
  await card.waitFor({ ...ready, state: "detached" });
  await sidebar.getByText("make f.txt say good", { exact: false }).first().click(ready);
  await card.waitFor({ ...ready, state: "attached" });
  await log.locator(".loading").waitFor({ ...ready, state: "hidden" });
  assert.ok(Math.abs(await offset() - before) <= 1, "returning to the thread restores the paragraph");
  await card.getByRole("button", { name: "Remove capture" }).click(ready);
  await card.waitFor({ ...ready, state: "detached" });
  console.log("native Browser preview, thread reopening, and reading position passed");
} finally {
  try {
    await electronApp?.close();
  } finally {
    stopDaemon(process.env.CEDIAN_STATE_DIR);
    site.closeAllConnections();
    site.close();
  }
}
