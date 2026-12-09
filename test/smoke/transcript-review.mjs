#!/usr/bin/env node
// Offline native smoke for the path from a completed answer to its file diffs.
// Usage: node test/smoke/transcript-review.mjs <Cedian.app> [screenshots] [--tabs] [--before]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { repo } from "./gate-c-faux.mjs";

const [app, ...args] = process.argv.slice(2);
const screenshots = args.find(arg => !arg.startsWith("--"));
const tabs = args.includes("--tabs");
const before = args.includes("--before");
const failureScreenshot = process.env.CEDIAN_SMOKE_FAILURE_SCREENSHOT;
assert(app, "pass the path to Cedian.app");
if (screenshots) mkdirSync(screenshots, { recursive: true });
const scratch = realpathSync(mkdtempSync("/tmp/cdr-"));
const folder = repo(scratch, "fixture");
const home = join(scratch, "home");
mkdirSync(home);
const daemon = realpathSync(join(app, "Contents/MacOS/cedian-daemon"));
const build = { exe: daemon, modified: Math.floor(statSync(daemon).mtimeMs / 1000) };
const thread = {
  id: "review-fixture", title: "Review fixture", task: "Review the updated files", status: "done",
  state: "done", updated_at: "2026-12-01T10:00:00Z", archived: false, messages: [], pending: [], sessions: [],
};
const testNavigation = tabs && !before;
const firstChange = testNavigation ? "TOP+" : "new note";
const secondChange = "END+";
const changed = [
  ["README.md", "# before", "# after"],
  ["notes.txt", "old note", firstChange],
].map(([path, oldLine, newLine], index) => {
  const fileLines = [newLine];
  const hunks = [{ id: String(index), header: "@@ -1 +1 @@", lines: ["-" + oldLine, "+" + newLine], new_start: 1, state: "pending" }];
  if (testNavigation && path === "notes.txt") {
    const lastLine = 121;
    for (let line = 2; line < lastLine; line++) fileLines.push(`line ${line}`);
    fileLines.push(secondChange);
    hunks.push({
      id: "notes-tail", header: `@@ -${lastLine} +${lastLine} @@`,
      lines: ["-old tail", "+" + secondChange], new_start: lastLine, state: "pending",
    });
  }
  writeFileSync(join(folder, path), fileLines.join("\n") + "\n");
  return {
    path, added: hunks.length, removed: hunks.length, binary: false,
    hunks: hunks.map(hunk => ({ ...hunk, path })),
  };
});
const finalParagraph = "Both files are ready to review.";
const answer = [
  ...Array.from({ length: 18 }, (_, index) =>
    `Paragraph ${index + 1}. The update keeps each source readable and puts the two edits in context for review.`),
  finalParagraph,
].join("\n\n");
const sockets = new Set();
const server = createServer(socket => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => {});
  socket.setEncoding("utf8");
  const send = notice => socket.write(JSON.stringify(notice) + "\n");
  send({
    kind: "welcome", daemon: "transcript-review-fixture", build, protocol: "fixture",
    cedia: { Ok: { name: "cedia", version: "fixture", protocol: "fixture", capabilities: ["threads"] } },
  });
  let buffered = "";
  socket.on("data", data => {
    buffered += data;
    let end;
    while ((end = buffered.indexOf("\n")) !== -1) {
      const request = JSON.parse(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      switch (request.op) {
        case "settings":
          send({ kind: "settings", desktop: { projects: [folder], theme: "dark", prWatch: false }, path: join(home, "settings.json") });
          break;
        case "threads":
          send({ kind: "threads", cwd: request.cwd, threads: [thread] });
          break;
        case "commands":
          send({ kind: "commands", cwd: request.cwd, commands: [] });
          break;
        case "open":
          if (request.thread !== thread.id) break;
          send({ kind: "blocks", thread: thread.id, from: 0, run_cost: 0, blocks: [
            { kind: "text", text: answer, streaming: false },
            { kind: "result", subtype: "success", text: answer, cost_usd: 0, turns: 1, wall_ms: 1400,
              evidence: { changed: changed.map(file => file.path), checks: [], unverified: [] } },
          ] });
          send({ kind: "caught", thread: thread.id });
          send({ kind: "status", thread: thread.id, status: "done" });
          break;
        case "review":
          send({ kind: "review", thread: thread.id, review: { files: changed } });
          break;
        case "turn":
          send({ kind: "turn", thread: thread.id, files: changed.map(({ path, added, removed }) => ({ path, added, removed })) });
          break;
        case "load_draft":
          send({ kind: "composer_draft", cwd: request.cwd, slot: request.slot, draft: null });
          break;
      }
    }
  });
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(join(scratch, "daemon.sock"), resolve);
});
Object.assign(process.env, { CEDIA_HOME: home, CEDIAN_STATE_DIR: scratch, CEDIAN_DAEMON: daemon, TMPDIR: scratch });
const { launch } = await import("./app.mjs");

