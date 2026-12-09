// @vitest-environment happy-dom
// The agent pane's invariants, checked over every small input and many random ones (a seeded
// generator, so a failure reruns the same). Each names the bug it keeps fixed.
import { describe, expect, it } from "vitest";
import { FindBar, findIn } from "./find";
import type { Item } from "./items";
import { markdown, parseBlocks, safeUrl } from "./markdown";
import { ItemsView, setChildren } from "./render";
import { applyBlocks, applyText, emptyView } from "./view";

/** A small seeded generator (mulberry32): the same seed, the same cases. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)]! };
}

/** Every string over `alphabet` up to `max` long. */
function* strings(alphabet: string, max: number): Generator<string> {
  yield "";
  let level = [""];
  for (let n = 1; n <= max; n++) {
    const next: string[] = [];
    for (const s of level) for (const c of alphabet) next.push(s + c);
    yield* next;
    level = next;
  }
}

/** Markdown's own characters, with a letter, a space and a line end. */
const MD = "*_`[]()#-|>:\n a";
const randomMarkdown = (r: ReturnType<typeof rng>, len: number) => {
  const pieces = ["**", "`", "```", "\n", "\n\n", "- ", "1. ", "# ", "> ", "| a | b |\n| - | - |\n", "[x](https://a.b)", "[x](javascript:y)", "<img src=x>", "_", "*", "~~", "https://e.com/x.", "word ", "  - "];
  let s = "";
  while (s.length < len) s += r.next() < 0.5 ? r.pick(pieces) : r.pick([...MD]);
  return s;
};

const ALLOWED = new Set(["P", "BR", "H3", "H4", "H5", "H6", "PRE", "CODE", "BUTTON", "UL", "OL", "LI", "BLOCKQUOTE", "DIV", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "HR", "STRONG", "EM", "DEL", "A"]);

/** What a reader sees of a drawn log: each item's class and text, in order. */
const shape = (root: Element) => [...root.querySelectorAll('[role="group"]')].map((n) => `${n.className}|${n.getAttribute("aria-label")}|${n.textContent}`);

