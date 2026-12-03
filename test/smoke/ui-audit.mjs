#!/usr/bin/env node
// The UI audit's evidence, with no model and no network: cedia's faux model answers from a script
// in a cedia home of its own (gate-c-faux.mjs's `offline`), so a rerun after every change is free.
// For each theme (light, dark) it launches the built app on a throwaway repo and takes the main
// screens (start, Command Palette, Quick Open, a streaming answer, the answer's end and top, a
// code file, Source Control, Settings). In the dark run it also times:
//   stream  every animation frame while a ~40k-character answer streams in (faux sends 8
//           characters a delta, as fast as the daemon passes them on), plus long tasks;
//   scroll  the streamed thread scrolled top to bottom one step a frame, then scroll.mjs's
//           10,000-block scroll in the same live pane.
// Pictures are JPEG at 1x to keep the report small. Prints JSON.
// Usage: node test/smoke/ui-audit.mjs <Cedian.app> --shots <dir> [--out file.json] [--themes light,dark]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { offline, repo as makeRepo, FAUX_MODEL } from "./gate-c-faux.mjs";
import { measureScroll } from "./scroll.mjs";

const args = process.argv.slice(2);
const app = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const shots = opt("--shots");
if (!app || !shots) {
  console.error("usage: node test/smoke/ui-audit.mjs <Cedian.app> --shots <dir> [--out file.json] [--themes light,dark]");
  process.exit(2);
}
mkdirSync(shots, { recursive: true });
const themes = (opt("--themes") ?? "light,dark").split(",");
const ASK = "AUDIT-LONG";
const END = "AUDIT-END";

/** A long markdown answer: headings, paragraphs, lists, code, a table, as an agent writes them. */
function longAnswer() {
  const parts = [];
  for (let i = 1; i <= 24; i++) {
    parts.push(`## Section ${i}: what changed in module ${i}`);
    parts.push(`The change in module ${i} keeps the daemon as the source of truth and lets the window draw only what it is sent. `.repeat(4));
    parts.push(["- Reads the file once and caches it", "- Writes through a rename so a crash leaves the old copy", `- Adds \`test/module${i}.test.ts\` for the edge cases`].join("\n"));
    parts.push("```ts\n" + `export function module${i}(input: string): string {\n  const parts = input.split("\\n");\n  return parts.filter((line) => line.trim().length > 0).join("\\n");\n}\n` + "```");
    if (i % 6 === 0) parts.push("| Check | Before | After |\n| --- | --- | --- |\n| p50 | 41 ms | 12 ms |\n| p95 | 120 ms | 30 ms |");
  }
  parts.push(`Done. ${END}`);
  return parts.join("\n\n");
}

/** Every request in the thread gets the long answer: cedia's side calls (a title, a summary) take
 * a step each too, and a tool step taken by one of them would leave the answer to a fallback. */
function fauxSteps() {
  const answer = { when: ASK, blocks: [{ type: "thinking", text: "The person wants a long summary; I will write it section by section." }, { type: "text", text: longAnswer() }] };
  return Array.from({ length: 12 }, () => answer);
}

const results = { app, at: new Date().toISOString(), themes: {} };