let electron;
let window;
try {
  const launched = await launch(app, {
    "workbench.editor.openSideBySideDirection": "right",
    "diffEditor.hideUnchangedRegions.enabled": false,
  }, { user: join(scratch, "user"), folder });
  const { electronApp } = launched;
  electron = electronApp;
  window = launched.window;
  const wait = { timeout: 15_000 };
  const agent = window.locator(".cedian-agent-pane.live:visible");
  const card = agent.locator(".card.review");
  const entry = card.getByRole("button", { name: "Review changes", exact: true });
  const multi = window.locator(".multiDiffEditor:visible");
  const single = window.locator(".monaco-diff-editor:visible");
  const readingParagraph = "Paragraph 10. The update keeps each source readable and puts the two edits in context for review.";
  const paragraph = agent.getByText(readingParagraph, { exact: true });
  const transcript = agent.locator(":scope > .log");
  const tab = label => window.locator(".tabs-container .tab.active").filter({ hasText: label });
  const resize = async (width, allowClamped = false) => {
    const actualWidth = await electronApp.evaluate(({ BrowserWindow }, width) => {
      const nativeWindow = BrowserWindow.getAllWindows()[0];
      nativeWindow.setSize(width, 720);
      return nativeWindow.getContentSize()[0];
    }, width);
    if (!allowClamped) assert.equal(actualWidth, width, "the native window reached the test width");
    await window.waitForFunction(width => innerWidth === width, actualWidth, wait);
    return actualWidth;
  };
  const activate = async (control, keyboard) => {
    if (keyboard) {
      await control.focus(wait);
      await window.keyboard.press("Enter");
    } else {
      await control.click(wait);
    }
  };
  const settleLayout = () => window.waitForFunction(() => document.getAnimations().every(animation =>
    animation.playState !== "running" || animation.effect?.getTiming().iterations === Infinity), null, wait);
  const receivesClick = el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  };
  // What is drawn at an element's center instead of it, for a failure to name.
  const coveredBy = el => {
    const rect = el.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const name = node => node ? `${node.tagName.toLowerCase()}.${[...node.classList].join(".")}` : "nothing";
    return `${name(top)} in ${name(top?.parentElement)} (target ${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}, window ${innerWidth}x${innerHeight})`;
  };
  const explorerFile = window.locator(".part.auxiliarybar:visible").getByText("notes.txt", { exact: true }).first();
  const notes = window.getByRole("tab", { name: /notes.txt \(review\)/ });
  const group = window.locator(".editor-group-container").filter({ has: notes });
  const primaryNextChange = group.locator(".editor-actions .codicon-diff-editor-next-change");
  const primaryPreviousChange = group.locator(".editor-actions .codicon-diff-editor-previous-change");
  const waitForDiffLocation = (visibleText, hiddenText) => window.waitForFunction(({ visibleText, hiddenText }) => {
    const editor = document.querySelector(".editor-group-container.active .monaco-diff-editor .editor.modified");
    const viewport = editor?.querySelector(".monaco-scrollable-element.editor-scrollable")?.getBoundingClientRect();
    if (!viewport || viewport.height === 0) return false;
    const visible = [...editor.querySelectorAll(".view-line")].filter(el => {
      const line = el.getBoundingClientRect();
      return line.top >= viewport.top && line.bottom <= viewport.bottom;
    }).map(el => el.textContent.replaceAll("\u00a0", " ").trim());
    return visible.includes(visibleText) && !visible.includes(hiddenText);
  }, { visibleText, hiddenText }, wait);

  await window.locator(".cedian-thread-list").getByRole("button", { name: /Review fixture/ }).click(wait);
  if (tabs) {
    for (const width of [980, 800]) {
      await resize(width);
      await explorerFile.waitFor(wait);
      const readme = window.getByRole("tab", { name: /README.md \(review\)/ });
      for (const path of ["README.md", "notes.txt"]) {
        await card.getByRole("button", { name: path, exact: true }).click(wait);
        await tab(`${path} (review)`).waitFor(wait);
        await settleLayout();
      }
      if (screenshots) await window.screenshot({ path: join(screenshots, `tabs-${width}.png`), animations: "disabled" });

      // The diff takes Explorer's width once it opens beside the chat. The compact layout sizes
      // the parts on its next tick (compactWorkbench.ts schedules adjust()), not as an animation
      // settleLayout sees, so wait for it before judging what receives a click: judged before,
      // the toolbar can be mid-move (3 of the last 6 macos-smoke runs).
      if (!before) {
        await window.waitForFunction(() => (document.querySelector(".part.auxiliarybar")?.getBoundingClientRect().width ?? 0) <= 172, null, wait)
          .catch(() => assert.fail(`at ${width}px the diff beside the chat did not take Explorer's width`));
      }
      await settleLayout();
      if (!before) {
        assert(await notes.evaluate(receivesClick), `at ${width}px the active tab receives its center click`);
        assert(await readme.evaluate(receivesClick), `at ${width}px the inactive tab is also clickable in place`);
        const overflow = group.locator(".editor-actions .codicon-toolbar-more");
        const notesClose = notes.locator(".tab-actions .codicon-close-small");
        const readmeClose = readme.locator(".tab-actions .codicon-close-small");
        assert(await overflow.evaluate(receivesClick), `at ${width}px the diff overflow receives clicks in place; covered by ${await overflow.evaluate(coveredBy)}`);
        assert(await notesClose.evaluate(receivesClick), `at ${width}px the active tab's close button receives clicks in place`);
        assert(await notesClose.evaluate(close => {
          const label = close.closest(".tab").querySelector(".tab-label");
          return label.getBoundingClientRect().right <= close.getBoundingClientRect().left;
        }), `at ${width}px the tab label ends before its close button`);
        // Previous/Next Change stay on a compact toolbar with room for them beside the tabs
        // (980 px); in a narrower group (800 px) they join the other actions in the overflow.
        await waitForDiffLocation(firstChange, secondChange);
        const diffGroupWidth = await group.evaluate(el => el.getBoundingClientRect().width);
        const arrows = await primaryNextChange.isVisible();
        assert.equal(arrows, diffGroupWidth >= 220, `at ${width}px (diff group ${Math.round(diffGroupWidth)}px) Previous/Next Change are on the toolbar only when the group has room`);
        if (arrows) {
          assert(await primaryNextChange.evaluate(receivesClick), `at ${width}px Next Change receives clicks`);
          await primaryNextChange.click(wait);
          await waitForDiffLocation(secondChange, firstChange);
          await primaryPreviousChange.click(wait);
          await waitForDiffLocation(firstChange, secondChange);
        }
        await overflow.click(wait);
        const menuNext = window.getByRole("menu").getByText("Next Change", { exact: true });
        assert.equal(await menuNext.count(), arrows ? 0 : 1, "Next Change is either on the toolbar or in the overflow, once");
        if (arrows) await window.keyboard.press("Escape");
        else await menuNext.click(wait);
        if (!arrows) await waitForDiffLocation(secondChange, firstChange);
        const widths = await window.evaluate(() => {
          const width = el => Math.round(el?.getBoundingClientRect().width ?? 0);
          const diff = [...document.querySelectorAll(".editor-group-container")].find(el => el.querySelector(".monaco-diff-editor"));
          return { threads: width(document.querySelector(".part.sidebar")), chat: width(document.querySelector(".cedian-agent-pane.live")),
            diff: width(diff), explorer: width(document.querySelector(".part.auxiliarybar")) };
        });
        console.log(`${width}px diff beside chat: ${JSON.stringify(widths)}`);
        if (!before) {
          assert(widths.explorer <= 172, `at ${width}px the diff takes Explorer's width first (Explorer ${widths.explorer}px)`);
          assert(widths.chat >= 280, `at ${width}px the chat stays readable beside the diff (${widths.chat}px)`);
        }
        if (arrows) {
          await primaryNextChange.click(wait);
          await waitForDiffLocation(secondChange, firstChange);
        }

        await readme.click(wait);
        await tab("README.md (review)").waitFor(wait);
        assert(await readmeClose.evaluate(receivesClick), `at ${width}px the other tab's close button receives clicks after switching`);
        await notes.click(wait);
        await tab("notes.txt (review)").waitFor(wait);
        await notesClose.click(wait);
        await notes.waitFor({ ...wait, state: "hidden" });
        await tab("README.md (review)").waitFor(wait);
        await readmeClose.click(wait);
        await readme.waitFor({ ...wait, state: "hidden" });
        console.log(`${width}px with Explorer: Next Change revealed the second hunk and both tabs could switch and close`);
      } else {
        for (const fileTab of [notes, readme]) {
          if (!await fileTab.count()) continue;
          await fileTab.press("Enter", wait);
          await window.keyboard.press("Meta+w");
          await fileTab.waitFor({ ...wait, state: "hidden" });
        }
      }
    }
    if (testNavigation) {
      await card.getByRole("button", { name: "notes.txt", exact: true }).click(wait);
      const selected = tab("notes.txt (review)");
      await selected.waitFor(wait);
      const expandedWidth = await resize(1440, true);
      assert(expandedWidth > 800, "the native window expanded beyond the compact test width");
      await settleLayout();
      if (expandedWidth < 1440 && !await primaryNextChange.isVisible()) {
        // On a small display, give the diff group more of the width while leaving Explorer open.
        await window.keyboard.press("Meta+B");
        await window.locator(".part.sidebar:visible").waitFor({ ...wait, state: "hidden" });
        await settleLayout();
        if (!await primaryNextChange.isVisible()) {
          const divider = await group.evaluate(el => {
            const group = el.getBoundingClientRect();
            const y = Math.round((group.top + group.bottom) / 2);
            const dividers = [...document.querySelectorAll(".monaco-sash.vertical")].map(el => el.getBoundingClientRect());
            const sash = dividers.find(rect => rect.top <= y && rect.bottom > y && Math.abs(rect.left + rect.width / 2 - group.left) <= 8);
            return sash ? { x: sash.left + sash.width / 2, y } : null;
          });
          assert(divider, "the diff has a divider for widening it alongside the chat");
          await window.mouse.move(divider.x, divider.y);
          await window.mouse.down();
          await window.mouse.move(divider.x - 140, divider.y, { steps: 10 });
          await window.mouse.up();
        }
      }
      await selected.waitFor(wait);
      await explorerFile.waitFor(wait);
      await waitForDiffLocation(firstChange, secondChange);
      // The toolbar can become visible before the resize settles. A real click waits for
      // the action to be stable, enabled, and receiving pointer events.
      await primaryNextChange.click(wait);
      await waitForDiffLocation(secondChange, firstChange);
      await selected.waitFor(wait);
      console.log(`800→${expandedWidth}px with Explorer: clicked Next Change in the restored toolbar, revealed the second hunk, and kept the same tab selected`);
    }
  } else {
    await entry.waitFor(wait);
    assert.match(await card.locator(".edited").textContent(), /2 files changed/);

    for (const [width, keyboard] of [[980, false], [980, true], [800, false], [800, true]]) {
      await resize(width);
      await transcript.evaluate(log => { log.scrollTop = log.scrollHeight; });
      await entry.scrollIntoViewIfNeeded(wait);
      await activate(entry, keyboard);
      await multi.waitFor(wait);
      await tab("Review: 2 files").waitFor(wait);
      await window.waitForFunction(() => {
        const chat = document.querySelector(".cedian-agent-pane.live").getBoundingClientRect();
        const diff = document.querySelector(".multiDiffEditor").getBoundingClientRect();
        return chat.width > 0 && diff.width > 0 && diff.left >= chat.right - 2;
      }, null, wait);
      if (screenshots && !keyboard) await window.screenshot({ path: join(screenshots, `diff-${width}.png`), animations: "disabled" });
      assert(await transcript.evaluate(log => log.scrollHeight - log.scrollTop - log.clientHeight < 40), "review keeps a chat that was following the end at the end");
      // The reader can also scroll the conversation while the diff is open. Keep that
      // paragraph when the diff closes and the chat column reflows.
      await paragraph.evaluate(el => {
        const log = el.closest(".log");
        log.scrollTop += el.getBoundingClientRect().top - log.getBoundingClientRect().top + 4;
      });
      const before = await paragraph.evaluate(el => el.getBoundingClientRect().top - el.closest(".log").getBoundingClientRect().top);
      assert(Math.abs(before + 4) <= 2, "positioned the reading paragraph just above the top edge");
      await window.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (keyboard) {
        await window.keyboard.press("Meta+w");
      } else {
        // The leading edge of a tab stays reachable when actions cover the rest of its title.
        await tab("Review: 2 files").click({ ...wait, button: "right", position: { x: 10, y: 12 } });
        await window.getByRole("menu").getByText("Close", { exact: true }).click(wait);
      }
      await multi.waitFor({ ...wait, state: "hidden" });
      await window.waitForFunction(({ paragraph, before }) => {
        const log = document.querySelector(".cedian-agent-pane.live > .log");
        const target = [...log.querySelectorAll(".ans p")].find(el => el.textContent === paragraph);
        return target && Math.abs(target.getBoundingClientRect().top - log.getBoundingClientRect().top - before) <= 3;
      }, { paragraph: readingParagraph, before }, wait);

      for (const path of ["README.md", "notes.txt"]) {
        await settleLayout();
        // The reading-position check above starts partway through the transcript.
        // Return to the review card before opening file diffs in the resized group.
        await transcript.evaluate(log => { log.scrollTop = log.scrollHeight; });
        await activate(card.getByRole("button", { name: path, exact: true }), keyboard);
        await tab(`${path} (review)`).waitFor(wait);
        assert(await agent.isVisible(), "switching files keeps the conversation beside the diff");
      }
      for (const path of ["notes.txt", "README.md"]) {
        const fileTab = window.locator(".tabs-container .tab").filter({ hasText: `${path} (review)` });
        if (!await fileTab.count()) continue;
        await fileTab.press("Enter", wait);
        await window.keyboard.press("Meta+w");
        await fileTab.waitFor({ ...wait, state: "hidden" });
      }
      await single.waitFor({ ...wait, state: "hidden" });
      console.log(`${width}px: ${keyboard ? "keyboard" : "mouse"} opened the diffs for both files and returned to the same paragraph`);
    }
  }
} catch (error) {
  if (window && failureScreenshot) {
    try {
      mkdirSync(dirname(failureScreenshot), { recursive: true });
      await window.screenshot({ path: failureScreenshot, timeout: 5_000 });
      console.error(`Saved failure screenshot to ${failureScreenshot}`);
    } catch (captureError) {
      console.error("Could not capture the failure screenshot:", captureError);
    }
  }
  throw error;
} finally {
  try {
    await electron?.close();
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    rmSync(scratch, { recursive: true, force: true });
  }
}
