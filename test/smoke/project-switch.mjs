#!/usr/bin/env node
// Exercises the real project's tab strip with four isolated workspaces. The app must keep one
// native BrowserWindow and one live renderer/WebContentsView per open project. Measures the
// pointer-down-to-next-frame interval and Electron process-tree RSS. No model calls.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { launch, treeRssMb } from "./app.mjs";

const [app, output, mode] = process.argv.slice(2);
const baseline = mode === "--baseline";
const startupPicker = mode === "--startup-picker";
if (!app) {
  console.error("usage: node test/smoke/project-switch.mjs <Cedian.app> [results.json] [--baseline|--startup-picker]");
  process.exit(2);
}

const scratch = realpathSync(mkdtempSync("/tmp/cedian-switch-"));
const user = join(scratch, "user");
const daemon = realpathSync(join(app, "Contents", "MacOS", "cedian-daemon"));
const projects = Array.from({ length: 4 }, (_, i) => {
  const name = `Project-${i + 1}`;
  const root = join(scratch, name);
  const file = `switch-${i + 1}.txt`;
  mkdirSync(root);
  const original = `original-${i + 1}\n`;
  writeFileSync(join(root, file), original);
  return {
    root, name, file, original,
    buffer: `unsaved-${i + 1}`,
    draft: `chat-draft-${i + 1}`,
    answer: `project-answer-${i + 1}`,
    thread: `t-${i + 1}`,
    token: `project${i + 1}`,
  };
});
const desktop = { projects: projects.map((project) => project.root) };
const closingWorkspaceSettings = join(projects.at(-1).root, ".vscode");
mkdirSync(closingWorkspaceSettings);
writeFileSync(join(closingWorkspaceSettings, "settings.json"), JSON.stringify({ "terminal.integrated.confirmOnExit": "always" }));
const projectByRoot = new Map(projects.map((project) => [project.root, project]));
const projectByThread = new Map(projects.map((project) => [project.thread, project]));
const settingsPath = join(scratch, "cedia", "settings.json");
const probeSource = join(scratch, "onscreen.swift");
const probe = join(scratch, "onscreen");
// The Window Server counts on-screen workbench frames, excluding the tiny AppKit
// traffic-lights helpers attached to the custom title bar on macOS.
writeFileSync(probeSource, `
import CoreGraphics
import Foundation
let pid = Int(CommandLine.arguments[1])
func visibleFrames() -> Int {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []
    return windows.filter {
        guard let size = $0[kCGWindowBounds as String] as? [String: CGFloat] else { return false }
        return ($0[kCGWindowOwnerPID as String] as? Int) == pid && ($0[kCGWindowLayer as String] as? Int) == 0
            && ($0[kCGWindowAlpha as String] as? CGFloat ?? 1) > 0
            && (size["Width"] ?? 0) > 200 && (size["Height"] ?? 0) > 200
    }.count
}
if CommandLine.arguments.contains("--watch") {
    var previous = -1
    while true {
        let count = visibleFrames()
        if count != previous {
            print(count)
            fflush(stdout)
            previous = count
        }
        Thread.sleep(forTimeInterval: 0.015)
    }
} else {
    print(visibleFrames())
}
`);
const build = { exe: daemon, modified: Math.floor(statSync(daemon).mtimeMs / 1000) };
const sockets = new Set();
const threadSockets = new Map();
const composerDrafts = new Map();
const threadInfo = (project, status = "done", suffix = "") => ({
  id: project.thread + suffix, title: project.name + suffix, task: project.name, since: "",
  archived: false, messages: [], pending: [], sessions: [], status, state: status,
  updated_at: "2026-11-01T00:00:00.000Z",
});

const fixture = createServer((socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => sockets.delete(socket));
  socket.setEncoding("utf8");
  const send = (notice) => socket.write(JSON.stringify(notice) + "\n");
  send({
    kind: "welcome", daemon: "project-switch-fixture", build, protocol: "fixture",
    cedia: { Ok: { name: "cedia", version: "0.0.0-fixture", protocol: "fixture", capabilities: ["threads"] } },
  });
  let pending = "";
  socket.on("data", (chunk) => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf("\n")) !== -1) {
      const { op, cwd, thread, key, value, slot, draft } = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      const settingsNotice = { kind: "settings", desktop, path: settingsPath };
      if (op === "settings") send(settingsNotice);
      if (op === "set_desktop" && key === "projects") {
        desktop.projects = value;
        for (const client of sockets) client.write(JSON.stringify(settingsNotice) + "\n");
      }
      if (op === "commands") send({ kind: "commands", cwd, commands: [] });
      const composer = JSON.stringify([cwd, slot]);
      if (op === "load_draft") send({ kind: "composer_draft", cwd, slot, draft: composerDrafts.get(composer) ?? null });
      if (op === "save_draft") composerDrafts.set(composer, draft);
      if (op === "threads") {
        const project = projectByRoot.get(cwd);
        const threads = project ? [threadInfo(project)] : [];
        send({ kind: "threads", cwd, threads });
      }
      if (op === "open" && projectByThread.has(thread)) {
        const project = projectByThread.get(thread);
        threadSockets.set(thread, socket);
        send({ kind: "blocks", thread, from: 0, blocks: [{ kind: "text", text: project.answer, streaming: false }], run_cost: 0 });
        send({ kind: "caught", thread });
        send({ kind: "status", thread, status: "done" });
      }
    }
  });
});

