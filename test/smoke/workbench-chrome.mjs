#!/usr/bin/env node
// Compare the same offline thread and Terminal fixture in both themes.
// Usage: node test/smoke/workbench-chrome.mjs <Cedian.app> <screenshots> [--compact] [--before]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [app, output, ...modes] = process.argv.slice(2);
if (!app || !output) throw new Error("Pass the Cedian bundle and screenshot directory.");
const before = modes.includes("--before");
const compact = modes.includes("--compact");
const wait = { timeout: 15_000 };
mkdirSync(output, { recursive: true });
const daemon = realpathSync(join(app, "Contents/MacOS/cedian-daemon"));
const build = { exe: daemon, modified: Math.floor(statSync(daemon).mtimeMs / 1000) };
const threads = [
  ["permission", compact ? "Review permission before editing" : "Review a permission", "asking"],
  ["failure", "Check a failed build", "failed"],
  ["running", "Run the layout checks", "working"],
  ["queued", "Audit keyboard focus", "queued"],
  ["notes", "Review the design notes", "done"],
  ["docs", "Read the release notes", "done"],
].map(([id, title, status]) => ({
  id, title, task: title, status, state: status, updated_at: "2026-12-01T10:00:00Z",
  messages: [], pending: [], sessions: [], archived: false,
}));
const answer = [
  "The Agent pane uses one reading column for the transcript and composer.",
  "### Findings",
  "- Keep the **active state** visible in the Threads list.",
  "- Put run details behind a short summary after an informational answer.",
  "- Keep Terminal navigation and session commands easy to scan.",
].join("\n\n");

