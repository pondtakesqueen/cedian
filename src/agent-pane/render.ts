// Draws the agent pane's items as DOM, with the prototype's class names, into any Document
// (the workbench's, or a test's). Text always goes in as text, never as HTML; an answer's
// Markdown is drawn as elements (markdown.ts).
import type { Item, ToolRow } from "./items.js";
import { anchorOf } from "./stick.js";
import { markdown } from "./markdown.js";
import { workedFor } from "./work.js";
import { explainFailure } from "./failure.js";

export function renderItems(doc: Document, items: Item[]): HTMLElement {
  return new ItemsView(doc).update(items);
}

/**
 * The drawn items of one log, kept between draws: an item drawn the same as last time keeps its
 * element (and a `details` the person opened stays open), so a notice that adds a block costs
 * one element, not the whole thread (10k blocks took 209 ms to draw again on the owner's Mac).
 * Items are compared field by field, not as JSON: unchanged blocks keep their strings, so the
 * check costs next to nothing per item where turning 10k items to JSON took 12 ms a draw. A
 * streaming answer or thinking grows in its own element, and a run of tools or a thinking the
 * person opened stays open as it changes.
 */
/** Items to a history batch (see `update`). */
const BATCH = 64;

export interface ReadingPlace {
  index: number;
  item: Item;
  childPath: number[];
  offset: number;
  itemOffset: number;
}

export class ItemsView {
  /** How many of the latest items a thread opens with, and how many more each step up draws. */
  static readonly TAIL = 200;
  readonly root: HTMLElement;
  private readonly col: HTMLElement;
  /** By the item's place in the thread; the items above the drawn ones are not drawn. */
  private drawn: ({ item: Item; node: HTMLElement } | undefined)[] = [];
  private items: Item[] = [];
  /** How many of the latest items are drawn: a long thread opens on its end, not all of it. */
  private shown = ItemsView.TAIL;
  private readonly more: HTMLElement;
  private batches = new Map<number, HTMLElement>();
  /** The items' elements the last update drew or changed; the rest were left as they were. */
  changed: HTMLElement[] = [];

  constructor(private readonly doc: Document) {
    this.col = el(doc, "div", "col");
    this.root = el(doc, "div", "conv");
    this.root.append(this.col);
    this.more = el(doc, "button", "btn small earlier");
    (this.more as HTMLButtonElement).type = "button";
    this.more.addEventListener("click", () => this.earlier());
  }

  /** Items above the drawn ones. */
  get hidden(): number {
    return Math.max(0, this.items.length - this.shown);
  }

  update(items: Item[]): HTMLElement {
    this.items = items;
    const start = this.hidden;
    const changed: HTMLElement[] = [];
    const next = items.map((item, i) => {
      if (i < start) return undefined;
      const old = this.drawn[i];
      if (old && same(old.item, item)) return old;
      if (old && grow(this.doc, old.node, old.item, item)) {
        changed.push(old.node);
        return { item, node: labelled(old.node, item) };
      }
      const node = labelled(renderItem(this.doc, item), item);
      changed.push(node);
      // The same run of tools at the same place, redrawn: open if the person had it open.
      if (old && old.item.k === item.k && old.node instanceof this.doc.defaultView!.HTMLDetailsElement && (old.node as HTMLDetailsElement).open) node.setAttribute("open", "");
      return { item, node };
    });
    const nodes: HTMLElement[] = [];
    if (start > 0) {
      this.more.textContent = `Show ${Math.min(start, ItemsView.TAIL)} earlier of ${start}`;
      nodes.push(this.more);
    }
    // Every item but the last sits in a batch of BATCH by its place in the thread, each laid out
    // on its own (contain: layout), so the streaming last item lays out one batch's worth, not
    // every item drawn (all of a 10k-block thread once find drew it: 50 ms a frame).
    const batches = new Map<number, HTMLElement>();
    const members = new Map<number, HTMLElement[]>();
    for (let i = start; i < next.length - 1; i++) {
      const b = Math.floor(i / BATCH);
      if (!members.has(b)) members.set(b, []);
      members.get(b)!.push(next[i]!.node);
    }
    const newest = Math.max(-1, ...members.keys());
    for (const [b, kids] of members) {
      const batch = this.batches.get(b) ?? el(this.doc, "div", "history-batch");
      // The newest batch is the one items move into as the thread goes on (the answer, once the
      // receipt comes after it): it stays laid out, or for a frame it kept its remembered small
      // size, the log shrank and its scroll fell to the top (UI review 2026-12-03).
      batch.classList.toggle("recent", b === newest);
      setChildren(batch, kids);
      batches.set(b, batch);
      nodes.push(batch);
    }
    this.batches = batches;
    if (next.length > start) nodes.push(next[next.length - 1]!.node);
    setChildren(this.col, nodes);
    this.drawn = next;
    this.changed = changed;
    return this.root;
  }