process.env.CEDIAN_STATE_DIR = scratch;
process.env.CEDIA_HOME = join(scratch, "cedia");
process.env.CEDIAN_DAEMON = daemon;
mkdirSync(join(user, "User"), { recursive: true });
writeFileSync(join(user, "User", "keybindings.json"), JSON.stringify([
  { key: "ctrl+alt+t", command: "workbench.action.terminal.new" },
  { key: "ctrl+alt+j", command: "cedian.switchProject" },
]));
const settings = {
  "files.autoSave": "off",
  "workbench.editor.enablePreview": false,
  "workbench.editor.enablePreviewFromQuickOpen": false,
  "window.dialogStyle": "custom",
  "terminal.integrated.shellIntegration.enabled": false,
  "terminal.integrated.gpuAcceleration": "off",
  "terminal.integrated.profiles.osx": { "Smoke shell": { path: "/bin/sh", args: ["-i"] } },
  "terminal.integrated.defaultProfile.osx": "Smoke shell",
};
const wait = { timeout: 12_000 };
const mod = process.platform === "darwin" ? "Meta" : "Control";
const pane = (page) => page.locator(".cedian-agent-pane.live:visible").first();
const lines = (page) => page.locator(".part.editor .monaco-editor .view-lines:visible").first();
const terminal = (page) => page.locator(".terminal-wrapper .xterm:visible").first();
const tab = (page, project) => page.locator(".cedian-project-tab:visible").filter({ hasText: project.name }).locator(".name");
const memory = [];
const restoredFrames = [];
const warmMs = [];
const firstVisitMs = [];
let tabLayout;
let tabFocusRestored;
let narrowTabScroll;
let tabBadgeUpdates;
let restoredStartup;
const framesOnSwitch = [];
const live = new Map();
const nativeWindowCounts = [];
let electronApp;
let processHandle;
let windowWatch;
const frameTrace = [];
let warmFrameTrace = [];

function watchFrames(pid) {
  const monitor = spawn(probe, [String(pid), "--watch"], { stdio: ["ignore", "pipe", "inherit"] });
  let pending = "";
  monitor.stdout.setEncoding("utf8");
  monitor.stdout.on("data", (chunk) => {
    const rows = (pending + chunk).split("\n");
    pending = rows.pop();
    frameTrace.push(...rows.map(Number));
  });
  return monitor;
}

async function activePage(project, knownPage) {
  const stop = Date.now() + 20_000;
  while (Date.now() < stop) {
    // A detached renderer can report DOM focus under the Electron driver. Use the
    // workbench attached to the actual host to identify what the person sees.
    const attachedWindowId = baseline ? null : await electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.isVisible());
      const pending = window ? [window.contentView] : [];
      while (pending.length) {
        const view = pending.pop();
        if (view.webContents?.getURL().endsWith('/workbench.html')) return 1_000_000_000 + view.webContents.id;
        pending.push(...view.children);
      }
      return null;
    });
    if (!baseline && attachedWindowId === null) {
      await pause(12);
      continue;
    }
    const pages = knownPage ? [knownPage] : electronApp.context().pages();
    for (const page of pages) {
      if (page.isClosed()) continue;
      const ready = await page.evaluate(({ name, attachedWindowId }) => {
        return document.hasFocus()
          && (attachedWindowId === null || window.vscode?.context.configuration()?.windowId === attachedWindowId)
          && !!document.querySelector(".cedian-agent-pane.live")
          && [...document.querySelectorAll(".cedian-project-tab.on .name")].some((el) => el.textContent === name)
          && !document.querySelector(".monaco-workbench.cedian-curtain, .monaco-workbench.cedian-curtain-lifting");
      }, { name: project.name, attachedWindowId }).catch(() => false);
      if (ready) return page;
    }
    await pause(12);
  }
  throw new Error(`Project did not become active: ${project.name}`);
}

async function nativeWindowCount() {
  return electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
}

async function assertSingleNativeWindow(context) {
  const count = await nativeWindowCount();
  nativeWindowCounts.push({ context, count });
  if (!baseline) {
    assert.equal(count, 1, `${context}: all projects must share exactly one native BrowserWindow`);
    const attached = await electronApp.evaluate(({ BrowserWindow }) => {
      const pending = [BrowserWindow.getAllWindows()[0].contentView];
      let workbenches = 0;
      while (pending.length) {
        const view = pending.pop();
        if (view.webContents?.getURL().endsWith('/workbench.html')) workbenches++;
        pending.push(...view.children);
      }
      return workbenches;
    });
    assert.equal(attached, 1, `${context}: only the selected workbench belongs to the native view tree`);
  }
  return count;
}

