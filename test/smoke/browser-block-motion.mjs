#!/usr/bin/env node
// Measures the packaged app with a real Electron WebContentsView and a local test page.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { launch } from "./app.mjs";

const [app, output] = process.argv.slice(2);
if (!app) throw new Error("usage: node test/smoke/browser-block-motion.mjs <Cedian.app> [results.json]");
const scratch = mkdtempSync("/tmp/cedian-motion-");
process.env.CEDIA_HOME = join(scratch, "cedia");
process.env.CEDIAN_STATE_DIR = join(scratch, "daemon");
mkdirSync(process.env.CEDIA_HOME);
mkdirSync(process.env.CEDIAN_STATE_DIR);
const exe = realpathSync(join(app, "Contents", "MacOS", "cedian-daemon"));
const sockets = new Set();
const desktop = { layout: {} };
const settings = () => ({ kind: "settings", desktop, path: join(process.env.CEDIA_HOME, "settings.json") });
const fixture = createSocketServer((socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => sockets.delete(socket));
  socket.setEncoding("utf8");
  let pending = "";
  socket.on("data", chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf("\n")) !== -1) {
      const request = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      if (request.op === "settings") socket.write(JSON.stringify(settings()) + "\n");
      if (request.op !== "patch_project_layout") continue;
      const key = request.cwd.replace(/^\//, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
      const project = desktop.layout[key] ??= {};
      for (const [field, value] of Object.entries(request.changes)) {
        if (value == null) delete project[field];
        else project[field] = value;
      }
      for (const client of sockets) client.write(JSON.stringify(settings()) + "\n");
    }
  });
  const welcome = {
    kind: "welcome", daemon: "motion-fixture", protocol: "fixture",
    build: { exe, modified: Math.floor(statSync(exe).mtimeMs / 1000) },
    cedia: { Ok: { name: "cedia", version: "0.0.0-fixture", protocol: "fixture", capabilities: [] } },
  };
  socket.write(`${JSON.stringify(welcome)}\n${JSON.stringify(settings())}\n`);
});
await new Promise((resolve, reject) => {
  fixture.once("error", reject);
  fixture.listen(join(process.env.CEDIAN_STATE_DIR, "daemon.sock"), resolve);
});
const site = createServer((_, response) => {
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end('<!doctype html><title>Motion fixture</title><h1>Browser block</h1><p>Local page for resize and drag.</p>');
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${site.address().port}/`;
const user = join(scratch, "user");
mkdirSync(join(user, "User"), { recursive: true });
writeFileSync(join(user, "User", "keybindings.json"), JSON.stringify([
  { key: "ctrl+alt+b", command: "workbench.action.browser.open", args: url },
  { key: "ctrl+alt+p", command: "cedian.floatBrowser" },
]));

const result = { app, idle: null, gestures: [] };
const intervals = (samples) => samples.slice(1).map((sample, i) => sample - samples[i]);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
function stats(timestamps, budget) {
  const raw = intervals(timestamps);
  const sorted = [...raw].sort((a, b) => a - b);
  const rounded = (n) => Number(n.toFixed(2));
  assert.ok(raw.length >= 6, "enough renderer frames to measure");
  return {
    frames: raw.length,
    fps: rounded(raw.length * 1000 / (timestamps.at(-1) - timestamps[0])),
    p50Ms: rounded(median(raw)),
    p95Ms: rounded(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    maxMs: rounded(sorted.at(-1)),
    overBudget: raw.filter((n) => n > budget * 1.5).length,
    frameMs: raw.map(rounded),
  };
}

let electronApp;
try {
  const { electronApp: launched, window: page } = await launch(app, {}, { user });
  electronApp = launched;
  const win = await electronApp.evaluateHandle(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]);
  await win.evaluate((w) => { w.setSize(1360, 900); w.center(); w.focus(); });
  await page.locator(".cedian-agent-pane.live").first().waitFor({ timeout: 30_000 });
  const pip = page.locator('.cedian-pip[data-kind="browser"]');
  const head = pip.locator(".pip-head");
  const frame = page.locator(".cedian-blocks");
  const guest = () => win.evaluate((window, address) => {
    const pending = [window.contentView];
    let view;
    while (pending.length && !view) {
      const child = pending.pop();
      if (child.webContents?.getURL() === address) view = child;
      else pending.push(...child.children);
    }
    return view ? { visible: view.getVisible(), bounds: view.getBounds() } : null;
  }, url);
  async function guestVisible(wanted) {
    const until = Date.now() + 6000;
    while (Date.now() < until) {
      const state = await guest();
      if (state?.visible === wanted) return state;
      await pause(25);
    }
    throw new Error(`native browser did not become ${wanted ? "visible" : "hidden"}`);
  }
  async function settled() {
    await pip.evaluate((element) => Promise.allSettled(element.getAnimations().map((a) => a.finished)));
    return guestVisible(true);
  }
  async function startFrames() {
    await page.evaluate(() => {
      const measure = { times: [], callbackId: 0 };
      globalThis.__cedianMotion = measure;
      const tick = (time) => {
        measure.times.push(time);
        measure.callbackId = requestAnimationFrame(tick);
      };
      measure.callbackId = requestAnimationFrame(tick);
    });
  }
  const readFrames = () => page.evaluate(() => {
    const measure = globalThis.__cedianMotion;
    cancelAnimationFrame(measure.callbackId);
    return measure.times;
  });
  await page.keyboard.press("Control+Alt+b");
  await guestVisible(true);
  await page.keyboard.press("Control+Alt+p");
  await pip.waitFor({ timeout: 12_000 });
  await settled();
  const captureCount = await electronApp.evaluateHandle(({ webContents }, address) => {
    const contents = webContents.getAllWebContents().find(view => view.getURL() === address);
    if (!contents) throw new Error("Missing Browser for screenshot tracing");
    const capture = contents.capturePage.bind(contents);
    let count = 0;
    contents.capturePage = (...args) => {
      count++;
      return capture(...args);
    };
    return () => count;
  }, url);
  await startFrames();
  await pause(700);
  const idle = await readFrames();
  const frameBudget = median(intervals(idle));
  result.idle = stats(idle, frameBudget);
  await page.waitForFunction(() => {
    const picture = document.querySelector('.cedian-native-float .shot');
    return picture?.complete && picture.naturalWidth > 0;
  }, undefined, { timeout: 5000 });
  const viewport = await frame.boundingBox();

  async function gesture(kind, from, to) {
    await page.mouse.move(from.x, from.y);
    const capturesBefore = await captureCount.evaluate(read => read());
    await page.mouse.down();
    try {
      await startFrames();
      const pace = performance.now();
      for (let i = 1; i <= 28; i++) {
        await pause(Math.max(0, pace + i * frameBudget - performance.now()));
        await page.mouse.move(from.x + (to.x - from.x) * i / 28, from.y + (to.y - from.y) * i / 28);
      }
      const timestamps = await readFrames();
      // Pausing while held must keep the native view off the workbench's input.
      await pause(145);
      assert.equal((await guest()).visible, false, "the native view stays hidden while held still");
      assert.equal(await pip.locator(".shot").evaluate(picture => picture.hidden), false, "the cached image covers the hidden page");
      assert.equal(await captureCount.evaluate(read => read()), capturesBefore, "a held Browser gesture does not start screenshot capture");
      result.gestures.push({ kind, ...stats(timestamps, frameBudget) });
    } finally {
      await page.mouse.up();
    }
    await settled();
  }
  async function moveTo(corner) {
    const box = await pip.boundingBox();
    const from = { x: box.x + 65, y: box.y + 15 };
    const right = corner.endsWith("r");
    const bottom = corner.startsWith("b");
    const to = {
      x: viewport.x + (right ? viewport.width - box.width - 12 : 12) + 65,
      y: viewport.y + (bottom ? viewport.height - box.height - 12 : 12) + 15,
    };
    await gesture("move", from, to);
    assert.equal(await pip.getAttribute("data-corner"), corner, "the card reached the requested corner");
  }
  async function resize(corner, axes, delta) {
    const state = await guest();
    const grip = await pip.locator(`.g-${axes}`).boundingBox();
    const before = await pip.boundingBox();
    const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    const { x, y, width, height } = state.bounds;
    assert.ok(from.x < x || from.x >= x + width || from.y < y || from.y >= y + height,
      `the native page must leave the ${corner} ${axes} grip exposed`);
    const dx = axes === "y" ? 0 : delta * (corner.endsWith("r") ? -1 : 1);
    const dy = axes === "x" ? 0 : delta * (corner.startsWith("b") ? -1 : 1);
    await gesture(`resize-${axes}`, from, { x: from.x + dx, y: from.y + dy });
    const after = await pip.boundingBox();
    assert.ok(Math.abs(after.width - (before.width + (dx ? delta : 0))) <= 1, `${corner} ${axes} width follows the grip`);
    assert.ok(Math.abs(after.height - (before.height + (dy ? delta : 0))) <= 1, `${corner} ${axes} height follows the grip`);
    const anchor = (box) => [box.x + (corner.endsWith("r") ? box.width : 0), box.y + (corner.startsWith("b") ? box.height : 0)];
    assert.deepEqual(anchor(after), anchor(before), "resizing holds the resting corner");
  }

  for (const corner of ["tl", "tr", "br", "bl"]) {
    await moveTo(corner);
    for (const axes of ["x", "y", "xy"]) {
      await resize(corner, axes, 45);
      await resize(corner, axes, -45);
    }
  }
  await head.locator(".pip-expand").click();
  await settled();
  assert.ok(await pip.evaluate((element) => element.classList.contains("zoomed")), "expand fills the available frame");
  await head.locator(".pip-expand").click();
  await settled();
  assert.equal((await guest()).visible, true, "the original page returns after zoom and resize");
  await moveTo("tr");
  await resize("tr", "xy", 45);
  const box = await pip.boundingBox();
  const lastUrl = new URL("/restored?view=browser#check", url).href;
  await electronApp.evaluate(async ({ webContents }, [from, to]) => {
    const guest = webContents.getAllWebContents().find(contents => contents.getURL() === from);
    if (!guest) throw new Error("Missing floating Browser contents");
    await guest.loadURL(to);
  }, [url, lastUrl]);
  const deadline = Date.now() + 5000;
  while (!Object.values(desktop.layout).some(layout => layout.pip?.some(block => block.url === lastUrl))) {
    if (Date.now() >= deadline) throw new Error("The floating Browser did not save the final navigation");
    await pause(30);
  }
  await electronApp.close();
  electronApp = undefined;
  const reopened = await launch(app, {}, { user, restore: true });
  electronApp = reopened.electronApp;
  const reopenedWindow = await electronApp.evaluateHandle(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]);
  await reopenedWindow.evaluate(w => { w.setSize(1360, 900); w.center(); w.focus(); });
  const restored = reopened.window.locator('.cedian-pip[data-kind="browser"]');
  await restored.waitFor({ timeout: 15_000 });
  assert.equal(await restored.getAttribute("data-corner"), "tr");
  const restoredBox = await restored.boundingBox();
  assert.deepEqual({ width: restoredBox.width, height: restoredBox.height }, { width: box.width, height: box.height });
  const restoreDeadline = Date.now() + 15_000;
  while (!await electronApp.evaluate(({ webContents }, address) => webContents.getAllWebContents().some(contents => contents.getURL() === address), lastUrl)) {
    if (Date.now() >= restoreDeadline) throw new Error("The floating Browser did not reopen its saved address");
    await pause(30);
  }
  result.restored = { url: lastUrl, corner: "tr", width: restoredBox.width, height: restoredBox.height };
} catch (error) {
  result.error = error.message;
  console.error(error);
  process.exitCode = 1;
} finally {
  if (output) writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ ...result, gestures: result.gestures.map(({ frameMs, ...entry }) => entry) }));
  if (electronApp) {
    const processHandle = electronApp.process();
    await Promise.race([electronApp.close().catch(() => {}), pause(5000, undefined, { ref: false })]);
    if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill("SIGTERM");
  }
  site.close();
  for (const socket of sockets) socket.destroy();
  fixture.close();
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