for (const theme of themes) {
  // Under /tmp: the daemon's socket path must stay under 104 bytes, and macOS's tmpdir() is long.
  const base = realpathSync(mkdtempSync(join("/tmp", `cedian-ui-${theme}-`)));
  const repoDir = makeRepo(base, "app");
  writeFileSync(join(repoDir, "server.ts"), [
    'import { createServer } from "node:http";',
    "",
    "/** Answers every request with the time, so a health check can tell the server is alive. */",
    "export function start(port = 8080) {",
    "  const server = createServer((req, res) => {",
    '    res.writeHead(200, { "content-type": "application/json" });',
    "    res.end(JSON.stringify({ ok: true, at: new Date().toISOString(), path: req.url }));",
    "  });",
    "  server.listen(port);",
    "  return server;",
    "}",
    "",
  ].join("\n"));
  const env = offline(base, { app: repoDir });
  // offline() wrote cedia's settings with the faux script's permissions; add the theme and our script.
  writeFileSync(join(env.CEDIA_HOME, "settings.json"), JSON.stringify({ permissions: { allow: ["bash"] }, desktop: { theme } }));
  writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(fauxSteps()));
  Object.assign(process.env, env);
  // app.mjs picks its state dir when imported, so import it after the env is set (once per theme
  // the env changes, but the state dir is the one offline() made: set before the first import).
  const { launch } = await import("./app.mjs");
  const { electronApp, window } = await launch(app, {}, { folder: repoDir });
  const out = { shots: [] };
  results.themes[theme] = out;
  const shot = async (name) => {
    const path = join(shots, `${theme}-${name}.jpg`);
    await window.screenshot({ path, type: "jpeg", quality: 82, scale: "css" });
    out.shots.push(path);
  };
  try {
    const pane = window.locator(".cedian-agent-pane.live");
    await pane.waitFor({ state: "visible", timeout: 60_000 });
    await pane.locator(".conn").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => {});
    await pause(2500);
    await shot("01-start");

    await window.keyboard.press("Meta+Shift+P");
    await pause(600);
    await shot("02-command-palette");
    await window.keyboard.press("Escape");
    await window.keyboard.press("Meta+P");
    await pause(600);
    await shot("03-quick-open");
    await window.keyboard.type("server");
    await pause(400);
    await window.keyboard.press("Enter");
    await pause(1200);
    await shot("04-code-file");

    // The streamed answer, timed frame by frame.
    await pane.locator('select[data-chip="model"]').selectOption(FAUX_MODEL, { timeout: 60_000 }).catch((e) => (out.modelChip = String(e).slice(0, 200)));
    await window.evaluate(() => {
      const s = (globalThis.__audit = { frames: [], long: [], firstText: null, t0: performance.now() });
      const loop = (t) => { s.frames.push(t); if (!s.stop) requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
      new PerformanceObserver((list) => { for (const e of list.getEntries()) s.long.push({ at: e.startTime - s.t0, ms: e.duration }); }).observe({ type: "longtask", buffered: false });
    });
    const sentAt = Date.now();
    await pane.locator(".composer textarea").fill(`${ASK}: summarise the change module by module.`);
    await pane.locator(".composer textarea").press("Enter");
    await window.waitForFunction(() => /Section 3:/.test(document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? ""), null, { timeout: 60_000 });
    const firstSectionMs = Date.now() - sentAt;
    await shot("05-streaming");
    const sawEnd = () => window.waitForFunction((end) => (document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? "").includes(end), END, { timeout: 90_000 }).then(() => true, () => false);
    out.liveStreamComplete = await sawEnd();
    const streamMs = Date.now() - sentAt;
    if (!out.liveStreamComplete) {
      // The live stream stopped short (found 2026-12-03): note how far it got, then reopen the
      // thread so the daemon replays it from cedia's files, and see whether that shows it all.
      out.liveStreamChars = await window.evaluate(() => document.querySelector(".cedian-agent-pane.live .log")?.textContent.length ?? 0);
      out.status = await pane.locator(".st, .status, [class*=status]").first().textContent().catch(() => null);
      await shot("05b-stream-stopped");
      const threads = pane.locator("select.threads");
      const ids = await threads.locator("option").evaluateAll((os) => os.map((o) => o.value));
      const id = await threads.inputValue();
      await threads.selectOption(ids.find((v) => v && v !== id) ?? "@chat");
      await pause(1500);
      await threads.selectOption(id);
      out.replayComplete = await sawEnd();
    }
    await pause(1500);
    const stream = await window.evaluate(() => {
      const s = globalThis.__audit;
      s.stop = true;
      const d = s.frames.slice(1).map((t, i) => t - s.frames[i]);
      return { deltas: d, long: s.long };
    });
    const sorted = [...stream.deltas].sort((a, b) => a - b);
    const pct = (p) => +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(1);
    out.stream = {
      answerChars: longAnswer().length,
      firstSectionMs,
      streamMs,
      frames: sorted.length,
      medianFrameMs: pct(0.5),
      p95FrameMs: pct(0.95),
      worstFrameMs: +sorted.at(-1).toFixed(1),
      over25ms: sorted.filter((x) => x > 25).length,
      over50ms: sorted.filter((x) => x > 50).length,
      longTasks: stream.long.length,
      longTaskMsTotal: Math.round(stream.long.reduce((a, b) => a + b.ms, 0)),
      longestTaskMs: Math.round(Math.max(0, ...stream.long.map((x) => x.ms))),
    };
    await shot("06-answer-end");

    // The real thread scrolled top to bottom, one step a frame.
    out.threadScroll = await window.evaluate(async () => {
      const log = document.querySelector(".cedian-agent-pane.live .log");
      const max = log.scrollHeight - log.clientHeight;
      const steps = 300;
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      log.scrollTop = 0;
      await frame(); await frame();
      let last = await frame();
      const d = [];
      for (let i = 1; i <= steps; i++) {
        log.scrollTop = (max * i) / steps;
        const t = await frame();
        d.push(t - last);
        last = t;
      }
      d.sort((a, b) => a - b);
      return { heightPx: log.scrollHeight, nodes: log.querySelectorAll("*").length, frames: steps, medianFrameMs: +d[steps >> 1].toFixed(1), p95FrameMs: +d[Math.floor(steps * 0.95)].toFixed(1), worstFrameMs: +d.at(-1).toFixed(1), over25ms: d.filter((x) => x > 25).length };
    });
    await window.evaluate(() => { document.querySelector(".cedian-agent-pane.live .log").scrollTop = 0; });
    await pause(400);
    await shot("07-answer-top");

    // From the composer, as a person would: Source Control is Ctrl+Shift+G on macOS (VS Code's
    // key), and Cmd+, opens Cedian Settings as an editor tab. Cmd+, is a punctuation key, which
    // matched nothing with the Thai input source on until `keyboard.dispatch` went by key code.
    await pane.locator(".composer textarea").focus();
    await window.keyboard.press("Control+Shift+G");
    await pause(1000);
    out.sourceControlShown = await window.locator(".scm-view, .scm-viewlet, [id='workbench.view.scm']").first().isVisible().catch(() => false);
    await shot("08-source-control");
    await pane.locator(".composer textarea").focus();
    await window.keyboard.press("Meta+Comma");
    await pause(1500);
    out.settingsShown = await window.locator(".tabs-container .tab", { hasText: "Cedian Settings" }).first().isVisible().catch(() => false);
    await shot("09-settings");

    if (theme === themes.at(-1)) {
      out.tenThousandBlocks = await measureScroll(window, ".cedian-agent-pane.live .log");
      await shot("10-ten-thousand-blocks");
    }
  } catch (error) {
    out.error = String(error.stack ?? error).slice(0, 2000);
    await shot("99-error").catch(() => {});
  } finally {
    await Promise.race([electronApp.close(), pause(5000)]).catch(() => {});
    try { electronApp.process().kill("SIGKILL"); } catch {}
    // The daemon this theme's app started in its own state dir.
    try {
      for (const pid of execFileSync("lsof", ["-t", join(env.CEDIAN_STATE_DIR, "daemon.sock")], { encoding: "utf8" }).trim().split("\n").filter(Boolean)) process.kill(Number(pid), "SIGTERM");
    } catch {}
  }
}

const json = JSON.stringify(results, null, 2) + "\n";
process.stdout.write(json);
const outFile = opt("--out");
if (outFile) writeFileSync(outFile, json);
process.exit(Object.values(results.themes).some((t) => t.error) ? 1 : 0);
