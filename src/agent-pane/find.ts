// Find in the open thread (⌘F): every place the text shows in the log, a count, and next and
// previous. The matches are painted with the CSS highlight API, which marks ranges without
// changing the log's nodes, so the log goes on redrawing under it as the thread streams.
import { button, el } from "../dom/el.js";

/** One match: a stretch of one text node. */
export interface Hit {
  node: Text;
  start: number;
  end: number;
}

const BAR = "find";

function textHits(node: Text, needle: string): Hit[] {
  if (!needle) return [];
  const hits: Hit[] = [];
  const text = node.data.toLowerCase();
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    hits.push({ node, start: at, end: at + needle.length });
  }
  return hits;
}

/** Every match of `query` in `root`'s text, any letter case, in reading order; the bar's own text is left out. */
export function findIn(root: HTMLElement, query: string): Hit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: Hit[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      for (const hit of textHits(node as Text, needle)) hits.push(hit);
      return;
    }
    if (node.nodeType !== 1 || (node as HTMLElement).classList.contains(BAR)) return;
    node.childNodes.forEach(walk);
  };
  walk(root);
  return hits;
}

/** The match after (or before) `at` of `count`, around the ends. */
export const step = (at: number, count: number, delta: 1 | -1): number => (count === 0 ? 0 : (at + delta + count) % count);

/** The names workbench.css paints: every match, and the one the bar is on. */
export const HIGHLIGHT_ALL = "cedian-find";
export const HIGHLIGHT_CURRENT = "cedian-find-current";

type HighlightWindow = Window & { CSS?: { highlights?: HighlightRegistry }; Highlight?: typeof Highlight };

/** The floating bar over the log's top: the query, `2/7`, previous, next, close. */
export class FindBar {
  private bar?: HTMLElement;
  private input?: HTMLInputElement;
  private count?: HTMLElement;
  private hits: Hit[] = [];
  private at = 0;
  private all?: Highlight;
  private current?: Highlight;
  private ranges = new WeakMap<Hit, Range>();

  constructor(
    private readonly doc: Document,
    private readonly pane: HTMLElement,
    private readonly log: HTMLElement,
    private readonly closed: () => void = () => {},
    /** Before a search: draws what the log left out (a long thread's earlier items). */
    private readonly widen: () => void = () => {},
  ) {}

  get isOpen(): boolean {
    return this.bar !== undefined;
  }