async function rendererCount() {
  return electronApp.evaluate(({ app }) => app.getAppMetrics().filter((process) => process.type === "Tab").length);
}

async function assertLiveProjectViews(context, expected = [...live.keys()]) {
  await assertSingleNativeWindow(context);
  for (const project of expected) {
    const state = live.get(project);
    assert.ok(state, `${context}: ${project.name} has no retained project WebContentsView`);
    assert.equal(state.page.isClosed(), false, `${context}: ${project.name} WebContentsView is closed`);
    assert.equal(await state.page.evaluate(() => window.__cedianProjectEpoch), state.epoch,
      `${context}: ${project.name} renderer epoch changed while inactive`);
  }
}

async function rendererEpoch(page) {
  const epoch = randomUUID();
  return page.evaluate((value) => {
    if (typeof window.__cedianProjectEpoch !== "string" || !window.__cedianProjectEpoch) {
      window.__cedianProjectEpoch = value;
    }
    return window.__cedianProjectEpoch;
  }, epoch);
}

async function sampleMemory() {
  const windows = await assertSingleNativeWindow("memory sample");
  const renderers = await rendererCount();
  assert.ok(renderers >= live.size,
    `memory sample keeps at least one live renderer per open project (got ${renderers}, expected ${live.size})`);
  return {
    rssMB: treeRssMb(processHandle.pid),
    windows,
    renderers,
    onScreenWindows: onScreenWindows(),
    daemonConnections: sockets.size,
  };
}

function onScreenWindows() {
  return Number(execFileSync(probe, [String(processHandle.pid)], { encoding: "utf8" }).trim());
}

async function assertTabLayout(page) {
  const win = await electronApp.evaluateHandle(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]);
  const [width, height] = await win.evaluate(window => window.getSize());
  const list = page.getByRole("tablist", { name: "Projects", exact: true });
  const measure = () => list.evaluate(element => ({
    widths: [...element.querySelectorAll(".cedian-project-tab")].map(tab => tab.getBoundingClientRect().width),
    listWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    scrollLeft: element.scrollLeft,
  }));
  const resize = async target => {
    await win.evaluate((window, [w, h]) => window.setSize(w, h), [target, height]);
    await page.waitForFunction(w => Math.abs(innerWidth - w) < 4, target);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  try {
    await resize(1280);
    const wide = await measure();
    assert.equal(wide.widths.length, 4);
    assert.ok(wide.widths.every(w => w === 152), `tabs use a shared width when space is available: ${JSON.stringify(wide)}`);
    await list.getByRole("tab").first().hover(wait);
    assert.deepEqual((await measure()).widths, wide.widths, "hovering the close control does not shift tabs");
    await resize(780);
    const compact = await measure();
    assert.ok(compact.widths.every(w => w > 112 && w < 152), `tabs shrink together: ${JSON.stringify(compact)}`);
    assert.equal(compact.scrollWidth, compact.listWidth, "tabs fit at an intermediate width");
    await resize(600);
    const narrow = await measure();
    assert.ok(narrow.widths.every(w => w >= 112 && w < 152), `tabs shrink within their width limits: ${JSON.stringify(narrow)}`);
    assert.ok(narrow.scrollWidth > narrow.listWidth, `more projects can be reached by scrolling: ${JSON.stringify(narrow)}`);
    const add = await page.getByRole("button", { name: "Open a project or add a repo" }).boundingBox();
    assert.ok(add && add.x + add.width <= 600, "the add button stays inside the window when tabs overflow");
    await list.locator("[aria-selected='true']").focus();
    await page.keyboard.press("Home");
    assert.ok(await list.getByRole("tab").first().evaluate(element => document.activeElement === element));
    assert.equal((await measure()).scrollLeft, 0, "Home reveals the first tab");
    await page.keyboard.press("ArrowRight");
    assert.ok(await list.getByRole("tab").nth(1).evaluate(element => document.activeElement === element));
    await page.keyboard.press("End");
    assert.ok(await list.getByRole("tab").last().evaluate(element => document.activeElement === element));
    assert.ok((await measure()).scrollLeft > 0, "End reveals the last tab");
    return { wide, compact, narrow, hoverKeepsWidths: true, plusVisible: true, keyboardScroll: true };
  } finally {
    await resize(width);
    await win.dispose();
  }
}