  readingPlace(log: HTMLElement): ReadingPlace | undefined {
    const anchor = anchorOf(log);
    if (!anchor) return undefined;
    const index = this.drawn.findIndex((row) => row?.node.contains(anchor));
    const row = this.drawn[index];
    if (!row) return undefined;
    const childPath: number[] = [];
    for (let child = anchor; child !== row.node; child = child.parentElement!) {
      childPath.unshift(Array.prototype.indexOf.call(child.parentElement!.children, child));
    }
    const edge = log.getBoundingClientRect().top;
    return { index, item: row.item, childPath, offset: anchor.getBoundingClientRect().top - edge, itemOffset: row.node.getBoundingClientRect().top - edge };
  }

  /** Render the saved item and a page of context above it as well as the newer items. */
  showPlace(items: Item[], place: ReadingPlace): number | undefined {
    const matches = (item: Item) => {
      if (item.k === "user" && place.item.k === "user" && item.run && place.item.run) return item.run.id === place.item.run.id;
      return same(item, place.item);
    };
    let index = place.index;
    if (!items[index] || !matches(items[index])) {
      index = items.findIndex(matches);
      if (index < 0) return undefined;
    }
    this.shown = Math.max(this.shown, items.length - Math.max(0, index - ItemsView.TAIL));
    return index;
  }

  restorePlace(log: HTMLElement, place: ReadingPlace, index: number): void {
    const row = this.drawn[index];
    if (!row) return;
    let anchor: Element | undefined = row.node;
    if (same(row.item, place.item)) {
      for (const child of place.childPath) anchor = anchor?.children[child];
    } else anchor = undefined;
    const batch = row.node.parentElement;
    if (batch?.classList.contains("history-batch")) {
      // Bring the batch into view first so content-visibility lays out its actual rows.
      log.scrollTop += batch.getBoundingClientRect().top - log.getBoundingClientRect().top;
    }
    log.scrollTop += (anchor ?? row.node).getBoundingClientRect().top - log.getBoundingClientRect().top
      - (anchor ? place.offset : place.itemOffset);
  }

  showSearchResult(items: Item[], index: number): void {
    this.shown = Math.max(this.shown, items.length - Math.max(0, index - ItemsView.TAIL));
  }

  revealSearchResult(log: HTMLElement, index: number): void {
    const row = this.drawn[index];
    if (!row) return;
    this.root.querySelector("[data-transcript-search-hit]")?.removeAttribute("data-transcript-search-hit");
    row.node.setAttribute("data-transcript-search-hit", "");
    this.restorePlace(log, { index, item: row.item, childPath: [], offset: 16, itemOffset: 16 }, index);
  }

  /** Draws the next step of earlier items, keeping what is on screen where it was; false when all are drawn. */
  earlier(): boolean {
    if (this.hidden === 0) return false;
    this.shown += ItemsView.TAIL;
    this.keepPlace(() => this.update(this.items));
    return true;
  }

  /** Draws every item (find searches what is drawn); false when all were drawn already. */
  all(): boolean {
    if (this.hidden === 0) return false;
    this.shown = Number.POSITIVE_INFINITY;
    this.keepPlace(() => this.update(this.items));
    return true;
  }

