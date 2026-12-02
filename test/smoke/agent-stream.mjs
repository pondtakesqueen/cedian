#!/usr/bin/env node
// Times notices through AgentPane with a 10k-block fixture, checks scrolling and Find through
// offscreen history, and checks that closing releases listeners and highlights.
// Runs without a daemon or model.
// CEDIAN_CHROMIUM can point to an installed Chromium executable.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";
import { blocks, delta } from "./scroll.mjs";

const bundle = buildSync({
  stdin: {
    resolveDir: fileURLToPath(new URL("../..", import.meta.url)),
    contents: `
      import { AgentPane } from "./src/agent-pane/pane";
      const thread = "t-fixture";
      const host = { cwd: "/fixture", files: async () => [], pickImages: async () => [], openReview() {}, openUrl() {} };
      const listeners = new Set();
      const wire = {
        request() {},
        onAny(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }
      };
      const emit = (notice) => { for (const listener of listeners) listener(notice); };
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const delta = ${delta.toString()};
      function open(history, find) {
        const pane = new AgentPane(document, wire, host);
        document.querySelector("main").append(pane.root);
        pane.openThread(thread);
        emit({ kind: "blocks", thread, from: 0, blocks: history, run_cost: 0 });
        emit({ kind: "caught", thread });
        if (find) {
          pane.find();
          const query = pane.root.querySelector(".find input");
          query.value = "the";
          query.dispatchEvent(new Event("input"));
        }
        return pane;
      }
      function close(pane) {
        pane.dispose();
        pane.root.remove();
      }
      globalThis.measureStream = async (history, find) => {
        const pane = open(history, find);
        const picker = pane.root.querySelector("select.threads");
        picker.focus();
        const handlers = [], frames = [];
        let last = await frame();
        let writing = true;
        const loop = (async () => {
          while (writing) {
            const now = await frame();
            frames.push(now - last);
            last = now;
          }
        })();
        for (let i = 0; i < 100; i++) {
          const start = performance.now();
          emit({ kind: "text", thread, index: history.length - 1, append: delta(i) + "the " });
          handlers.push(performance.now() - start);
          await new Promise(resolve => setTimeout(resolve, Math.max(0, 20 - (performance.now() - start))));
        }
        const focusKept = document.activeElement === picker;
        const complete = pane.root.querySelector(".ans.streaming")?.textContent.endsWith((delta(99) + "the").trimEnd());
        writing = false;
        await loop;
        close(pane);
        return { handlers, frames, focusKept, complete };
      };
      globalThis.cyclePanes = async (history, cycles) => {
        for (let i = 0; i < cycles; i++) {
          const pane = open(history, true);
          close(pane);
          await frame();
        }
        return { panes: document.querySelectorAll(".cedian-agent-pane").length, listeners: listeners.size, highlights: CSS.highlights.size };
      };
      globalThis.checkHistory = async (history) => {
        const marker = "offscreen-history-match";
        const answer = { kind: "text", text: marker, streaming: false };
        const prompt = { kind: "user", text: "Earlier prompt", images: Array.from({ length: 19 }, () => ({ path: "fixture.png" })) };
        const transcript = [prompt, answer, ...history.slice(0, -1), answer, history.at(-1)];
        const pane = open(transcript, false);
        const log = pane.root.querySelector(".log");
        const matches = () => [...log.querySelectorAll(".ans")].filter(node => node.textContent === marker);
        // A long thread opens on its latest items: the first match is not drawn until find asks.
        const windowed = matches().length === 1 && log.querySelectorAll('.col [role="group"]').length <= 200;
        let [first, last] = [undefined, matches()[0]];
        const tail = log.querySelector(".ans.streaming");
        const painted = async () => { await frame(); await frame(); };
        const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 2;
        log.scrollTop = log.scrollHeight;
        await painted();
        const tailVisible = tail.checkVisibility({ contentVisibilityAuto: true });
        emit({ kind: "text", thread, index: transcript.length - 1, append: "new tail text ".repeat(24) });
        await painted();
        const followsTail = atEnd() && tail.textContent.includes("new tail text");

        pane.find();
        const query = pane.root.querySelector(".find input");
        query.value = marker;
        query.dispatchEvent(new Event("input"));
        await painted();
        [first, last] = matches();
        const inView = node => {
          const bounds = log.getBoundingClientRect();
          const row = node.getBoundingClientRect();
          return row.top >= bounds.top && row.bottom <= bounds.bottom;
        };
        const allMatches = pane.root.querySelector(".find .count").textContent === "1/2";
        const foundOld = inView(first);
        const previousTop = first.getBoundingClientRect().top;
        emit({ kind: "text", thread, index: transcript.length - 1, append: "more tail text ".repeat(24) });
        await painted();
        const historyPositionKept = Math.abs(first.getBoundingClientRect().top - previousTop) <= 1;
        const selection = document.getSelection();
        const textIn = node => document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
        selection.setBaseAndExtent(textIn(first), 0, textIn(last), marker.length);
        const selected = selection.toString();
        const selectionKept = selected.startsWith(marker) && selected.endsWith(marker) && selected.length > marker.length * 2;
        selection.removeAllRanges();
        pane.root.querySelector('[aria-label="Next match"]').click();
        await painted();
        const foundNext = inView(last) && pane.root.querySelector(".find .count").textContent === "2/2";

        query.value = "19 images";
        query.dispatchEvent(new Event("input"));
        await painted();
        const promptNote = log.querySelector(".ubub > .small");
        const foundNested = inView(promptNote) && pane.root.querySelector(".find .count").textContent === "1/1";
        close(pane);
        return { windowed, tailVisible, followsTail, allMatches, foundOld, historyPositionKept, selectionKept, foundNext, foundNested };
      };
      globalThis.measureInteraction = async (history, start) => {
        const pane = open(history, false);
        const log = pane.root.querySelector(".log");
        const input = pane.composer;
        log.scrollTop = log.scrollHeight;
        input.focus();
        const inputFrames = [], wheelFrames = [], handlerFrames = [], frames = [];
        const observe = (element, event, samples) => element.addEventListener(event, e => {
          requestAnimationFrame(time => samples.push(Math.max(0, time - e.timeStamp)));
        }, { passive: true });
        observe(input, "input", inputFrames);
        observe(log, "wheel", wheelFrames);
        let last = await frame();
        let running = true;
        const tracked = (async () => {
          while (running) {
            const now = await frame();
            frames.push(now - last);
            last = now;
          }
        })();
        window.streamInteractionReady = true;
        await new Promise(resolve => setTimeout(resolve, Math.max(0, start - Date.now())));
        for (let burst = 0; burst < 100; burst++) {
          const time = performance.now();
          for (let i = 0; i < 3; i++) {
            emit({ kind: "text", thread, index: history.length - 1, append: delta(burst * 3 + i) });
          }
          handlerFrames.push(performance.now() - time);
          await new Promise(resolve => setTimeout(resolve, Math.max(0, 20 - (performance.now() - time))));
        }
        running = false;
        await tracked;
        const result = { inputFrames, wheelFrames, handlerFrames, frames,
          draft: input.value, focusKept: document.activeElement === input,
          complete: pane.root.querySelector(".ans.streaming")?.textContent ===
            // As Markdown draws it: a paragraph's trailing space goes.
            ("the " + Array.from({ length: 300 }, (_, i) => delta(i)).join("")).trimEnd(),
          scrollKept: log.scrollHeight - log.scrollTop - log.clientHeight > 40 };
        close(pane);
        return result;
      };
    `,
  },
  bundle: true,
  write: false,
}).outputFiles[0].text;