async function switchProject(from, project) {
  const prior = live.get(project);
  await assertSingleNativeWindow(`before switching to ${project.name}`);
  if (prior) {
    assert.equal(prior.page.isClosed(), false, `${project.name} WebContentsView closed before switch`);
  }
  await from.evaluate(() => {
    window.__cedianProjectPress = null;
    window.addEventListener("pointerdown", () => { window.__cedianProjectPress = Date.now(); }, { capture: true, once: true });
  });
  await tab(from, project).click(wait);
  const page = await activePage(project, prior?.page);
  const epoch = await rendererEpoch(page);
  const visibleAt = await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(Date.now()))));
  const pressedAt = await from.evaluate(() => window.__cedianProjectPress);
  assert.ok(Number.isFinite(pressedAt), "source workbench survived the switch and recorded the press");
  (prior ? warmMs : firstVisitMs).push(visibleAt - pressedAt);
  if (prior) assert.equal(epoch, prior.epoch, `${project.name} keeps its renderer/WebContents identity`);
  let count = onScreenWindows();
  if (!baseline && count === 0) {
    // Native ordering can be one display refresh behind renderer focus.
    await pause(25);
    count = onScreenWindows();
  }
  framesOnSwitch.push(count);
  if (!baseline) assert.equal(count, 1, "projects must share one physical on-screen window");
  await assertSingleNativeWindow(`after switching to ${project.name}`);
  if (prior) await assertLiveProjectViews(`${project.name} warm switch`);
  return page;
}

async function assertNarrowTabScroll(source, sourceProject, project) {
  const destination = live.get(project).page;
  const win = await electronApp.evaluateHandle(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]);
  const [width, height] = await win.evaluate(window => window.getSize());
  const strip = page => page.getByRole('tablist', { name: 'Projects', exact: true });
  const set = (page, offset) => strip(page).evaluate((list, value) => list.scrollLeft = value, offset);
  const get = page => strip(page).evaluate(list => list.scrollLeft);
  try {
    await win.evaluate((window, h) => window.setSize(600, h), height);
    for (const page of [source, destination]) await page.waitForFunction(() => Math.abs(innerWidth - 600) < 4);
    await set(source, 100);
    await set(destination, 36.5);
    const before = await get(source);
    const previous = await get(destination);
    assert.ok(Math.abs(before - previous) > 20, 'the hidden workbench starts with a different tab offset');
    const target = await tab(source, project).boundingBox(wait);
    assert.ok(target);
    await source.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
    const shown = await activePage(project, destination);
    const after = await get(shown);
    // Keep the initially selected project and the standard warm-switch sequence for the other checks.
    await tab(shown, sourceProject).click(wait);
    await activePage(sourceProject, source);
    assert.ok(Math.abs(after - before) <= 0.5, `tab position jumped from ${before}px to ${after}px (previous destination offset ${previous}px)`);
    return { before, previous, after };
  } finally {
    await win.evaluate((window, size) => window.setSize(...size), [width, height]);
    await source.waitForFunction(w => Math.abs(innerWidth - w) < 4, width);
    await win.dispose();
  }
}

async function measureTabBadgeUpdates(page) {
  const win = await electronApp.evaluateHandle(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]);
  const [width, height] = await win.evaluate(window => window.getSize());
  const broadcast = (project, badges) => {
    const threads = [threadInfo(project), ...badges.map((status, i) => threadInfo(project, status, `-badge-${i}`))];
    const line = JSON.stringify({ kind: "threads", cwd: project.root, threads }) + "\n";
    for (const socket of sockets) socket.write(line);
  };
  const stream = (project, block) => {
    const socket = threadSockets.get(project.thread);
    assert.ok(socket && !socket.destroyed, `${project.name} has a live stream connection`);
    socket.write(JSON.stringify({ thread: project.thread, ...block }) + "\n");
  };
  const read = page.locator(".cedian-project-tab.on");
  try {
    await win.evaluate((window, h) => window.setSize(600, h), height);
    await page.waitForFunction(() => Math.abs(innerWidth - 600) < 4);
    for (const project of projects) broadcast(project, ["working"]);
    await read.getByLabel("1 working", { exact: true }).waitFor(wait);
    await page.waitForFunction(() => document.querySelectorAll(".cedian-project-tab .count.working").length === 4);
    await page.evaluate(() => {
      const list = document.querySelector(".cedian-project-tab-list");
      const buttons = [...list.children];
      const working = buttons.map(button => button.querySelector(".working"));
      const focused = list.querySelector(".on");
      list.scrollLeft = 100;
      focused.focus({ preventScroll: true });
      const before = list.scrollLeft;
      const stats = { buttonMutations: 0, maxOffsetChange: 0, focusKept: true, frames: 0, over25ms: 0 };
      const observer = new MutationObserver(records => {
        for (const record of records) stats.buttonMutations += record.addedNodes.length + record.removedNodes.length;
      });
      observer.observe(list, { childList: true });
      let raf, last;
      const sample = stamp => {
        if (last !== undefined) {
          stats.frames++;
          if (stamp - last > 25) stats.over25ms++;
        }
        stats.maxOffsetChange = Math.max(stats.maxOffsetChange, Math.abs(list.scrollLeft - before));
        stats.focusKept &&= document.activeElement === focused;
        last = stamp;
        raf = requestAnimationFrame(sample);
      };
      raf = requestAnimationFrame(sample);
      window.__measureBadgeUpdates = () => {
        observer.disconnect();
        cancelAnimationFrame(raf);
        return { ...stats, before, after: list.scrollLeft,
          focusKept: stats.focusKept && document.activeElement === focused,
          buttonsKept: buttons.every((button, i) => list.children[i] === button),
          badgesKept: working.every((badge, i) => list.children[i].querySelector(".working") === badge),
        };
      };
    });
    for (const project of projects) stream(project, { kind: "blocks", from: 0, blocks: [{ kind: "text", text: project.answer, streaming: true }], run_cost: 0 });
    for (let step = 0; step < 24; step++) {
      for (const [index, project] of projects.entries()) {
        stream(project, { kind: "text", index: 0, append: " stream" });
        broadcast(project, (step + index) % 2 ? ["working", "working", "asking"] : ["working"]);
      }
      await pause(33);
    }
    for (const project of projects) broadcast(project, ["working", "working", "working"]);
    await page.waitForFunction(() => [...document.querySelectorAll(".cedian-project-tab .count.working")].filter(badge => badge.textContent === "3").length === 4);
    await pane(page).locator(".ans.streaming").filter({ hasText: " stream".repeat(24) }).waitFor(wait);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return await page.evaluate(() => window.__measureBadgeUpdates());
  } finally {
    for (const project of projects) {
      broadcast(project, []);
      stream(project, { kind: "blocks", from: 0, blocks: [{ kind: "text", text: project.answer, streaming: false }], run_cost: 0 });
    }
    await win.evaluate((window, size) => window.setSize(...size), [width, height]);
    await page.waitForFunction(w => Math.abs(innerWidth - w) < 4, width);
    await win.dispose();
  }
}

