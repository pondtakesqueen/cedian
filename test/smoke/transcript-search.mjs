#!/usr/bin/env node
// The packaged app and daemon search a fixture on disk and open a result in another project.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { repo, slug } from "./gate-c-faux.mjs";

const [app, screenshot] = process.argv.slice(2);
if (!app) throw new Error("Pass a packaged Cedian.app");
const scratch = realpathSync(mkdtempSync("/tmp/cedian-search-"));
const home = join(scratch, "home");
const user = join(scratch, "user");
const state = join(scratch, "daemon");
const root = fileURLToPath(new URL("../..", import.meta.url));
const protocol = join(root, "daemon/crates/cedian_protocol/cedia");
const fixture = join(protocol, "sessions/edit-and-check");
const first = repo(scratch, "First project");
const second = repo(scratch, "Second project");
const hidden = repo(scratch, "Unregistered project");
const original = "f.txt now says good, and grep -q good f.txt passes.";
const phrase = "AUDIT CAFÉ ยืนยัน";
const targetText = "The audit café ยืนยัน was found in the saved second project.";
const session = readdirSync(join(fixture, "sessions")).find(name => name.endsWith(".jsonl"));
assert.ok(session);

for (const [project, title, answer] of [
  [first, "First search thread", "An unrelated answer in the first project."],
  [second, "Second search thread", targetText],
  [hidden, "Hidden search thread", targetText],
]) {
  const threads = join(home, "projects", slug(project), "threads");
  const sessions = join(home, "sessions", slug(project));
  mkdirSync(threads, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  const thread = readFileSync(join(fixture, "threads/t-00000001.jsonl"), "utf8");
  const log = readFileSync(join(fixture, "sessions", session), "utf8");
  assert.ok(log.includes(original));
  writeFileSync(join(threads, "t-00000001.jsonl"), thread.replace('"title":"make f.txt say good"', '"title":' + JSON.stringify(title)));
  writeFileSync(join(sessions, session), log.replaceAll(original, answer));
}

mkdirSync(join(user, "User"), { recursive: true });
writeFileSync(join(user, "User/keybindings.json"), JSON.stringify([
  { key: "ctrl+alt+j", command: "cedian.searchThreads" },
]));
writeFileSync(join(home, "settings.json"), JSON.stringify({ desktop: { projects: [first, second], prWatch: false } }));
const fake = join(root, "daemon/crates/cedian_daemon/tests/fake/cedia");
Object.assign(process.env, {
  CEDIA_HOME: home,
  CEDIAN_STATE_DIR: state,
  CEDIAN_CEDIA_BIN: fake,
  FAKE_CAPS: '"models","permissions"',
  FAKE_PROTOCOL: createHash("sha256").update(readFileSync(join(protocol, "protocol.schema.json"))).digest("hex").slice(0, 16),
});

const { launch, stopDaemon } = await import("./app.mjs");
const ready = { timeout: 20_000 };
let electron;
try {
  const launched = await launch(app, {}, { user, folder: first });
  electron = launched.electronApp;
  const startup = launched.window;
  await startup.getByRole("tab", { name: "First project" }).waitFor(ready);
  const visible = () => electron.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().filter(window => window.isVisible()).map(window => window.id));
  const host = await visible();
  assert.equal(host.length, 1);

  await startup.keyboard.press("Control+Alt+j");
  const picker = startup.locator(".quick-input-widget:visible");
  const search = picker.getByPlaceholder("Search threads and messages across projects");
  await search.waitFor(ready);
  await search.fill(phrase);
  await picker.getByText(targetText, { exact: true }).waitFor(ready);
  await picker.getByText("Second search thread", { exact: true }).waitFor(ready);
  assert.equal(await picker.getByText("Hidden search thread", { exact: true }).count(), 0);
  if (screenshot) await startup.screenshot({ path: screenshot, scale: "css" });
  await search.press("Enter");

  const deadline = Date.now() + ready.timeout;
  let found = false;
  while (Date.now() < deadline) {
    for (const page of electron.context().pages()) {
      if (!page.url().endsWith("/workbench.html") || page.isClosed()) continue;
      found = await page.evaluate(text => {
        const tab = document.querySelector(".cedian-project-tab.on .name");
        const match = document.querySelector("[data-transcript-search-hit]");
        return tab?.textContent === "Second project" && match?.textContent?.includes(text)
          && match.getBoundingClientRect().top < innerHeight;
      }, targetText).catch(() => false);
      if (found) break;
    }
    if (found) break;
    await pause(60);
  }
  assert.ok(found, "the selected result should reveal the exact message in the destination project");
  assert.deepEqual(await visible(), host, "opening the result reuses the native window");
  console.log("Saved Unicode search, unregistered history exclusion, and exact cross-project reveal passed");
} finally {
  await electron?.close().catch(() => {});
  stopDaemon(state);
  rmSync(scratch, { recursive: true, force: true });
}