  /** Opens the bar, or goes back to it with its text selected. */
  open(): void {
    if (!this.bar) {
      const d = this.doc;
      this.bar = el(d, "div", BAR);
      this.bar.setAttribute("role", "search");
      this.input = el(d, "input", "query");
      this.input.type = "text";
      this.input.placeholder = "Find in thread";
      this.input.setAttribute("aria-label", "Find in thread");
      this.count = el(d, "span", "count small");
      this.count.setAttribute("aria-live", "polite");
      const prev = button(d, "↑", () => this.move(-1), "btn small");
      prev.setAttribute("aria-label", "Previous match");
      const next = button(d, "↓", () => this.move(1), "btn small");
      next.setAttribute("aria-label", "Next match");
      const close = button(d, "×", () => this.close(), "btn small");
      close.setAttribute("aria-label", "Close find");
      this.bar.append(this.input, this.count, prev, next, close);
      this.input.addEventListener("input", () => this.search(true));
      this.input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          this.move(e.shiftKey ? -1 : 1);
        } else if (e.key === "Escape") {
          e.preventDefault();
          this.close();
        }
      });
      this.pane.append(this.bar);
    }
    this.input!.focus();
    this.input!.select();
  }

  close(restoreFocus = true): void {
    if (!this.bar) return;
    this.bar.remove();
    this.bar = this.input = this.count = undefined;
    this.hits = [];
    this.clearHighlights();
    if (restoreFocus) this.closed();
  }

  /** The log was redrawn: count again, and stay on the match the bar was on. */
  refresh(): void {
    if (this.bar) this.search(false);
  }

  /**
   * Only `changed` was drawn again (a streamed answer grows once a frame): the matches elsewhere,
   * their highlights and the place the bar is on stay; only those elements are searched again.
   * Counting the whole of a long thread again each frame took 100 ms a frame with the bar open.
   */
  refreshIn(changed: readonly Element[]): void {
    if (!this.bar || !this.input!.value.trim() || changed.length === 0) return;
    const kept: Hit[] = [];
    for (const hit of this.hits) {
      if (this.log.contains(hit.node) && !changed.some((c) => c.contains(hit.node))) kept.push(hit);
      else {
        const range = this.ranges.get(hit);
        if (range) this.all?.delete(range);
      }
    }
    for (const node of changed) {
      const found = findIn(node as HTMLElement, this.input!.value);
      if (found.length === 0) continue;
      // Where they go in reading order: after every kept match that comes before them.
      let lo = 0;
      let hi = kept.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (kept[mid]!.node.compareDocumentPosition(found[0]!.node) & 4 /* FOLLOWING */) lo = mid + 1;
        else hi = mid;
      }
      kept.splice(lo, 0, ...found);
      if (this.all) for (const hit of found) this.all.add(this.range(hit));
    }
    this.hits = kept;
    this.at = Math.min(this.at, Math.max(0, this.hits.length - 1));
    this.show(false);
  }

  private search(fromStart: boolean): void {
    if (this.input!.value.trim()) this.widen();
    this.hits = findIn(this.log, this.input!.value);
    this.at = fromStart ? 0 : Math.min(this.at, Math.max(0, this.hits.length - 1));
    this.clearHighlights();
    const view = this.doc.defaultView as HighlightWindow | null;
    if (view?.Highlight && view.CSS?.highlights) {
      this.all = new view.Highlight();
      for (const hit of this.hits) this.all.add(this.range(hit));
      view.CSS.highlights.set(HIGHLIGHT_ALL, this.all);
    }
    this.show(fromStart);
  }

  private move(delta: 1 | -1): void {
    this.at = step(this.at, this.hits.length, delta);
    this.show(true);
  }

  private show(reveal: boolean): void {
    const typed = this.input!.value.trim() !== "";
    const count = this.hits.length ? `${this.at + 1}/${this.hits.length}` : typed ? "No results" : "";
    if (count !== this.count!.textContent) this.count!.textContent = count;
    const hit = this.hits[this.at];
    this.paintCurrent(hit);
    if (reveal && hit) {
      const target = hit.node.parentElement;
      for (let ancestor = target; ancestor && ancestor !== this.log; ancestor = ancestor.parentElement) {
        if (ancestor.tagName === "DETAILS") (ancestor as HTMLDetailsElement).open = true;
      }
      target?.scrollIntoView?.({ block: "center" });
    }
  }

  private range(hit: Hit): Range {
    const range = this.doc.createRange();
    range.setStart(hit.node, hit.start);
    range.setEnd(hit.node, hit.end);
    this.ranges.set(hit, range);
    return range;
  }

  private paintCurrent(hit?: Hit): void {
    const view = this.doc.defaultView as HighlightWindow | null;
    const highlights = view?.CSS?.highlights;
    if (!highlights || !view?.Highlight) return;
    const range = hit && (this.ranges.get(hit) ?? this.range(hit));
    const active = highlights.get(HIGHLIGHT_CURRENT);
    if (active === this.current && range && this.current?.has(range)) return;
    if (active === this.current) highlights.delete(HIGHLIGHT_CURRENT);
    this.current = range && new view.Highlight(range);
    if (this.current) {
      this.current.priority = 1;
      highlights.set(HIGHLIGHT_CURRENT, this.current);
    }
  }

  private clearHighlights(): void {
    const highlights = (this.doc.defaultView as HighlightWindow | null)?.CSS?.highlights;
    if (highlights?.get(HIGHLIGHT_ALL) === this.all) highlights?.delete(HIGHLIGHT_ALL);
    if (highlights?.get(HIGHLIGHT_CURRENT) === this.current) highlights?.delete(HIGHLIGHT_CURRENT);
    this.all = this.current = undefined;
    this.ranges = new WeakMap();
  }
}