  /** Runs `draw`, then scrolls the log by what was added above, so the items on screen stay put. */
  private keepPlace(draw: () => void): void {
    const scroller = this.root.parentElement;
    const height = scroller?.scrollHeight ?? 0;
    const top = scroller?.scrollTop ?? 0;
    draw();
    // Set, not added to: the browser's own scroll anchoring may have moved it already.
    if (scroller) scroller.scrollTop = top + scroller.scrollHeight - height;
  }
}

/** Two items alike in every field; strings an unchanged block kept compare by reference first. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Changes `node` in place from `was` to `item` when it is the same answer or thinking grown; false when it must be drawn again. */
function grow(doc: Document, node: HTMLElement, was: Item, item: Item): boolean {
  if (was.k === "answer" && item.k === "answer") {
    node.className = item.streaming ? "ans streaming" : "ans";
    if (was.text !== item.text) node.replaceChildren(...markdown(doc, item.text));
    return true;
  }
  if (was.k === "think" && item.k === "think") {
    const summary = node.querySelector(":scope > summary");
    const body = node.querySelector(":scope > .thinkbody");
    if (!summary || !body) return false;
    summary.textContent = thinkLabel(item);
    if (was.text !== item.text) body.textContent = item.text;
    return true;
  }
  return false;
}

const thinkLabel = (item: Extract<Item, { k: "think" }>): string =>
  item.streaming ? "Thinking…" : item.seconds === null ? "Thought" : `Thought for ${item.seconds}s`;

/** Makes `parent`'s children `nodes`, moving only the ones not already in place. */
export function setChildren(parent: HTMLElement, nodes: Node[]): void {
  nodes.forEach((node, i) => {
    const at = parent.childNodes[i];
    if (at !== node) parent.insertBefore(node, at ?? null);
  });
  while (parent.childNodes.length > nodes.length) parent.lastChild!.remove();
}