async function shellReport(page, token) {
  // A fresh marker prevents restored scrollback from passing the live-shell check.
  // The terminal's echoed command contains neither the assembled line nor the PID.
  const label = `PID_${randomUUID().slice(0, 8)}`;
  await terminal(page).locator(".xterm-screen").click(wait);
  await page.keyboard.insertText(`printf '\\n%s=%s:%s\\n' ${label} "$$" "$CEDIAN_SWITCH_TOKEN"`);
  await page.keyboard.press("Enter");
  const handle = await page.waitForFunction(({ label, token }) => {
    const rows = document.querySelector(".terminal-wrapper .xterm .xterm-rows");
    // Resizing the window can wrap a marker in a narrow terminal.
    const pattern = new RegExp(`${label}=(\\d+):${token}`);
    return rows && [...rows.children].map(row => row.textContent.trim()).join("").match(pattern)?.[0];
  }, { label, token }, wait);
  const line = await handle.jsonValue();
  return { line, pid: line.match(/=(\d+):/)[1] };
}

async function seedProject(page, project) {
  await page.keyboard.press(mod + "+p");
  const quickInput = page.locator(".quick-input-widget:visible input").first();
  await quickInput.fill(project.file, wait);
  await page.getByText(project.file, { exact: true }).and(page.locator(".quick-input-list *")).first().click(wait);
  await lines(page).locator(".view-line").first().click(wait);
  await page.keyboard.press(mod + "+a");
  await page.keyboard.insertText(project.buffer);
  await page.waitForFunction((buffer) => [...document.querySelectorAll(".part.editor .monaco-editor .view-lines")]
    .some((view) => view.textContent === buffer), project.buffer, wait);
  assert.equal(await lines(page).textContent(wait), project.buffer);
  await page.keyboard.press("Control+Alt+t");
  await terminal(page).locator(".xterm-screen").click(wait);
  await page.keyboard.insertText(`export CEDIAN_SWITCH_TOKEN=${project.token}`);
  await page.keyboard.press("Enter");
  const shell = await shellReport(page, project.token);
  await pane(page).locator("select.threads").selectOption(project.thread, wait);
  await pane(page).locator(".ans").filter({ hasText: project.answer }).waitFor(wait);
  await pane(page).locator("textarea").fill(project.draft, wait);
  live.set(project, { page, shell, epoch: await rendererEpoch(page) });
  await assertLiveProjectViews(`${project.name} seeded`);
}

async function assertProject(page, project, checkPid = false) {
  const { epoch, shell } = live.get(project);
  await assertSingleNativeWindow(`asserting ${project.name}`);
  assert.equal(await page.evaluate(() => window.__cedianProjectEpoch), epoch, `${project.name} renderer did not reload`);
  assert.equal(await lines(page).textContent(wait), project.buffer, `${project.name} keeps the unsaved editor`);
  assert.equal(readFileSync(join(project.root, project.file), "utf8"), project.original,
    `${project.name} did not save the dirty edit to disk`);
  assert.equal(await pane(page).locator("textarea").inputValue(wait), project.draft, `${project.name} keeps the chat draft`);
  assert.equal(await pane(page).locator(".ans").filter({ hasText: project.answer }).count(), 1, `${project.name} keeps the thread transcript`);
  assert.ok(await terminal(page).isVisible(), `${project.name} keeps the terminal visible`);
  const rows = await terminal(page).locator(".xterm-rows > div").allTextContents();
  assert.ok(rows.map(row => row.trim()).join("").includes(shell.line), `${project.name} keeps its terminal output`);
  if (checkPid) assert.equal((await shellReport(page, project.token)).pid, shell.pid, `${project.name} keeps the live shell`);
}

