#!/usr/bin/env node
// The block layer in the built app, offline on cedia's faux model (gate-c-faux.mjs's `offline`):
// side chat (⌘;), a floating thread and Browser, the fan (⌃⌥↑), tear-off (↗) and named layouts
// (⌘⌥0, ⌘⌥1–9), each through the keys and buttons a person uses. Prints one JSON report and
// takes a picture at each step. It also checks the workbench's parts never move while blocks
// float, dock and switch (a scrolled grid left them 4 px up, 2026-12-04); BLOCKS_TRACE_SCROLL=1
// records what had focus when the grid scrolled.
// Usage: node test/smoke/blocks-app.mjs <Cedian.app> --shots <dir> [--theme dark|light]
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { offline, repo as makeRepo, FAUX_MODEL } from "./gate-c-faux.mjs";

const args = process.argv.slice(2);
const app = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const shots = opt("--shots");
if (!app || !shots) {
  console.error("usage: node test/smoke/blocks-app.mjs <Cedian.app> --shots <dir> [--theme dark|light]");
  process.exit(2);
}
mkdirSync(shots, { recursive: true });
const theme = opt("--theme") ?? "dark";

const MAIN = "BLOCKS-MAIN";
const SIDE = "BLOCKS-SIDE";
// cedia's faux model keys a run by its thread's first message, and a side chat is a copy of the
// main thread: its runs take MAIN steps too. Every answer after the first says SIDE-DONE.
const steps = [
  { when: MAIN, blocks: [{ type: "text", text: "The main thread's answer. MAIN-DONE" }] },
  ...Array(6).fill({ when: MAIN, blocks: [{ type: "text", text: "A later answer. SIDE-DONE" }] }),
];
// cedia's side calls (a title) take a step each too: give each ask a few spares.
const script = steps;

const base = realpathSync(mkdtempSync(join("/tmp", "cedian-blocks-")));
const repoDir = makeRepo(base, "app");
const env = offline(base, { app: repoDir });
writeFileSync(join(env.CEDIA_HOME, "settings.json"), JSON.stringify({ permissions: { allow: ["bash"] }, desktop: { theme } }));
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(script));
Object.assign(process.env, env);
const { launch } = await import("./app.mjs");

const report = { app, theme, at: new Date().toISOString(), checks: [], errors: [] };
const check = (name, ok, detail) => {
  report.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
};
const desktopLayout = () => {
  try {
    return JSON.parse(readFileSync(join(env.CEDIA_HOME, "settings.json"), "utf8")).desktop?.layout;
  } catch (e) {
    return String(e);
  }
};
const threadFiles = () => {
  const dir = join(env.CEDIA_HOME, "sessions");
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else out.push(join(d, e.name));
    }
  };
  walk(dir);
  return out;
};

const { electronApp, window } = await launch(app, {}, { folder: repoDir });
window.on("pageerror", (e) => report.errors.push(String(e).slice(0, 300)));
const moves = [];
let whereFn;
const shot = async (name, page = window) => {
  if (whereFn && page === window) {
    const at = await whereFn().catch(() => null);
    if (at && JSON.stringify(at) !== JSON.stringify(moves.at(-1)?.at)) moves.push({ after: name, at });
  }
  await page.screenshot({ path: join(shots, `${theme}-${name}.png`), scale: "css" }).catch((e) => report.errors.push(`shot ${name}: ${e}`));
};
const palette = async (title) => {
  await window.keyboard.press("Meta+Shift+P");
  await window.locator(".quick-input-widget input").waitFor({ state: "visible", timeout: 5000 });
  await window.keyboard.type(title);
  await pause(400);
  await window.keyboard.press("Enter");
  await pause(500);
};
const pip = (kind) => window.locator(`.cedian-pip[data-kind="${kind}"]`);