const css = readFileSync(new URL("../../vscode/contrib/cedian/browser/media/agentPane.css", import.meta.url), "utf8");
const streamBlock = { kind: "text", text: "the ", streaming: true };
const browser = await chromium.launch({ executablePath: process.env.CEDIAN_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  await page.setContent(`<style>html,body,main{height:100%;margin:0}main{display:flex;flex-direction:column}${css}</style><main></main>`);
  await page.evaluate(bundle);
  const cdp = await page.context().newCDPSession(page);
  const sample = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    return cdp.send("Memory.getDOMCounters");
  };
  const small = [...blocks(100), streamBlock];
  await page.evaluate((history) => globalThis.cyclePanes(history, 1), small);
  const before = await sample();
  const retained = await page.evaluate((history) => globalThis.cyclePanes(history, 20), small);
  const after = await sample();

  const history = [...blocks(10_000), streamBlock];
  const historyChecks = await page.evaluate((input) => globalThis.checkHistory(input), history);
  const p95 = (values) => +[...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1].toFixed(1);
  const stream = [];
  for (const find of [false, true]) {
    const { handlers, frames, focusKept, complete } = await page.evaluate(
      ([input, searching]) => globalThis.measureStream(input, searching), [history, find],
    );
    stream.push({ find, handlerP95Ms: p95(handlers), frameP95Ms: p95(frames), over25Ms: frames.filter((ms) => ms > 25).length, frames: frames.length, focusKept, complete });
  }
  const mixed = [];
  const draft = "Typing during streamed output";
  for (let run = 0; run < 3; run++) {
    await page.evaluate(() => { window.streamInteractionReady = false; });
    const sampled = page.evaluate(([input, start]) => globalThis.measureInteraction(input, start), [history, Date.now() + 240]);
    await page.waitForFunction(() => window.streamInteractionReady);
    const log = await page.locator(".cedian-agent-pane .log").boundingBox();
    await page.mouse.move(log.x + log.width / 2, log.y + 90);
    await Promise.all([
      page.keyboard.type(draft, { delay: 25 }),
      (async () => {
        for (let i = 0; i < 14; i++) {
          await page.mouse.wheel(0, -120);
          await new Promise(resolve => setTimeout(resolve, 55));
        }
      })(),
    ]);
    const { inputFrames, wheelFrames, handlerFrames, frames, draft: actual, ...checks } = await sampled;
    mixed.push({ typingP95Ms: p95(inputFrames), wheelP95Ms: p95(wheelFrames), burstHandlerP95Ms: p95(handlerFrames),
      frameP95Ms: p95(frames), over25Ms: frames.filter(ms => ms > 25).length, frames: frames.length,
      inputEvents: inputFrames.length, wheelEvents: wheelFrames.length, draftKept: actual === draft, ...checks });
  }
  console.log(JSON.stringify({ stream, mixed, history: historyChecks, cleanup: { retained, before, after } }, null, 2));
  process.exitCode = stream.every((s) => s.focusKept && s.complete && s.over25Ms <= s.frames * 0.05)
    && mixed.every(s => s.complete && s.focusKept && s.scrollKept && s.draftKept && s.inputEvents === draft.length && s.wheelEvents > 0)
    && Object.values(historyChecks).every(Boolean)
    && Object.values(retained).every((n) => n === 0) ? 0 : 1;
} finally {
  await browser.close();
}