async function assertRestoredDraft(page, project) {
  await page.waitForFunction(draft => [...document.querySelectorAll(".cedian-agent-pane.live textarea")]
    .some(input => input.value === draft), project.draft, wait);
  assert.equal(await pane(page).locator("textarea").inputValue(wait), project.draft);
}

async function assertRestoredProject(page, project) {
  await assertRestoredDraft(page, project);
  await page.waitForFunction(buffer => [...document.querySelectorAll(".part.editor .monaco-editor .view-lines")]
    .some(view => view.textContent === buffer), project.buffer, wait);
  assert.equal(readFileSync(join(project.root, project.file), "utf8"), project.original,
    `${project.name} restores the dirty buffer without saving it to disk`);
}

async function assertTabFocusOnReturn(page, home, away) {
  const assertFocus = keyboard => page.evaluate(expectKeyboardFocus => {
    const list = document.querySelector(".cedian-project-tab-list");
    const selected = list.querySelector(".cedian-project-tab.on");
    const focused = document.activeElement;
    return selected.tabIndex === 0 && (expectKeyboardFocus ? focused === selected : !list.contains(focused));
  }, keyboard);
  for (const keyboard of [false, true]) {
    const target = page.locator(".cedian-project-tab").filter({ hasText: away.name });
    await target.focus();
    if (keyboard) await target.press("Enter", wait);
    else await target.click(wait);
    const other = await activePage(away, live.get(away).page);
    await tab(other, home).click(wait);
    await activePage(home, page);
    assert.ok(await assertFocus(keyboard), `returning restores the selected tab's focus state after ${keyboard ? "keyboard" : "pointer"} navigation`);
  }
}

async function closeCleanProject(page, closing, neighbour) {
  await assertLiveProjectViews("before closing project");
  // Save the scratch editor so only the terminal can request confirmation.
  await lines(page).click(wait);
  await page.keyboard.press(mod + "+s");
  const savedPath = join(closing.root, closing.file);
  const saveDeadline = Date.now() + wait.timeout;
  while (readFileSync(savedPath, "utf8").trim() !== closing.buffer && Date.now() < saveDeadline) {
    await pause(25);
  }
  assert.equal(readFileSync(savedPath, "utf8").trim(), closing.buffer, "the scratch editor is saved");

  const before = sockets.size;
  const closedSocket = threadSockets.get(closing.thread);
  assert.ok(sockets.has(closedSocket), "the closing project has a daemon connection");
  const terminalPrompt = page.getByRole("dialog").filter({ hasText: "terminate the active terminal session" });
  const neighbourPage = live.get(neighbour).page;
  const openPrompt = async (from) => {
    const projectTab = from.locator(".cedian-project-tab").filter({ hasText: closing.name });
    await projectTab.hover(wait);
    await projectTab.locator(".close").click(wait);
    await terminalPrompt.waitFor(wait);
    await activePage(closing, page);
    await assertSingleNativeWindow("terminal confirmation");
    assert.equal(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getOpacity()), 1,
      "terminal confirmation must be on the visible project");
    assert.equal(onScreenWindows(), 1, "terminal confirmation leaves one visible workbench");
  };
  await openPrompt(page);
  await terminalPrompt.getByRole("button", { name: "Cancel" }).click(wait);
  await terminalPrompt.waitFor({ state: "hidden", ...wait });
  await activePage(closing, page);
  await tab(neighbourPage, closing).waitFor(wait);
  await assertLiveProjectViews("cancel keeps the active project");
  assert.ok(desktop.projects.includes(closing.root), "cancel keeps the project tab in settings");
  assert.ok(sockets.has(closedSocket), "cancel keeps the terminal's workbench connected");
  await tab(page, neighbour).click(wait);
  await activePage(neighbour, neighbourPage);
  await openPrompt(neighbourPage);
  await terminalPrompt.getByRole("button", { name: "Cancel" }).click(wait);
  await activePage(neighbour, neighbourPage);
  await tab(neighbourPage, closing).waitFor(wait);
  await assertLiveProjectViews("cancel keeps a background project");
  assert.ok(sockets.has(closedSocket), "cancel on a background project keeps its workbench connected");
  await tab(neighbourPage, closing).click(wait);
  await activePage(closing, page);
  await openPrompt(page);
  await Promise.all([
    page.waitForEvent("close", wait),
    terminalPrompt.getByRole("button", { name: "Terminate" }).click(wait).catch((error) => { if (!page.isClosed()) throw error; }),
  ]);
  const shown = await activePage(neighbour, live.get(neighbour).page);
  await tab(shown, closing).waitFor({ state: "detached", timeout: wait.timeout });
  assert.ok(!desktop.projects.includes(closing.root), "the project was removed from daemon settings");
  assert.equal(live.get(closing).page.isClosed(), true, "the closed project's WebContentsView is released");
  live.delete(closing);
  await assertLiveProjectViews("after closing project");
  const closeDeadline = Date.now() + wait.timeout;
  while (sockets.has(closedSocket) && Date.now() < closeDeadline) await pause(25);
  assert.ok(!sockets.has(closedSocket), "the closed project's daemon connection is released");
  assert.equal(sockets.size, before - 1, "closing one project releases only its connection");
  assert.equal(onScreenWindows(), 1, "closing the active tab leaves one physical window");
  await assertProject(shown, neighbour);
}