describe("answer markdown, every input", () => {
  // The answer is the model's text: nothing in it may become HTML or run (markdown.ts).
  const check = (text: string) => {
    const box = document.createElement("div");
    box.append(...markdown(document, text));
    for (const e of box.querySelectorAll("*")) {
      expect(ALLOWED.has(e.tagName), `${e.tagName} from ${JSON.stringify(text)}`).toBe(true);
      for (const attr of e.getAttributeNames()) expect(["href", "title", "class", "type", "aria-label", "start", "style", "data-lang", "aria-pressed"]).toContain(attr);
      if (e.tagName === "A") expect(safeUrl(e.getAttribute("href")!)).toBe(e.getAttribute("href"));
    }
  };

  it("draws only its own tags and safe links for every string of up to 4 of its characters", () => {
    let n = 0;
    for (const s of strings(MD, 4)) {
      check(s);
      n++;
    }
    expect(n).toBe(54241);
    // 54,241 drawings: 2.7 s on one CI runner and 5.07 s on another, over vitest's 5 s default.
  }, 30_000);

  it("does the same for 3,000 random answers, and for every prefix of them as they stream", () => {
    const r = rng(1);
    for (let i = 0; i < 3000; i++) {
      const text = randomMarkdown(r, 1 + r.int(120));
      check(text);
      // A streaming answer is drawn at every length it reaches: no prefix may throw.
      if (i < 200) for (let j = 0; j <= text.length; j++) parseBlocks(text.slice(0, j));
    }
  });

  it("keeps a code block's text exactly as written", () => {
    const r = rng(2);
    for (let i = 0; i < 500; i++) {
      const body = randomMarkdown(r, r.int(60)).replace(/```/g, "''");
      const box = document.createElement("div");
      box.append(...markdown(document, "```\n" + body + "\n```"));
      expect(box.querySelector("pre code")?.textContent).toBe(body);
    }
  });
});

describe("the log, drawn a change at a time", () => {
  const think = (text: string, streaming: boolean): Item => ({ k: "think", text, seconds: streaming ? null : 2, streaming });
  const answer = (text: string, streaming: boolean): Item => ({ k: "answer", text, streaming });
  const user = (text: string): Item => ({ k: "user", text, images: 0 });
  const tools = (n: number, running: boolean): Item => ({ k: "tools", calls: Array.from({ length: n }, (_, i) => ({ name: `t${i}`, detail: "d", failed: false, running: running && i === n - 1, ms: 5, exitCode: null })), running, failure: null });

  /** A thread as notices change it: items added, the last one grown, ended, or a few taken back (a rewind). */
  function* histories(seed: number, steps: number): Generator<Item[]> {
    const r = rng(seed);
    let list: Item[] = [];
    for (let s = 0; s < steps; s++) {
      const last = list.at(-1);
      const roll = r.int(10);
      if (roll < 4 || !last) list = [...list, r.pick([user(`u${s}`), answer(`a${s}`, true), think(`t${s}`, true), tools(1 + r.int(3), r.next() < 0.5)])];
      else if (roll < 8 && (last.k === "answer" || last.k === "think") && last.streaming) list = [...list.slice(0, -1), last.k === "answer" ? answer(last.text + ` **w${s}**`, true) : think(last.text + ` w${s}`, true)];
      else if (roll < 9 && (last.k === "answer" || last.k === "think")) list = [...list.slice(0, -1), last.k === "answer" ? answer(last.text, false) : think(last.text, false)];
      else list = list.slice(0, Math.max(0, list.length - 1 - r.int(3)));
      yield list;
    }
  }

  // Each notice reuses what was drawn (render.ts): what shows must be what a fresh draw shows.
  // 2,400 histories drawn change by change: about 2 s on a Mac, over 5 s (vitest's default) on a
  // busy CI runner (2026-12-09), so it gets room.
  it("shows after every change what drawing the thread from nothing shows", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const view = new ItemsView(document);
      for (const list of histories(seed, 60)) {
        view.update(list);
        expect(shape(view.root)).toEqual(shape(new ItemsView(document).update(list)));
      }
    }
  }, 30_000);

  // An open Thinking or tool run snapped shut on the next token (fixed in 0684ef28).
  it("keeps what the person opened open while the thread changes after it", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const view = new ItemsView(document);
      let opened: Element | undefined;
      for (const list of histories(seed, 60)) {
        view.update(list);
        if (opened?.isConnected) expect((opened as HTMLDetailsElement).open).toBe(true);
        const details = view.root.querySelector("details:not([open])");
        if (!opened?.isConnected && details) {
          (details as HTMLDetailsElement).open = true;
          opened = details;
        }
      }
    }
  });

  // A long thread opens on its latest items (render.ts TAIL): every item is either drawn or counted as hidden, in order.
  it("draws the latest items in order and counts the rest, at every step up", () => {
    const r = rng(7);
    for (let i = 0; i < 30; i++) {
      const n = r.int(ItemsView.TAIL * 3);
      const list = Array.from({ length: n }, (_, j) => user(`m${j}`));
      const view = new ItemsView(document);
      view.update(list);
      for (let step = 0; step < 4; step++) {
        const drawn = [...view.root.querySelectorAll(".ubub")].map((e) => e.textContent);
        expect(drawn.length + view.hidden).toBe(n);
        expect(drawn).toEqual(list.slice(view.hidden).map((x) => (x as { text: string }).text));
        if (r.next() < 0.5) view.earlier();
        else view.all();
      }
    }
  });

  it("puts children in the order asked, whatever was there", () => {
    const r = rng(3);
    const pool = Array.from({ length: 12 }, (_, i) => Object.assign(document.createElement("i"), { textContent: String(i) }));
    const parent = document.createElement("div");
    for (let i = 0; i < 2000; i++) {
      const want = pool.filter(() => r.next() < 0.5).sort(() => r.next() - 0.5);
      setChildren(parent, want);
      expect([...parent.children]).toEqual(want);
    }
  });
});

describe("find, counted a change at a time", () => {
  // refreshIn searches only what a frame drew again: it must find what a full search finds.
  it("finds after each streamed frame what searching the whole log finds", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const r = rng(seed);
      const pane = document.createElement("div");
      const log = document.createElement("div");
      pane.append(log);
      const view = new ItemsView(document);
      log.append(view.root);
      const bar = new FindBar(document, pane, log);
      let list: Item[] = Array.from({ length: 1 + r.int(20) }, (_, i) => ({ k: "answer", text: r.pick(["the cat", "a dog", "the end", "x"]) + i, streaming: false }) as Item);
      view.update(list);
      bar.open();
      const input = pane.querySelector<HTMLInputElement>(".find input")!;
      input.value = "the";
      input.dispatchEvent(new Event("input"));
      for (let s = 0; s < 40; s++) {
        const last = list.at(-1)!;
        if (r.next() < 0.7 && last.k === "answer") list = [...list.slice(0, -1), { ...last, text: last.text + r.pick([" the", "t", "he ", " x", "\n- the"]), streaming: true }];
        else list = [...list, { k: "answer", text: r.pick(["the", "nothing", "then the"]), streaming: true }];
        view.update(list);
        bar.refreshIn(view.changed);
        const count = pane.querySelector(".find .count")!.textContent!;
        const total = findIn(log, "the").length;
        expect(count === "No results" ? 0 : Number(count.split("/")[1])).toBe(total);
      }
      bar.close();
    }
  });
});

describe("a thread's blocks from notices", () => {
  // Streamed deltas grow the block they name and nothing else, in any order of other threads' notices.
  it("grows the streamed block to its deltas joined, and leaves the rest", () => {
    const r = rng(5);
    for (let i = 0; i < 300; i++) {
      let view = applyBlocks(emptyView("t"), { kind: "blocks", thread: "t", from: 0, blocks: [{ kind: "user", text: "q", images: [] }, { kind: "text", text: "", streaming: true }], run_cost: 0 });
      const before = view.blocks[0];
      let want = "";
      for (let j = 0; j < 1 + r.int(30); j++) {
        const append = r.pick(["a", " ", "**", "\n", ""]);
        const other = r.next() < 0.3;
        view = applyText(view, { kind: "text", thread: other ? "u" : "t", index: 1, append });
        if (!other) want += append;
      }
      expect(view.blocks[0]).toBe(before);
      expect((view.blocks[1] as { text: string }).text).toBe(want);
    }
  });

  it("gives the same blocks for the same notice sent twice", () => {
    const notice = { kind: "blocks" as const, thread: "t", from: 1, blocks: [{ kind: "text" as const, text: "b", streaming: false }], run_cost: 0 };
    const once = applyBlocks(applyBlocks(emptyView("t"), { ...notice, from: 0 }), notice);
    expect(applyBlocks(once, notice).blocks).toEqual(once.blocks);
  });
});