function renderItem(doc: Document, item: Item): HTMLElement {
  switch (item.k) {
    case "divider":
      return el(doc, "div", "sdiv", item.text);
    case "user": {
      const bubble = el(doc, "div", "ubub", item.text);
      if (item.images > 0) bubble.append(el(doc, "span", "small", ` · ${item.images} ${item.images === 1 ? "image" : "images"}`));
      if (!item.run) return bubble;
      // A message that started a run: Edit (a new thread from just before it, sent again
      // changed) and Rewind (this thread back to just before it). The pane takes the clicks.
      const msg = el(doc, "div", "umsg");
      msg.dataset.run = String(item.run.n);
      const acts = el(doc, "div", "uacts");
      acts.append(userAct(doc, "edit", "Edit", "Edit and resend from here, as a new thread"), userAct(doc, "rewind", "Rewind", "Rewind this thread to before this message: the conversation and the files"));
      msg.append(bubble, acts);
      return msg;
    }
    case "work": {
      // Closed: a run's work is one line over its answer; opened, the run as "All tools" draws it.
      const box = el(doc, "details", item.failed ? "work bad" : "work");
      const line = el(doc, "summary", "wline");
      line.append(el(doc, "span", "", workedFor(item.ms)));
      if (item.failed) line.append(el(doc, "span", "side", `${item.failed} failed`));
      const body = el(doc, "div", "wbody");
      body.append(...item.items.map((inner) => labelled(renderItem(doc, inner), inner)));
      box.append(line, body);
      return box;
    }
    case "think": {
      const think = el(doc, "details", "think");
      think.append(el(doc, "summary", "", thinkLabel(item)), el(doc, "div", "thinkbody", item.text));
      return think;
    }
    case "answer": {
      const ans = el(doc, "div", item.streaming ? "ans streaming" : "ans");
      ans.append(...markdown(doc, item.text));
      return ans;
    }
    case "tools": {
      const names = new Map<string, number>();
      for (const call of item.calls) names.set(call.name, (names.get(call.name) ?? 0) + 1);
      const summary = [...names].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ");
      const failed = item.calls.filter((c) => c.failed).length;
      const box = el(doc, "details", item.failure ? "tools fail" : "tools");
      // A failed run of tools opens by itself, as the prototype's does.
      if (item.failure) box.setAttribute("open", "");
      const line = el(doc, "summary", "tline");
      // Marks are masks on their own span, not SVG: a 10k-block thread draws one element per mark.
      line.append(el(doc, "span", item.running ? "ic run mk mk-spinner" : failed ? "ic bad mk mk-close" : "ic ok mk mk-check"), el(doc, "span", "ell", `${item.calls.length} ${item.calls.length === 1 ? "tool" : "tools"} · ${summary}`));
      const total = item.calls.reduce((sum, c) => sum + (c.ms ?? 0), 0);
      const side = item.running ? "running" : failed ? `${failed} failed` : total > 0 ? duration(total) : "";
      if (side) line.append(el(doc, "span", "side m", side));
      const list = el(doc, "div", "tlist");
      for (const call of item.calls) {
        const row = el(doc, "div", call.failed ? "ti bad" : call.running ? "ti run" : "ti");
        row.append(el(doc, "span", `st mk mk-${call.failed ? "close" : call.running ? "spinner" : "check"}`), el(doc, "span", "m n", call.name), el(doc, "span", "m ell", call.detail));
        const k = callSide(call);
        if (k) row.append(el(doc, "span", "m k", k));
        list.append(row);
      }
      if (item.failure) list.append(el(doc, "div", "fail-out m", item.failure));
      if (item.approve) {
        // The pane handles the click (pane.ts): it adds the app to desktop.computer.apps.
        const allow = el(doc, "button", "btn small allow-app");
        (allow as HTMLButtonElement).type = "button";
        allow.dataset.approveApp = item.approve;
        allow.textContent = `Allow ${item.approve} for computer use`;
        list.append(allow);
      }
      box.append(line, list);
      return box;
    }
    case "receipt": {
      const stats = el(doc, "div", "stats m num", meta(item));
      const verdict = verdictLine(item.verdict);
      if (item.subtype === "success" && item.changed === null && !item.verified && !item.checks.length && !verdict) {
        const disclosure = el(doc, "details", "receipt unv no-changes");
        disclosure.append(el(doc, "summary", "", "No changes"), stats);
        return disclosure;
      }
      if (item.failure) return failureCard(doc, item, item.failure, stats);
      const card = el(doc, "div", item.verified ? "receipt" : "receipt unv");
      // The verdict gets its own line after the badge; the stats go under it, so a narrow pane
      // wraps neither (the stats once squeezed to a word a line, seen on the Mac at 419 px).
      const head = el(doc, "div", "row rhead");
      const mark = item.verified ? el(doc, "span", "vbadge", "verified") : el(doc, "span", "ubadge", badge(item));
      const why = badgeTitle(item);
      if (why) mark.title = why;
      head.append(mark);
      if (verdict) head.append(el(doc, "span", "verdict ell", verdict));
      card.append(head, stats);
      if (item.checks.length) {
        const checks = el(doc, "div", "checks");
        for (const check of item.checks) {
          const ok = check.exitCode === 0;
          const row = el(doc, "div", ok ? "row check" : "row check bad");
          row.append(el(doc, "span", ok ? "st ok mk mk-check" : "st bad mk mk-close"), el(doc, "span", "m ell", check.command), el(doc, "span", "small m", `exit ${check.exitCode}`));
          checks.append(row);
        }
        card.append(checks);
      }
      return card;
    }
  }
}

/**
 * What a screen reader announces before an item's own text (spec §9 Accessibility: VoiceOver
 * labels for blocks): who said it, or what it is and how it went. The text itself is read as is.
 */
export function itemLabel(item: Item): string {
  switch (item.k) {
    case "divider":
      return `New session: ${item.text}`;
    case "user":
      return item.images > 0 ? `You, with ${item.images} ${item.images === 1 ? "image" : "images"}` : "You";
    case "work":
      return `${workedFor(item.ms)}${item.failed ? `, ${item.failed} failed` : ""}`;
    case "think":
      return item.streaming ? "cedia is thinking" : "cedia's thinking";
    case "answer":
      return item.streaming ? "cedia is answering" : "cedia";
    case "tools": {
      const failed = item.calls.filter((c) => c.failed).length;
      const state = item.running ? ", running" : failed ? `, ${failed} failed` : "";
      return `${item.calls.length} tool ${item.calls.length === 1 ? "call" : "calls"}${state}`;
    }
    case "receipt":
      if (item.failure) return `Run failed: ${explainFailure(item.failure, item.verdict).title}`;
      return `Run ended: ${item.verified ? "verified" : badge(item)}`;
  }
}