function latency(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p) => sorted[Math.ceil(p * sorted.length) - 1];
  return { median: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1), samples };
}

function printResult(error) {
  const reportedReadyMs = { cold: [], warm: [] };
  const logs = join(user, "logs");
  for (const log of globSync("**/renderer.log", { cwd: logs })) {
    const contents = readFileSync(join(logs, log), "utf8");
    for (const [, kind, ms] of contents.matchAll(/project tab (cold|warm) click-to-ready (\d+) ms/g)) {
      reportedReadyMs[kind].push(Number(ms));
    }
  }
  const report = {
    app, baseline, projectCount: projects.length,
    firstVisitMs: latency(firstVisitMs), warmMs: latency(warmMs),
    framesOnSwitch, frameTrace, warmFrameTrace, memory, restoredFrames, nativeWindowCounts, reportedReadyMs, tabLayout, tabFocusRestored, narrowTabScroll, tabBadgeUpdates, restoredStartup,
    ...(error ? { error: error.message } : {}),
  };
  const result = JSON.stringify(report, null, 2) + "\n";
  if (output) writeFileSync(output, result);
  process.stdout.write(result);
}

try {
  execFileSync("swiftc", [probeSource, "-o", probe], { stdio: "inherit" });
  await new Promise((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(join(scratch, "daemon.sock"), resolve);
  });
  const launched = await launch(app, settings, startupPicker ? { user, restore: true } : { user, folder: projects[0].root });
  electronApp = launched.electronApp;
  processHandle = electronApp.process();
  windowWatch = watchFrames(processHandle.pid);
  await assertSingleNativeWindow("initial startup");
  if (startupPicker) {
    const windowId = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id);
    const first = launched.window;
    await tab(first, projects[0]).waitFor(wait);
    await first.keyboard.press("Control+Alt+j");
    const picker = first.locator(".quick-input-widget:visible");
    const search = picker.getByPlaceholder("Find a project by name or path");
    await search.waitFor(wait);
    await picker.getByText("Open Folder…", { exact: true }).waitFor(wait);
    await search.fill(projects[0].root);
    await picker.getByText(projects[0].name, { exact: true }).waitFor(wait);
    await search.press("Enter");
    await activePage(projects[0]);
    assert.equal(await assertSingleNativeWindow("first project from the startup picker"), 1);
    assert.equal(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id), windowId,
      "picking the first project keeps the original native window");
    if (!launched.window.isClosed()) await launched.window.waitForEvent("close", wait);
  }
  let active = await activePage(projects[0]);
  assert.equal(onScreenWindows(), 1, "projects must share one physical on-screen window");
  await seedProject(active, projects[0]);
  memory.push({ phase: "one-project", ...await sampleMemory() });
  for (const project of projects.slice(1)) {
    active = await switchProject(active, project);
    await seedProject(active, project);
  }
  if (!baseline) {
    tabLayout = await assertTabLayout(active);
    narrowTabScroll = await assertNarrowTabScroll(active, projects.at(-1), projects.at(-2));
    tabBadgeUpdates = await measureTabBadgeUpdates(active);
    assert.ok(tabBadgeUpdates.buttonsKept && tabBadgeUpdates.badgesKept && tabBadgeUpdates.buttonMutations === 0,
      "status changes update badge nodes in place without replacing tab buttons");
    assert.ok(tabBadgeUpdates.focusKept && tabBadgeUpdates.maxOffsetChange <= 0.5, "status updates preserve focus and strip position during a stream");
  }
  memory.push({ phase: "four-projects", ...await sampleMemory() });
  const warmTraceStart = frameTrace.length;
  for (let cycle = 0; cycle < 6; cycle++) {
    for (const project of projects) {
      active = await switchProject(active, project);
      await assertProject(active, project, cycle === 5);
    }
    memory.push({ phase: `cycle-${cycle + 1}`, ...await sampleMemory() });
  }
  warmFrameTrace = frameTrace.slice(warmTraceStart);
  if (!baseline) {
    assert.ok(warmFrameTrace.every(count => count === 1), "warm handoffs never lose or overlap the visible workbench frame");
  }
  if (!baseline) {
    await assertTabFocusOnReturn(active, projects.at(-1), projects.at(-2));
    tabFocusRestored = true;
    await closeCleanProject(active, projects.at(-1), projects.at(-2));
    await pause(1000); // Let the closed renderer and terminal host release their resident memory.
    memory.push({ phase: "after-close", ...await sampleMemory() });
  }
  // Reopen the same persisted profile. VS Code restores all open project views in one native
  // window, but only the restored active project should appear on screen.
  windowWatch.kill();
  const quitAttachments = join(scratch, "quit-attachments.txt");
  if (!baseline) {
    writeFileSync(quitAttachments, "");
    await electronApp.evaluate(({ BrowserWindow }, path) => {
      const host = BrowserWindow.getAllWindows().find(window => window.isVisible());
      const content = host.contentView;
      const addChild = content.addChildView.bind(content);
      content.addChildView = (child, index) => {
        if (child.children.some(view => view.webContents?.getURL().endsWith("/workbench.html"))) {
          process.getBuiltinModule("node:fs").appendFileSync(path, "attached\n");
        }
        return addChild(child, index);
      };
    }, quitAttachments);
  }
  await electronApp.close();
  if (!baseline) {
    assert.equal(readFileSync(quitAttachments, "utf8"), "", "quitting without a prompt never displays another project");
  }
  live.clear();
  const restored = await launch(app, settings, { user, restore: true });
  electronApp = restored.electronApp;
  processHandle = electronApp.process();
  windowWatch = watchFrames(processHandle.pid);
  await assertSingleNativeWindow("restored startup");
  const expected = baseline ? projects : projects.slice(0, -1);
  const activeProject = expected.at(-1);
  active = await activePage(activeProject, undefined);
  if (!baseline) {
    restoredStartup = await active.evaluate(() => {
      const at = name => performance.getEntriesByName(`cedian/${name}`, "mark")[0]?.startTime ?? null;
      const editors = globalThis.MonacoPerformanceMarks?.getMarks?.().find(m => m.name === "code/didRestoreEditors")?.startTime;
      return { editorsRestored: editors === undefined ? null : editors - performance.timeOrigin, layoutReady: at("curtain-layout-ready"),
        curtainUp: at("curtain-up"), fallback: at("curtain-fallback"), blockFrame: !!document.querySelector(".cedian-block-frame") };
    });
    const { editorsRestored, layoutReady, curtainUp, fallback, blockFrame } = restoredStartup;
    assert.ok(curtainUp !== null, "the restored workbench records its first reveal");
    if (fallback === null) {
      // The curtain lifts once the editors and the window's places are ready, not at the Restored phase
      // (vscode/contrib/cedian/browser/curtain.ts): the side views and the agent pane fill in after it.
      assert.ok(editorsRestored !== null && layoutReady !== null && editorsRestored <= layoutReady + 1 && layoutReady <= curtainUp && blockFrame,
        "the normal reveal waits for the restored editors and essential layout");
    } else {
      assert.ok(fallback <= curtainUp, "the timeout marks a fallback reveal");
    }
    await assertRestoredProject(active, activeProject);
  }
  live.set(activeProject, { page: active, epoch: await rendererEpoch(active) });
  restoredFrames.push(onScreenWindows());
  const restoredMemory = await sampleMemory();
  if (!baseline) assert.equal(restoredMemory.windows, 1, "the earlier profile restored all projects into one native BrowserWindow");
  if (!baseline) {
    const firstReveal = await active.evaluate(() => performance.timeOrigin + performance.getEntriesByName("cedian/curtain-up", "mark")[0].startTime);
    const earlyNavigations = await electronApp.evaluate(async ({ webContents }, cutoff) => {
      const workbenches = webContents.getAllWebContents().filter(contents => contents.getURL().endsWith("/workbench.html"));
      const epochs = await Promise.all(workbenches.map(contents => contents.executeJavaScript("performance.timeOrigin")));
      return epochs.filter(epoch => epoch < cutoff).length;
    }, firstReveal);
    assert.equal(earlyNavigations, 1, "only the selected workbench navigates before the first reveal");
  }
  if (!baseline) assert.equal(restoredFrames[0], 1, "startup with several restored projects must show one workbench");
  for (const project of expected.filter(project => project !== activeProject)) {
    await tab(active, project).click(wait);
    active = await activePage(project);
    if (!baseline) await assertRestoredProject(active, project);
    live.set(project, { page: active, epoch: await rendererEpoch(active) });
    restoredFrames.push(onScreenWindows());
    await assertLiveProjectViews(`restored ${project.name}`);
    if (!baseline) assert.equal(restoredFrames.at(-1), 1, "switching a restored project must show one workbench");
  }
  await assertLiveProjectViews("restored projects", expected);
  if (!baseline) assert.ok(frameTrace.length && frameTrace.every(count => count <= 1), "no two workbench frames are visible during handoff");
  printResult();
} catch (error) {
  printResult(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  windowWatch?.kill();
  if (electronApp) {
    await Promise.race([electronApp.close().catch(() => {}), pause(5000, undefined, { ref: false })]);
  }
  if (processHandle?.exitCode === null && processHandle.signalCode === null) {
    processHandle.kill("SIGTERM");
    await pause(300);
    if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill("SIGKILL");
  }
  // Leave the fixture reachable until the app exits so a reconnect cannot start a real daemon.
  for (const socket of sockets) socket.destroy();
  fixture.close();
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