try {
  const pane = window.locator(".cedian-agent-pane.live").first();
  await pane.waitFor({ state: "visible", timeout: 60_000 });
  await pane.locator(".conn").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => {});
  await pause(1500);

  const where = () => window.evaluate(() => {
    const r = (sel) => { const n = document.querySelector(sel); if (!n) return null; const b = n.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
    // The workbench's own frame (the grid's split views, the parts, the body): none of these scroll.
    const frame = [document.body, ...document.querySelectorAll(".monaco-workbench, .monaco-grid-view, .monaco-grid-view .split-view-container, .part, .part > .content")];
    const scrolled = frame.filter((n) => n.scrollTop || n.scrollLeft).map((n) => `${n.tagName.toLowerCase()}.${[...n.classList].slice(0, 3).join(".")}:${n.scrollTop},${n.scrollLeft}`);
    return { sidebar: r(".part.sidebar"), editor: r(".part.editor"), aux: r(".part.auxiliarybar"), statusbar: r(".part.statusbar"), scrolled };
  });
  if (process.env.BLOCKS_TRACE_SCROLL) await window.evaluate(() => {
    globalThis.__scrolls = [];
    const grid = () => [...document.querySelectorAll(".monaco-grid-view .split-view-container")].filter((n) => n.contains(document.querySelector(".part.editor")));
    for (const proto of [HTMLElement.prototype, SVGElement.prototype]) {
      const focus = proto.focus;
      proto.focus = function (...a) {
        const before = grid().map((n) => n.scrollTop).join();
        const r = focus.apply(this, a);
        const after = grid().map((n) => n.scrollTop).join();
        if (before !== after) globalThis.__scrolls.push({ el: `${this.tagName}.${[...this.classList].join(".")}`, before, after, stack: new Error().stack.split("\n").slice(1, 9).join(" | ") });
        return r;
      };
    }
    document.addEventListener("scroll", (e) => { const t = e.target; if (t.classList?.contains("split-view-container") && t.contains(document.querySelector(".part.editor"))) globalThis.__scrolls.push({ scrolled: t.scrollTop, active: `${document.activeElement?.tagName}.${[...(document.activeElement?.classList ?? [])].join(".")}` }); }, true);
  });
  report.partsAtStart = await where();
  whereFn = where;
  moves.push({ after: "start", at: report.partsAtStart });
  // ---- a thread to ask beside ----
  await pane.locator('select[data-chip="model"]').selectOption(FAUX_MODEL, { timeout: 30_000 }).catch((e) => report.errors.push(`model chip: ${String(e).slice(0, 200)}`));
  await pane.locator(".composer textarea").fill(`${MAIN}: say hello.`);
  await pane.locator(".composer textarea").press("Enter");
  const mainDone = await window.waitForFunction(() => (document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? "").includes("MAIN-DONE"), null, { timeout: 60_000 }).then(() => true, () => false);
  check("main thread answered", mainDone);
  await pause(1500);
  const filesBefore = threadFiles();

  // ---- side chat: ⌘; from the composer ----
  await pane.locator(".composer textarea").focus();
  await window.keyboard.press("Meta+;");
  const sideShown = await pip("side").waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
  check("⌘; floats a side chat", sideShown);
  if (sideShown) {
    await pause(800);
    await shot("01-side-chat");
    const side = pip("side");
    const buttons = await side.locator(".pip-head button").evaluateAll((bs) => bs.map((b) => b.textContent));
    check("side chat has no dock or tear-off", !buttons.includes("⧉") && !buttons.includes("↗"), buttons);
    const placeholder = await side.locator(".composer textarea").getAttribute("placeholder").catch(() => null);
    check("side chat says it is read-only", /read-only/.test(placeholder ?? ""), placeholder);
    const focusedInSide = await window.evaluate(() => !!document.activeElement?.closest('.cedian-pip[data-kind="side"]'));
    check("side chat takes focus", focusedInSide);
    // It shows the main thread's history.
    const sideLog = await side.locator(".log").textContent().catch(() => "");
    check("side chat shows the thread so far", sideLog.includes("MAIN-DONE"));
    // It floats clear of the composer the main thread types in, and changes nothing itself.
    const overlap = await window.evaluate(() => {
      const a = document.querySelector('.cedian-pip[data-kind="side"]')?.getBoundingClientRect();
      const b = [...document.querySelectorAll(".cedian-agent-pane .composer")].find((c) => !c.closest(".cedian-pip") && c.offsetParent)?.getBoundingClientRect();
      if (!a || !b) return null;
      return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    });
    check("side chat leaves the main composer uncovered", overlap === 0, overlap);
    const writes = await side.getByRole("button", { name: /^(Commit|Open PR|Accept|Accept all|Reject|Undo)$/ }).count();
    check("side chat offers no Commit, Accept, Reject or Undo", writes === 0, writes);
    await side.locator(".composer textarea").fill(`${SIDE}: what did it say?`);
    await side.locator(".composer textarea").press("Enter");
    const sideAnswered = await window.waitForFunction(() => (document.querySelector('.cedian-pip[data-kind="side"] .log')?.textContent ?? "").split("MAIN-DONE").length > 2, null, { timeout: 60_000 }).then(() => true, () => false);
    check("side chat answers", sideAnswered);
    const mainLog = await pane.locator(".log").textContent();
    check("main thread does not get the side question", !mainLog.includes(SIDE));
    const listed = await pane.locator("select.threads option").allTextContents().catch(() => []);
    check("thread list leaves the side chat out", !listed.some((t) => t.includes(SIDE)), listed);
    await shot("02-side-answered");
    const withSide = threadFiles();
    // ⌘; from inside it closes it, and the daemon deletes the copy.
    await side.locator(".composer textarea").focus();
    await window.keyboard.press("Meta+;");
    const sideGone = await pip("side").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
    check("⌘; inside the side chat closes it", sideGone);
    await pause(4000);
    const after = threadFiles();
    check("closed side chat's thread is deleted", after.length <= filesBefore.length, { before: filesBefore.length, withSide: withSide.length, after: after.length, extra: after.filter((f) => !filesBefore.includes(f)) });
  }

  // `/btw` from the composer opens one too, asked the question.
  await pane.locator(".composer textarea").fill(`/btw ${SIDE} again`);
  await pane.locator(".composer textarea").press("Enter");
  const btw = await pip("side").waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
  check("/btw floats a side chat", btw);
  if (btw) {
    const answered = await window.waitForFunction(() => (document.querySelector('.cedian-pip[data-kind="side"] .log')?.textContent ?? "").split("MAIN-DONE").length > 2, null, { timeout: 60_000 }).then(() => true, () => false);
    check("/btw asks its question", answered);
    // Going to another thread in the main pane closes the side chat asked beside this one.
    await window.getByRole("button", { name: "New thread", exact: true }).first().click();
    const closedOnSwitch = await pip("side").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
    check("side chat closes when the main pane leaves its thread", closedOnSwitch);
    if (!closedOnSwitch) {
      await pip("side").locator(".pip-close").click();
      await pip("side").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
    }
    await window.locator(".cedian-thread-list").getByRole("button", { name: new RegExp(MAIN) }).first().click();
    await pane.locator(".log").getByText("MAIN-DONE", { exact: false }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  }

  // ---- a floating thread and a floating Browser ----
  await palette("Cedian: Float Thread");
  const agentShown = await pip("agent").waitFor({ state: "visible", timeout: 10_000 }).then(() => true, () => false);
  check("Float Thread floats the thread", agentShown);
  await palette("Cedian: Float Browser");
  const browserShown = await pip("browser").waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
  check("Float Browser floats the Browser", browserShown);
  // A side chat beside them, so the fan has three.
  await pane.locator(".composer textarea").focus();
  await window.keyboard.press("Meta+;");
  await pip("side").waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
  await pause(1000);
  await shot("03-three-floating");
  report.layoutAfterFloat = desktopLayout();

  // ---- the fan: ⌃⌥↑ ----
  await window.keyboard.press("Control+Alt+ArrowUp");
  await pause(700);
  let fanned = await window.locator(".cedian-blocks.fanned, .fanned").count();
  check("⌃⌥↑ fans the blocks", fanned > 0);
  await shot("04-fanned");
  const rects = await window.locator(".cedian-pip").evaluateAll((ns) => ns.map((n) => { const r = n.getBoundingClientRect(); return { kind: n.dataset.kind, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), t: getComputedStyle(n).transform }; }));
  report.fanRects = rects;
  // The native Browser page is drawn by the main process over the window: does it follow the card?
  await window.keyboard.press("Escape");
  await pause(600);
  fanned = await window.locator(".fanned").count();
  check("Escape folds the fan", fanned === 0);
  await window.keyboard.press("Control+Alt+ArrowUp");
  await pause(700);
  await pip("agent").click({ position: { x: 60, y: 60 } }).catch((e) => report.errors.push(`fan click: ${e}`));
  await pause(700);
  fanned = await window.locator(".fanned").count();
  const agentFocused = await window.evaluate(() => !!document.activeElement?.closest('.cedian-pip[data-kind="agent"]'));
  check("a click on a card folds the fan with it in front", fanned === 0 && agentFocused, { fanned, agentFocused });
  await shot("05-fan-picked");

  // ---- named layouts ----
  await window.keyboard.press("Meta+Alt+0");
  const pickerOpen = await window.locator(".quick-input-widget").waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false);
  const pickerTitle = pickerOpen ? await window.locator(".quick-input-widget input").getAttribute("placeholder") : null;
  check("⌘⌥0 opens Switch layout", pickerOpen && /layout/i.test(pickerTitle ?? ""), pickerTitle);
  await shot("06-layout-picker");
  const starters = pickerOpen ? await window.locator(".quick-input-widget .monaco-list-row").allTextContents() : [];
  report.layoutPicker = starters;
  await window.keyboard.press("Escape");
  await palette("Cedian: Save Layout As");
  await window.keyboard.press("Meta+A");
  await window.keyboard.type("Audit");
  await window.keyboard.press("Enter");
  await pause(1500);
  const saved = desktopLayout();
  report.layoutSaved = saved;
  const savedText = JSON.stringify(saved ?? {});
  check("Save Layout As writes desktop.layout", savedText.includes("Audit"));
  const chip = await window.locator(".titlebar-container, .part.titlebar").first().textContent().catch(() => "");
  check("title bar names the layout", chip.includes("Audit"), chip.slice(0, 200));
  // Close what floats, then switch back by name with ⌘⌥ and its number.
  for (const kind of ["side", "agent", "browser"]) await pip(kind).locator(".pip-close").click().catch(() => {});
  await pause(1000);
  await window.keyboard.press("Meta+Alt+0");
  await window.locator(".quick-input-widget").waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  const rows = await window.locator(".quick-input-widget .monaco-list-row").allTextContents().catch(() => []);
  report.layoutPickerAfterSave = rows;
  await window.keyboard.press("Escape");
  const index = rows.findIndex((r) => r.includes("Audit"));
  if (index >= 0 && index < 9) {
    await window.keyboard.press(`Meta+Alt+${index + 1}`);
    await pause(2500);
    const back = { agent: await pip("agent").count(), browser: await pip("browser").count() };
    check(`⌘⌥${index + 1} brings back what Audit floats`, back.agent === 1 && back.browser === 1, back);
    await shot("07-layout-switched");
    // A starter layout with nothing floating closes them.
    const focus = rows.findIndex((r) => /^Focus/.test(r.trim()));
    if (focus >= 0 && focus < 9) {
      await window.keyboard.press(`Meta+Alt+${focus + 1}`);
      await pause(1500);
      const left = await window.locator(".cedian-pip").count();
      check(`⌘⌥${focus + 1} (Focus) closes what floats`, left === 0, left);
      await window.keyboard.press(`Meta+Alt+${index + 1}`);
      await pause(2500);
    }
  } else {
    check("Audit is among the first nine layouts", false, rows);
  }

  // ---- tear-off: ↗ on the floating thread ----
  if (!(await pip("agent").count())) await palette("Cedian: Float Thread");
  await pip("agent").waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  const pagesBefore = new Set(electronApp.windows());
  await pip("agent").locator(".pip-tear").click().catch((e) => report.errors.push(`tear click: ${e}`));
  await pause(4000);
  const torn = electronApp.windows().find((p) => !pagesBefore.has(p));
  check("↗ opens the thread in a new window", !!torn, { before: pagesBefore.size, after: electronApp.windows().length });
  if (torn) report.tornSize = await torn.evaluate(() => ({ w: innerWidth, h: innerHeight, x: screenX, y: screenY }));
  check("↗ takes the block off the main window", (await pip("agent").count()) === 0);
  if (torn) {
    const shown = await torn.locator(".cedian-agent-pane").first().waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
    check("torn-off window shows the thread", shown);
    const tornLog = await torn.locator(".cedian-agent-pane .log").first().textContent().catch(() => "");
    check("torn-off window shows the thread's history", tornLog.includes("MAIN-DONE"));
    await shot("08-torn-off", torn);
  }
  report.layoutAfterTear = desktopLayout();

  // ---- tear-off by letting go outside the window: the Browser block ----
  if (!(await pip("browser").count())) await palette("Cedian: Float Browser");
  await pip("browser").waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  const head = await pip("browser").locator(".pip-head").boundingBox();
  const view = await window.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  check("floating Browser has a drag handle", head !== null);
  if (head) {
    const n = electronApp.windows().length;
    await window.mouse.move(head.x + 30, head.y + head.height / 2);
    await window.mouse.down();
    for (let i = 1; i <= 12; i++) await window.mouse.move(head.x + 30 + ((view.w - head.x + 120) * i) / 12, head.y + head.height / 2, { steps: 2 });
    await pause(400);
    await window.mouse.up();
    const w = await electronApp.waitForEvent("window", { timeout: 8000 }).catch(() => undefined);
    await pause(1500);
    check("dragging the Browser out of the window tears it off", !!w || electronApp.windows().length > n, { before: n, after: electronApp.windows().length, stillFloating: await pip("browser").count() });
  }
  await shot("09-after-drag-out");
  report.partsAfterDragOut = await where();
  check("the workbench's parts never moved (its grid never scrolled)", JSON.stringify(report.partsAfterDragOut) === JSON.stringify(report.partsAtStart), report.partsAfterDragOut);
} catch (e) {
  report.errors.push(String(e?.stack ?? e).slice(0, 800));
  await shot("zz-failure");
} finally {
  report.partMoves = moves;
  report.scrolls = await window.evaluate(() => globalThis.__scrolls).catch(() => undefined);
  report.passed = report.checks.filter((c) => c.ok).length;
  report.failed = report.checks.filter((c) => !c.ok).map((c) => c.name);
  writeFileSync(join(shots, `${theme}-report.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await electronApp.close().catch(() => {});
  if (report.failed.length || report.errors.length) process.exitCode = 1;
}
