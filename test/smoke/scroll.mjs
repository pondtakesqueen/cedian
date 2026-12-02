#!/usr/bin/env node
// Phase C's "scroll 10k blocks @60fps" (spec §11): draws 10,000 blocks with the agent pane's own
// renderer (cedia's recorded fixtures, repeated) into a pane's log, scrolls it top to bottom one
// step per animation frame, and times the frames. In the app (gate-c.mjs) it draws into the live
// pane, so the workbench's CSS and DOM are the real ones; run alone it draws into a bare page in
// Playwright's Chromium with agentPane.css, which is quicker to iterate on.
// Also times a notice on a thread that long (one more streamed answer, drawn and painted), and a
// streamed answer of STREAM_DELTAS deltas at 50 a second (spec §3.9: each delta drawn and painted,
// and its notice's bytes on the wire, as an append and as the whole block again).
// Passes when the median frame is within a 60 Hz frame, at most 5% of frames take longer than
// 25 ms (a dropped frame at 60 Hz), and such a notice paints within two frames. Prints JSON.
// Usage: node test/smoke/scroll.mjs [--blocks 10000] [--frames 600]
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const chromiumBin = process.env.CEDIAN_CHROMIUM ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** `count` blocks from cedia's fixtures, repeated in order. */
export function blocks(count) {
  const dir = join(root, "daemon/crates/cedian_agent/tests/replay");
  const all = readdirSync(dir)
    .filter((f) => f.endsWith(".blocks.json"))
    .sort()
    .flatMap((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))[""]);
  return Array.from({ length: count }, (_, i) => all[i % all.length]);
}

/** The streamed answer: about 24 characters a delta, as a model's tokens come in a few at a time. */
export const STREAM_DELTAS = 250;
export const delta = (i) => `word${i} and some more, `;

/** Bytes on the wire for the streamed answer's notices: each an append, or each the block again. */
export function streamWire(deltas = STREAM_DELTAS) {
  let text = "";
  let append = 0;
  let resend = 0;
  for (let i = 0; i < deltas; i++) {
    text += delta(i);
    append += JSON.stringify({ kind: "text", thread: "t-00000001", index: 9999, append: delta(i) }).length + 1;
    resend += JSON.stringify({ kind: "blocks", thread: "t-00000001", from: 9999, blocks: [{ kind: "text", text, streaming: true }], context: 120000, run_cost: 0.5 }).length + 1;
  }
  return { append, resend };
}

/** The pane's renderer as one script that defines `globalThis.cedianScroll`. */
export function bundle() {
  const entry = `
    import { items } from "./src/agent-pane/items";
    import { ItemsView } from "./src/agent-pane/render";
    const deltas_ = ${STREAM_DELTAS};
    const delta = ${delta.toString()};
    globalThis.cedianScroll = async (selector, blocks, frames) => {
      const log = document.querySelector(selector);
      if (!log) throw new Error("no " + selector);
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      // What a 60 Hz or faster display gives an idle page.
      const idle = [];
      let last = await frame();
      for (let i = 0; i < 60; i++) { const t = await frame(); idle.push(t - last); last = t; }
      const view = new ItemsView(document);
      const started = performance.now();
      log.replaceChildren(view.update(items(blocks)));
      log.scrollTop = 0;
      await frame();
      const renderMs = performance.now() - started;
      // What a notice that streams one more answer costs on a thread this long: the pane draws
      // from all its blocks again, and only what changed is new.
      const updates = [];
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        view.update(items([...blocks, { kind: "text", text: "streaming " + i, streaming: true }]));
        await frame();
        updates.push(performance.now() - t0);
      }
      // A long answer streamed at 50 deltas a second, each drawn and painted.
      const streamed = [];
      let text = "";
      for (let i = 0; i < deltas_; i++) {
        text += delta(i);
        const t0 = performance.now();
        view.update(items([...blocks, { kind: "text", text, streaming: true }]));
        await frame();
        streamed.push(performance.now() - t0);
        await new Promise((r) => setTimeout(r, Math.max(0, 20 - (performance.now() - t0))));
      }
      view.update(items(blocks));
      await frame();
      // Every block drawn (find does this), so the scroll below is the whole thread's.
      const a0 = performance.now();
      view.all?.();
      await frame();
      const allMs = performance.now() - a0;
      const max = log.scrollHeight - log.clientHeight;
      const deltas = [];
      last = await frame();
      for (let i = 1; i <= frames; i++) {
        log.scrollTop = (max * i) / frames;
        const t = await frame();
        deltas.push(t - last);
        last = t;
      }
      return { idle, deltas, renderMs, allMs, updates, streamed, height: log.scrollHeight, nodes: log.querySelectorAll("*").length };
    };`;
  return execFileSync(join(root, "node_modules/.bin/esbuild"), ["--bundle", "--format=iife", "--loader=ts"], {
    cwd: root,
    input: entry,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const percentile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

/** Draws and scrolls in `page` (a Playwright page whose `selector` is a scrollable log). */
export async function measureScroll(page, selector, { count = 10_000, frames = 600 } = {}) {
  await page.evaluate(bundle());
  const raw = await page.evaluate(([s, b, f]) => globalThis.cedianScroll(s, b, f), [selector, blocks(count), frames]);
  const ms = (x) => Math.round(x * 10) / 10;
  const result = {
    blocks: count,
    frames,
    nodes: raw.nodes,
    heightPx: raw.height,
    renderMs: ms(raw.renderMs),
    allMs: ms(raw.allMs),
    updateMs: ms(median(raw.updates)),
    refreshMs: ms(median(raw.idle)),
    medianFrameMs: ms(median(raw.deltas)),
    p95FrameMs: ms(percentile(raw.deltas, 0.95)),
    worstFrameMs: ms(Math.max(...raw.deltas)),
    over25ms: raw.deltas.filter((d) => d > 25).length,
    stream: {
      deltas: raw.streamed.length,
      medianMs: ms(median(raw.streamed)),
      p95Ms: ms(percentile(raw.streamed, 0.95)),
      worstMs: ms(Math.max(...raw.streamed)),
      wireBytes: streamWire(raw.streamed.length),
    },
  };
  result.ok = result.medianFrameMs <= 1000 / 60 + 1 && result.over25ms <= frames * 0.05 && result.updateMs <= 2000 / 60;
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? Number(args[i + 1]) : fallback;
  };
  const { chromium } = await import("playwright-core").catch(() => import("playwright"));
  const browser = await chromium.launch(chromiumBin ? { executablePath: chromiumBin } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
    const css = readFileSync(join(root, "vscode/contrib/cedian/browser/media/agentPane.css"), "utf8");
    await page.setContent(`<style>html,body{height:100%;margin:0}${css}</style><div class="cedian-agent-pane live" style="display:flex;flex-direction:column;height:100%"><div class="log"></div></div>`);
    const result = await measureScroll(page, ".cedian-agent-pane .log", { count: opt("--blocks", 10_000), frames: opt("--frames", 600) });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  } finally {
    await browser.close();
  }
}
