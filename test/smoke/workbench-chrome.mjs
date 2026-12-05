#!/usr/bin/env node
// Compare the same offline thread and Terminal fixture in both themes.
// Usage: node test/smoke/workbench-chrome.mjs <Cedian.app> <screenshots> [--before]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const [app, output, mode] = process.argv.slice(2);
if (!app || !output) throw new Error("Pass the Cedian bundle and screenshot directory.");
const before = mode === "--before";
const wait = { timeout: 15_000 };
mkdirSync(output, { recursive: true });
const daemon = realpathSync(join(app, "Contents/MacOS/cedian-daemon"));
const build = { exe: daemon, modified: Math.floor(statSync(daemon).mtimeMs / 1000) };
const threads = [
  ["permission", "Review a permission", "asking"],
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
      await split.focus();
      const focusRing = await split.evaluate(node => {
        const style = getComputedStyle(node);
        return [style.outlineWidth, style.outlineStyle];
      });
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