/** Each item is a labelled group, and one still streaming says it is busy. */
function labelled(node: HTMLElement, item: Item): HTMLElement {
  node.setAttribute("role", "group");
  node.setAttribute("aria-label", itemLabel(item));
  if ("streaming" in item && item.streaming) node.setAttribute("aria-busy", "true");
  else node.removeAttribute("aria-busy");
  return node;
}

/**
 * A run that ended in error: what happened in a sentence, the one thing to do as a button
 * (`data-fail-act`, which the pane acts on), and the provider's own words under Details.
 */
function failureCard(doc: Document, item: Extract<Item, { k: "receipt" }>, failure: NonNullable<Extract<Item, { k: "receipt" }>["failure"]>, stats: HTMLElement): HTMLElement {
  const f = explainFailure(failure, item.verdict);
  const card = el(doc, "div", "receipt unv failed");
  const head = el(doc, "div", "row rhead");
  head.append(el(doc, "span", "ubadge bad", f.title), el(doc, "span", "verdict", f.sentence));
  card.append(head);
  if (f.action) {
    const act = el(doc, "button", "btn", f.action.label) as HTMLButtonElement;
    act.type = "button";
    act.dataset.failAct = f.action.act;
    const row = el(doc, "div", "row fail-acts");
    row.append(act);
    card.append(row);
  }
  if (f.detail) {
    const details = el(doc, "details", "fail-detail small");
    details.append(el(doc, "summary", "", "Details"), el(doc, "div", "m", f.detail));
    card.append(details);
  }
  card.append(stats);
  return card;
}

/** Why a receipt is not verified: how the run ended, or what its evidence left open. */
function badge(item: Extract<Item, { k: "receipt" }>): string {
  if (item.subtype !== "success") return item.subtype.replace(/^error_/, "").replace(/_/g, " ");
  // No evidence: the run changed no file and ran no check, so there is nothing to verify.
  if (item.changed === null) return "no changes";
  return item.unverified ? `unverified ${item.unverified}` : "unverified";
}

/** What the badge means, on hover. */
function badgeTitle(item: Extract<Item, { k: "receipt" }>): string {
  if (item.verified) return "Every changed file is covered by a check that passed";
  if (item.subtype !== "success") return "";
  if (item.changed === null) return "This run changed no file and ran no check";
  return "Files changed with no check covering them, or checks that flagged something; open the review to see them";
}

/** A call's own note: its exit code when it failed with one, else how long it took. */
function callSide(call: ToolRow): string {
  if (call.failed && call.exitCode !== null && call.exitCode !== 0) return `exit ${call.exitCode}`;
  if (call.failed) return "";
  return call.ms !== null && call.ms > 0 ? duration(call.ms) : "";
}

/** 40ms, 1.2s, 2m 5s. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function meta(item: Extract<Item, { k: "receipt" }>): string {
  const parts = [`${item.turns} ${item.turns === 1 ? "turn" : "turns"}`];
  if (item.seconds !== null) parts.push(`${item.seconds}s`);
  parts.push(`$${item.costUsd.toFixed(2)}`);
  return parts.join(" · ");
}

function userAct(doc: Document, act: string, label: string, title: string): HTMLElement {
  const b = el(doc, "button", "uact", label) as HTMLButtonElement;
  b.type = "button";
  b.dataset.act = act;
  b.title = title;
  return b;
}

function el(doc: Document, tag: string, cls: string, text?: string): HTMLElement {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The receipt's verdict: the first line of the run's final text that says something. */
export function verdictLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
  return line.replace(/^#+\s*/, "");
}
