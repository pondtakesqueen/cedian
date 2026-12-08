#!/usr/bin/env node
// Usage: node test/smoke/sidebar-resize.mjs /path/to/Cedian.app
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { offline, repo } from "./gate-c-faux.mjs";

const app = process.argv[2];
assert(app, "pass the path to Cedian.app");
const scratch = realpathSync(mkdtempSync("/tmp/cds-"));
let electronApp;
let stopDaemon;
try {
  const folder = repo(scratch, "project");
  Object.assign(process.env, offline(scratch, { project: folder }), { TMPDIR: scratch });
  const smoke = await import("./app.mjs");
  stopDaemon = smoke.stopDaemon;
  const launched = await smoke.launch(app, {}, { folder, user: join(scratch, "user") });
  electronApp = launched.electronApp;
  const { window } = launched;
  const resize = (width) => electronApp.evaluate(({ BrowserWindow }, w) => {
    BrowserWindow.getAllWindows().find((win) => win.isVisible()).setSize(w, 680);
  }, width);
  const sidebar = () => window.evaluate(() => {
    const workbench = document.querySelector(".monaco-workbench");
    const rect = workbench.getBoundingClientRect();
    const panel = document.querySelector(".part.sidebar");
    const panelRect = panel.getBoundingClientRect();
    const visible = !workbench.classList.contains("nosidebar");
    const boundary = visible ? panelRect.right : rect.left;
    const y = Math.round(rect.top + rect.height / 2);
    const handles = [...document.querySelectorAll(".monaco-sash.vertical")].map((el) => {
      const { left, top, bottom, width } = el.getBoundingClientRect();
      return { x: left + width / 2, y, containsY: top <= y && y < bottom };
    });
    const sash = handles.filter((handle) => handle.containsY && Math.abs(handle.x - boundary) <= 8)
      .sort((a, b) => Math.abs(a.x - boundary) - Math.abs(b.x - boundary))[0];
    return { visible, width: panel.offsetWidth, sash };
  });
  async function startDrag() {
    const { sash, visible } = await sidebar();
    assert(sash, "expected a drag handle at the sidebar boundary");
    const start = visible ? Math.round(sash.x) : 5;
    await window.mouse.move(start, sash.y);
    await window.mouse.down();
    return { start, move: (x, steps = 1) => window.mouse.move(x, sash.y, { steps }) };
  }
  const shown = () => window.waitForFunction(() =>
    !document.querySelector(".monaco-workbench").classList.contains("nosidebar"), undefined, { timeout: 3000 });
  const hidden = () => window.waitForFunction(() =>
    document.querySelector(".monaco-workbench").classList.contains("nosidebar"), undefined, { timeout: 3000 });

  await window.locator(".cedian-thread-list").waitFor({ timeout: 60_000 });
  await resize(980);
  await window.waitForFunction(() => innerWidth === 980);
  let drag = await startDrag();
  await drag.move(320);
  await window.mouse.up();
  const { width: remembered } = await sidebar();
  assert(remembered >= 300 && remembered <= 340, `set custom width, got ${remembered}px`);

  drag = await startDrag();
  await drag.move(20);
  await hidden();
  await drag.move(95);
  const stayedHiddenNearThreshold = !(await sidebar()).visible;
  await drag.move(drag.start);
  await shown();
  const reverseWidth = (await sidebar()).width;
  await drag.move(20);
  await hidden();
  await window.mouse.up();

  for (const width of [880, 1140]) {
    await resize(width);
    await window.waitForFunction((w) => innerWidth === w, width);
    assert.equal((await sidebar()).visible, false, `resizing the window to ${width}px must leave the sidebar hidden`);
  }

  const failures = [];
  if (reverseWidth !== remembered) {
    failures.push(`reversing to the drag origin expected ${remembered}px, got ${reverseWidth}px`);
  }
  if (!stayedHiddenNearThreshold) {
    failures.push("a small move around the collapse threshold reopened the sidebar");
  }
  drag = await startDrag();
  await drag.move(140, 16);
  await window.mouse.up();
  const edge = await sidebar();
  if (!edge.visible || edge.width !== remembered) {
    failures.push(`edge drag expected ${remembered}px, got ${edge.visible ? edge.width + "px" : "hidden"}`);
  }

  if (edge.visible) {
    drag = await startDrag();
    await drag.move(20);
    await hidden();
    await window.mouse.up();
  }
  await window.keyboard.press("Meta+B");
  await shown();
  if ((await sidebar()).width !== remembered) {
    failures.push(`⌘B expected ${remembered}px, got ${(await sidebar()).width}px`);
  }
  assert.deepEqual(failures, [], failures.join("\n"));
  console.log(`PASS: reverse drag, threshold, resize, edge drag and ⌘B (restored ${remembered}px)`);
} finally {
  try {
    await electronApp?.close();
  } finally {
    stopDaemon?.(process.env.CEDIAN_STATE_DIR);
    rmSync(scratch, { recursive: true, force: true });
  }
}
