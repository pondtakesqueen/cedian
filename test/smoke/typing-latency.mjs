#!/usr/bin/env node
// Typing latency in the editor of any VS Code-based app (Cedian, stock VS Code, Cursor), measured
// the same way in each: from a key's keydown (its event time) to the end of the first frame
// that shows the typed character (a MutationObserver on the editor's lines sees it while the
// editor renders in a frame's rAF, and a message posted then runs once that frame's rendering
// is done and it was handed to the compositor). Keys come through Chromium's input pipeline (CDP), not the OS: it leaves out the
// HID and display scan-out, which are the same for every app on the machine.
// Scenarios: a small file, a 6,000-line TypeScript file, and (Cedian only, --stream) the same
// large file while an agent answer streams into the side pane on cedia's faux model.
// Usage: node test/smoke/typing-latency.mjs <App.app> [--keys 120] [--stream] [--out file.json]
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const args = process.argv.slice(2);
const app = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (!app) {
  console.error("usage: node test/smoke/typing-latency.mjs <App.app> [--keys 120] [--stream] [--out file.json]");
  process.exit(2);
}
const keys = Number(opt("--keys") ?? 120);
const stream = args.includes("--stream");

const base = realpathSync(mkdtempSync(join("/tmp", "cedian-typing-")));
const folder = join(base, "work");
mkdirSync(folder);
writeFileSync(join(folder, "small.ts"), "export const greeting = 'hello';\n\n");
const big = [];
for (let i = 0; i < 1000; i++) {
  big.push(`/** Module ${i}: keeps a running total and reports it. */`);
  big.push(`export function total${i}(values: readonly number[], start = ${i}): number {`);
  big.push(`  return values.reduce((sum, value) => sum + value * ${i % 7}, start);`);
  big.push("}");
  big.push(`export const label${i} = \`total ${i}: \${total${i}([1, 2, 3])}\`;`);
  big.push("");
}
writeFileSync(join(folder, "large.ts"), big.join("\n"));

let env = {};
if (stream) {
  const { offline, FAUX_MODEL } = await import("./gate-c-faux.mjs");
  env = offline(base, { app: folder });
  const long = Array.from({ length: 400 }, (_, i) => `## Part ${i}\n\n${"The daemon keeps the state and the window draws it. ".repeat(12)}\n\n\`\`\`ts\nexport const part${i} = ${i};\n\`\`\``).join("\n\n");
  writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(Array(6).fill({ when: "TYPING-STREAM", blocks: [{ type: "text", text: long }] })));
  Object.assign(process.env, env);
  env.FAUX_MODEL = FAUX_MODEL;
}
const { launch } = await import("./app.mjs");
const { electronApp, window } = await launch(app, {}, { folder });

/** Opens `file` through Quick Open and puts the cursor at the end of line `line`. */
async function open(file, line) {
  await window.keyboard.press("Meta+P");
  await window.locator(".quick-input-widget input").waitFor({ state: "visible", timeout: 10_000 });
  await window.keyboard.type(file);
  await pause(500);
  await window.keyboard.press("Enter");
  await window.locator(".monaco-editor .view-lines").first().waitFor({ state: "visible", timeout: 10_000 });
  await pause(800);
  await window.keyboard.press("Control+G");
  await pause(300);
  await window.keyboard.type(String(line));
  await window.keyboard.press("Enter");
  await pause(300);
  await window.keyboard.press("End");
  await window.keyboard.press("Enter");
  await pause(500);
}

/** Types `n` letters a key at a time, `gap` ms apart, and returns each key's latency. */
async function measure(n, gap = 60) {
  await window.evaluate(() => {
    const s = (globalThis.__typing = { samples: [], pending: null });
    const editor = document.activeElement?.closest(".monaco-editor") ?? document.querySelector(".monaco-editor.focused");
    const lines = editor?.querySelector(".view-lines");
    if (!lines) throw new Error("no focused editor");
    addEventListener("keydown", (e) => { if (e.key.length === 1) s.pending = e.timeStamp; }, true);
    const channel = new MessageChannel();
    new MutationObserver(() => {
      if (s.pending === null) return;
      const t0 = s.pending;
      s.pending = null;
      const seenAt = performance.now();
      channel.port1.onmessage = () => s.samples.push({ total: performance.now() - t0, toDom: seenAt - t0 });
      channel.port2.postMessage(0);
    }).observe(lines, { childList: true, subtree: true, characterData: true });
  });
  const letters = "abcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i < n; i++) {
    await window.keyboard.press(letters[i % letters.length]);
    await pause(gap);
  }
  await pause(300);
  const samples = await window.evaluate(() => globalThis.__typing.samples);
  return stats(samples.map((s) => s.total), samples.map((s) => s.toDom));
}

function stats(total, toDom) {
  const pct = (xs, p) => {
    const s = [...xs].sort((a, b) => a - b);
    return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1);
  };
  return { samples: total.length, p50: pct(total, 0.5), p95: pct(total, 0.95), worst: pct(total, 1), toDomP50: pct(toDom, 0.5) };
}

const report = { app, at: new Date().toISOString(), keys, scenarios: {} };
try {
  await window.locator(".monaco-workbench").waitFor({ state: "visible", timeout: 60_000 });
  await pause(4000);
  await open("small.ts", 2);
  report.scenarios.small = await measure(keys);
  await open("large.ts", 3000);
  report.scenarios.large = await measure(keys);
  if (stream) {
    const pane = window.locator(".cedian-agent-pane.live").first();
    await pane.locator('select[data-chip="model"]').selectOption(env.FAUX_MODEL, { timeout: 30_000 });
    await pane.locator(".composer textarea").fill("TYPING-STREAM: write it out.");
    await pane.locator(".composer textarea").press("Enter");
    await window.waitForFunction(() => /Part 2/.test(document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? ""), null, { timeout: 30_000 });
    await open("large.ts", 4000);
    report.scenarios.largeWhileStreaming = await measure(keys);
    report.streamStillGoing = await window.evaluate(() => !/Part 399/.test(document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? ""));
  }
} catch (e) {
  report.error = String(e?.stack ?? e).slice(0, 800);
} finally {
  const out = opt("--out");
  if (out) writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await electronApp.close().catch(() => {});
}