async function compactWorkbench(electron, window, theme) {
  const geometry = () => window.evaluate(() => {
    const agent = document.querySelector(".cedian-agent-pane.live");
    const status = agent.querySelector(".head .status .l");
    const view = agent.querySelector(".head .chip.view .l");
    const title = document.querySelector(".cedian-thread-list .st-asking .title");
    const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
    const right = document.querySelector(".integrated-terminal").closest(".part");
    const { left: divider, top, height, width } = right.getBoundingClientRect();
    const y = Math.round(top + height / 2);
    const sash = [...document.querySelectorAll(".monaco-sash.vertical:not(.disabled)")]
      .map(el => el.getBoundingClientRect())
      .find(bounds => Math.abs(bounds.left + bounds.width / 2 - divider) <= 8
        && bounds.top <= y && bounds.bottom > y);
    return {
      agent: agent.offsetWidth, terminal: Math.round(width),
      status: status.getClientRects().length ? status.textContent : "",
      view: view.getClientRects().length ? view.textContent : "",
      titleLines: Math.round(title.offsetHeight / lineHeight),
      handle: sash ? { x: sash.left + sash.width / 2, y } : undefined,
    };
  });

  // The display can be shorter than the height asked for (the macOS CI runner's is), and the
  // system then clamps it. The width is what these checks depend on, so it must be exact; the
  // page is waited on at the size the window actually got.
  async function resize(width, height) {
    const [actualWidth, actualHeight] = await electron.evaluate(({ BrowserWindow }, size) => {
      const nativeWindow = BrowserWindow.getAllWindows()[0];
      nativeWindow.setSize(...size);
      return nativeWindow.getContentSize();
    }, [width, height]);
    assert.equal(actualWidth, width, "the native window reached the test width");
    await window.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [actualWidth, actualHeight], wait);
  }

  async function dragTerminal(handle, delta) {
    assert(handle, "the right-hand pane has a draggable divider");
    const { x, y } = handle;
    await window.mouse.move(x, y);
    await window.mouse.down();
    await window.mouse.move(x - delta, y, { steps: 12 });
    await window.mouse.up();
  }

  await resize(1440, 900);
  const wideTerminal = (await geometry()).terminal;
  if (!before) {
    // Narrow, then wide again with no drag between: the compact layout narrowed the right-hand
    // pane for the chat, and widening gives it its wide width back (it used to stay narrow).
    await resize(800, 720);
    await window.waitForFunction(() => document.querySelector(".cedian-agent-pane.live")?.offsetWidth >= 415, null, wait);
    const narrowed = (await geometry()).terminal;
    await resize(1440, 900);
    await window.waitForFunction(w => {
      const pane = document.querySelector(".integrated-terminal")?.closest(".part");
      return pane && Math.abs(pane.getBoundingClientRect().width - w) <= 2;
    }, wideTerminal, wait).catch(() => {});
    const regrown = (await geometry()).terminal;
    console.log(`${theme} 1440→800→1440px: Terminal ${wideTerminal}px → ${narrowed}px → ${regrown}px`);
    assert(narrowed < wideTerminal, "the compact layout narrows Terminal's pane for the chat");
    assert(Math.abs(regrown - wideTerminal) <= 2, `widening the window gives Terminal its wide width back (${wideTerminal} → ${regrown})`);
  }
  for (const width of [980, 800]) {
    // Remove the effects of the previous manual drag before capturing the next size.
    await resize(1440, 900);
    const wide = await geometry();
    if (wide.terminal !== wideTerminal) {
      await dragTerminal(wide.handle, wideTerminal - wide.terminal);
    }
    await resize(width, 720);
    // Keep the pointer away from the divider and toolbar in the paired screenshots.
    await window.mouse.move(4, 710);
    if (!before) {
      // The compact contribution adjusts the editor after the native resize event.
      await window.waitForFunction(() => document.querySelector(".cedian-agent-pane.live")?.offsetWidth >= 415, null, wait);
    }
    await window.waitForFunction(() => document.getAnimations().every(animation =>
      animation.playState !== "running" || animation.effect?.getTiming().iterations === Infinity), null, wait);
    const initial = await geometry();
    await window.screenshot({ path: join(output, `${theme}-${width}.png`), scale: "css", animations: "disabled" });
    await dragTerminal(initial.handle, 66);
    await window.mouse.move(4, 710);
    const expanded = await geometry();
    console.log(`${theme} ${width}px: agent ${initial.agent}px, Terminal ${initial.terminal}px; after drag: agent ${expanded.agent}px, Terminal ${expanded.terminal}px, status ${expanded.status || "(hidden)"}`);
    if (!before) {
      assert(initial.agent >= 415, "the initial compact layout gives the chat a readable width");
      assert(expanded.terminal >= initial.terminal + 35, "a manual drag can expand Terminal");
      assert(expanded.agent < initial.agent, "the manual drag moves the chat divider");
      assert.equal(expanded.status, "Done", "the header keeps the completion label in a tight column");
      assert.equal(expanded.view, "Answers", "the view mode remains a named control at a narrow width");
      if (width === 800) assert.equal(initial.titleLines, 2, "a long thread title gets two readable lines");
      await resize(width, 730);
      assert.equal(expanded.terminal, (await geometry()).terminal, "a height-only resize keeps the manual Terminal width");
      // A small width change inside the compact range is not a new compact layout: the divider
      // the person dragged stays where they left it (audit 2026-12-09).
      for (const nudge of [4, -4]) {
        await resize(width + nudge, 730);
        await pause(300);
        const nudged = await geometry();
        assert(Math.abs(nudged.terminal - expanded.terminal) <= 6,
          `a ${nudge > 0 ? "wider" : "narrower"} window by 4px keeps the manual Terminal width (${expanded.terminal} → ${nudged.terminal})`);
        assert(nudged.agent < initial.agent - 30, `a 4px width change keeps the dragged chat width (${expanded.agent} → ${nudged.agent})`);
      }
    }
  }
}

