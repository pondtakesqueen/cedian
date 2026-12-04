#!/usr/bin/env node
// Hunts the sidebar that shrinks by itself: the built app's side bar width (and where the
// workbench's parts sit) after each thing that lays the window out again: losing focus to
// another window, a smaller window and back, hiding and showing the side bar, a reload, and a
// quit and relaunch on the same profile. Prints each step's widths; a step that moved them is
// the lead.
// Usage: node test/smoke/sidebar-width.mjs <Cedian.app> [--out file.json]
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { offline, repo as makeRepo } from "./gate-c-faux.mjs";

const args = process.argv.slice(2);
const app = args[0];
if (!app) {
  console.error("usage: node test/smoke/sidebar-width.mjs <Cedian.app> [--out file.json]");
  process.exit(2);
}
const base = realpathSync(mkdtempSync(join("/tmp", "cedian-sidebar-")));
const folder = makeRepo(base, "app");
Object.assign(process.env, offline(base, { app: folder }));
const { launch } = await import("./app.mjs");
const user = join(base, "user");
const steps = [];

const parts = (window) =>
  window.evaluate(() => {
    const box = (sel) => {
      const n = document.querySelector(sel);
      if (!n || !n.offsetParent) return null;
      const r = n.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      window: { w: innerWidth, h: innerHeight },
      sidebar: box(".part.sidebar"),
      auxiliarybar: box(".part.auxiliarybar"),
      editor: box(".part.editor"),
      titlebar: box(".part.titlebar"),
    };
  });

async function record(window, step) {
  await pause(700);
  const p = await parts(window);
  steps.push({ step, ...p });
  const last = steps.at(-2);
  const moved = last && JSON.stringify([last.sidebar, last.auxiliarybar, last.editor]) !== JSON.stringify([p.sidebar, p.auxiliarybar, p.editor]);
  console.error(`${moved ? "MOVED " : "      "}${step}: sidebar ${JSON.stringify(p.sidebar)} aux ${JSON.stringify(p.auxiliarybar)} editor ${JSON.stringify(p.editor)} title ${JSON.stringify(p.titlebar)}`);
}

let { electronApp, window } = await launch(app, {}, { folder, user });
const resize = (w, h) => electronApp.evaluate(({ BrowserWindow }, [w, h]) => { for (const b of BrowserWindow.getAllWindows()) if (b.isVisible()) b.setSize(w, h); }, [w, h]);
try {
  await window.locator(".monaco-workbench").waitFor({ state: "visible", timeout: 60_000 });
  await pause(4000);
  await record(window, "start");
  for (let i = 0; i < 3; i++) await record(window, `idle ${i + 1}`);
  // Another window takes focus, then this one gets it back.
  await window.keyboard.press("Meta+Shift+N");
  await pause(3000);
  await record(window, "other window focused");
  for (const page of electronApp.windows()) if (page !== window) await page.close().catch(() => {});
  await window.bringToFront();
  await record(window, "back in front");
  // Smaller and back.
  for (const [w, h] of [[1100, 760], [900, 700], [1440, 900]]) {
    await resize(w, h);
    await record(window, `window ${w}x${h}`);
  }
  // Hide and show the side bar a few times.
  for (let i = 0; i < 3; i++) {
    await window.keyboard.press("Meta+B");
    await pause(400);
    await window.keyboard.press("Meta+B");
    await record(window, `side bar hidden and shown ${i + 1}`);
  }
  // Reload the window.
  await window.keyboard.press("Meta+R");
  await pause(6000);
  window = electronApp.windows().find((p) => !p.url().startsWith("devtools")) ?? window;
  await window.locator(".monaco-workbench").waitFor({ state: "visible", timeout: 60_000 });
  await pause(3000);
  await record(window, "reloaded");
  // Quit and relaunch on the same profile, three times.
  for (let i = 0; i < 3; i++) {
    await electronApp.close();
    ({ electronApp, window } = await launch(app, {}, { folder, user, restore: true }));
    await window.locator(".monaco-workbench").waitFor({ state: "visible", timeout: 60_000 });
    await pause(5000);
    await record(window, `relaunch ${i + 1}`);
  }
} catch (e) {
  steps.push({ error: String(e?.stack ?? e).slice(0, 600) });
} finally {
  const out = args[args.indexOf("--out") + 1];
  if (args.includes("--out")) writeFileSync(out, JSON.stringify(steps, null, 2));
  await electronApp.close().catch(() => {});
}
