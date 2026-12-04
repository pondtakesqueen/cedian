#!/usr/bin/env node
// ⌘P (Quick Open) in a big repository, as a person meets it: the app opened on <folder>, then
// ⌘P and a query typed a letter at a time, timing each letter to the list showing a result
// whose path holds it, the first ⌘P after launch (the file index cold) apart from the rest.
// Usage: node test/smoke/quick-open.mjs <App.app> <folder> [--query name] [--out file.json]
import { writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const args = process.argv.slice(2);
const [app, folder] = args;
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (!app || !folder) {
  console.error("usage: node test/smoke/quick-open.mjs <App.app> <folder> [--query name] [--out file.json]");
  process.exit(2);
}
const query = opt("--query") ?? "editorgroupsservice";
const { launch } = await import("./app.mjs");
const { electronApp, window } = await launch(app, {}, { folder });
const report = { app, folder, query, at: new Date().toISOString(), rounds: [] };

/** ⌘P, then the query a letter at a time: each letter's time to a list that has caught up. */
async function round() {
  const t0 = Date.now();
  await window.keyboard.press("Meta+P");
  await window.locator(".quick-input-widget input").waitFor({ state: "visible", timeout: 10_000 });
  const opened = Date.now() - t0;
  const letters = [];
  for (let i = 0; i < query.length; i++) {
    const typed = query.slice(0, i + 1);
    const start = Date.now();
    await window.keyboard.type(query[i]);
    // Caught up: the input says what was typed and the first row's label matches it in order.
    const ok = await window.waitForFunction((q) => {
      const row = document.querySelector(".quick-input-widget .monaco-list-row .label-name");
      if (!row) return false;
      const name = (row.textContent ?? "").toLowerCase();
      let at = 0;
      for (const c of q) { at = name.indexOf(c, at); if (at < 0) return false; at++; }
      return true;
    }, typed.replace(/[^a-z]/g, ""), { timeout: 20_000, polling: "raf" }).then(() => true, () => false);
    letters.push({ typed, ms: Date.now() - start, ok });
  }
  const first = await window.locator(".quick-input-widget .monaco-list-row").first().textContent().catch(() => "");
  await window.keyboard.press("Escape");
  await pause(500);
  const ms = letters.map((l) => l.ms).sort((a, b) => a - b);
  return { openMs: opened, letters, p50: ms[ms.length >> 1], worst: ms.at(-1), first };
}

try {
  await window.locator(".monaco-workbench").waitFor({ state: "visible", timeout: 60_000 });
  await pause(3000);
  for (let i = 0; i < 4; i++) report.rounds.push(await round());
} catch (e) {
  report.error = String(e?.stack ?? e).slice(0, 600);
} finally {
  if (opt("--out")) writeFileSync(opt("--out"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.rounds.map(({ letters, ...r }) => ({ ...r, slow: letters.filter((l) => l.ms > 150 || !l.ok) })), null, 1));
  if (report.error) console.log(report.error);
  await electronApp.close().catch(() => {});
}