for (const theme of ["dark", "light"]) {
  const scratch = realpathSync(mkdtempSync("/tmp/cedian-chrome-"));
  const folder = join(scratch, "design-demo");
  const user = join(scratch, "user");
  const home = join(scratch, "home");
  mkdirSync(folder);
  mkdirSync(home);
  mkdirSync(join(user, "User"), { recursive: true });
  writeFileSync(join(user, "User/keybindings.json"), JSON.stringify([
    { key: "ctrl+alt+t", command: "workbench.action.terminal.new" },
    { key: "ctrl+alt+i", command: "workbench.action.increaseViewSize" },
  ]));
  const sockets = new Set();
  const desktop = { theme, projects: [folder], prWatch: false };
  let listedThreads = threads;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    const send = message => socket.write(JSON.stringify(message) + "\n");
    send({ kind: "welcome", daemon: "workbench-chrome-fixture", build, protocol: "fixture",
      cedia: { Ok: { name: "cedia", version: "fixture", protocol: "fixture", capabilities: ["threads"] } } });
    let rest = "";
    socket.on("data", data => {
      rest += data;
      let eol;
      while ((eol = rest.indexOf("\n")) !== -1) {
        const { op, cwd, thread, slot } = JSON.parse(rest.slice(0, eol));
        rest = rest.slice(eol + 1);
        if (op === "settings") send({ kind: "settings", desktop, path: join(home, "settings.json") });
        if (op === "threads") send({ kind: "threads", cwd, threads: cwd === folder ? listedThreads : [] });
        if (op === "commands") send({ kind: "commands", cwd, commands: [] });
        if (op === "load_draft") send({ kind: "composer_draft", cwd, slot, draft: null });
        if (op === "open") {
          send({ kind: "blocks", thread, from: 0, run_cost: 0, blocks: [
            { kind: "text", text: answer, streaming: false },
            { kind: "result", subtype: "success", text: answer, cost_usd: 0, turns: 3, wall_ms: 6000, evidence: null },
          ] });
          send({ kind: "caught", thread });
          send({ kind: "status", thread, status: "done" });
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(join(scratch, "daemon.sock"), resolve);
  });
  Object.assign(process.env, { CEDIA_HOME: home, CEDIAN_STATE_DIR: scratch, CEDIAN_DAEMON: daemon });
  const { launch } = await import("./app.mjs");
  let electron;
  try {
    const launched = await launch(app, {
      "terminal.integrated.profiles.osx": { "Audit shell": { path: "/bin/sh", args: ["-i"] } },
      "terminal.integrated.defaultProfile.osx": "Audit shell",
      "terminal.integrated.shellIntegration.enabled": false,
      "terminal.integrated.gpuAcceleration": "off",
      "terminal.integrated.enablePersistentSessions": false,
      "terminal.integrated.tabs.showActiveTerminal": "always",
    }, { user, folder });
    electron = launched.electronApp;
    const { window } = launched;
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    const pane = window.locator(".cedian-agent-pane.live:visible").first();
    const sidebar = window.locator(".cedian-thread-list:visible");
    await window.locator(`.monaco-workbench.${theme === "dark" ? "vs-dark" : "vs"}`).waitFor(wait);
    await sidebar.getByText("Review the design notes", { exact: true }).click(wait);
    await pane.getByText("Findings", { exact: true }).waitFor(wait);
    await window.keyboard.press("Control+Alt+t");
    await window.locator(".terminal-wrapper .xterm:visible").first().waitFor(wait);
    await window.locator(".terminal-wrapper .xterm:visible").first().click(wait);
    if (compact) {
      await compactWorkbench(electron, window, theme);
      continue;
    }
    for (let i = 0; i < 4; i++) await window.keyboard.press("Control+Alt+i");
    await window.waitForFunction(() => document.querySelector(".integrated-terminal")?.closest(".part")?.clientWidth >= 410, null, wait);
    const actions = window.locator(".part:has(.terminal-wrapper .xterm:visible) > .title .title-actions:visible").first();
    await actions.waitFor(wait);
    await actions.locator(".codicon-split-horizontal:visible").first().waitFor(wait);
    await window.screenshot({ path: join(output, `${theme}.png`), scale: "css" });
    if (!before) {
      assert.equal(await sidebar.locator(".st-asking .note").textContent(), "Waiting");
      assert.equal(await sidebar.locator(".st-failed .note").textContent(), "Failed");
      assert.equal(await sidebar.locator(".st-queued .note").textContent(), "Queued");
      const colors = await sidebar.evaluate(node => ["done", "asking", "failed", "working"].map(state => {
        const dot = node.querySelector(`.dot.st-${state}`);
        const style = getComputedStyle(dot);
        return [style.backgroundColor, style.boxShadow];
      }));
      assert.equal(new Set(colors.map(color => JSON.stringify(color))).size, 4, "the four statuses have distinct indicators");
      const threadRow = sidebar.locator(".thread-row.on");
      const projectTab = window.locator(".cedian-project-tab.on");
      for (const item of [threadRow, projectTab]) {
        await window.keyboard.press("Tab");
        await item.focus();
        const chrome = await item.evaluate(node => {
          const style = getComputedStyle(node);
          return [style.minHeight, style.borderRadius, style.outlineWidth, style.outlineStyle];
        });
        assert.deepEqual(chrome.slice(1), ["8px", "2px", "solid"], "thread and project controls share the visible keyboard focus ring");
      }
      assert.equal(await threadRow.locator(".open-thread").count(), 1);
      const queued = sidebar.getByRole("button", { name: /Audit keyboard focus/ });
      await queued.focus();
      const previous = await queued.elementHandle();
      listedThreads = threads.map(thread => thread.id === "queued" ? { ...thread, status: "done" } : thread);
      for (const socket of sockets) socket.write(JSON.stringify({ kind: "threads", cwd: folder, threads: listedThreads }) + "\n");
      await sidebar.locator(".st-done").getByText("Audit keyboard focus", { exact: true }).waitFor(wait);
      assert.ok(await previous.evaluate(node => node === document.activeElement), "a status update keeps focus on the same thread button");
      await previous.dispose();
      const receipt = pane.locator("details.receipt");
      await receipt.locator("summary").waitFor(wait);
      assert.equal(await receipt.evaluate(node => node.open), false);
      await receipt.locator("summary").focus();
      await window.keyboard.press("Enter");
      await receipt.getByText("3 turns · 6s · $0.00", { exact: true }).waitFor(wait);
      await window.keyboard.press("Enter");
      assert.equal(await receipt.evaluate(node => node.open), false);
      const split = actions.locator(".codicon-split-horizontal:visible").first();
      const kill = actions.locator(".codicon-trash:visible").first();
      await window.keyboard.press("Tab");
      // The terminal's action bar can redraw between focus and the read, leaving the handle on a
      // detached node whose style is empty (CI, 2026-12-09): read the focused, connected button.
      let focusRing;
      for (let tries = 0; tries < 20 && !focusRing; tries++) {
        if (tries) await window.waitForTimeout(100);
        await split.focus();
        focusRing = await split.evaluate(node => {
          if (!node.isConnected || node !== document.activeElement) return undefined;
          const style = getComputedStyle(node);
          return [style.outlineWidth, style.outlineStyle];
        });
      }
      assert.deepEqual(focusRing, ["2px", "solid"], "Terminal session commands use the shared focus ring");
      const groupSurface = await actions.locator(".action-item:has(> .codicon-split-horizontal)").evaluate(node => getComputedStyle(node).backgroundColor);
      assert.notEqual(groupSurface, "rgba(0, 0, 0, 0)", "the session commands form a visible group");
      await split.click(wait);
      await window.waitForFunction(() => document.querySelectorAll(".terminal-wrapper .xterm").length === 2, null, wait);
      await kill.click(wait);
      await window.waitForFunction(() => document.querySelectorAll(".terminal-wrapper .xterm").length === 1, null, wait);
      await actions.locator(".codicon-plus:visible").first().click(wait);
      await window.waitForFunction(() => document.querySelectorAll(".terminal-wrapper .xterm").length === 2, null, wait);
    }
    console.log(`${theme}: screenshot and ${before ? "baseline" : "workbench interactions"} passed`);
  } finally {
    await electron?.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    rmSync(scratch, { recursive: true, force: true });
  }
}
