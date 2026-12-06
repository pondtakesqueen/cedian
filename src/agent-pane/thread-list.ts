// The Threads list (the prototype's left column, laid out as Synara's sidebar,
// github.com/Emanuele-web04/synara, MIT): a new thread and the project chat on top, then what needs
// the person and what is at work, then the finished threads by day (Today, Yesterday, Earlier),
// each row with a second line for its PR and worktree. It opens a thread in the agent in the
// middle; the agent says which one shows, and the list marks it.
import { button, el, type Wire } from "../dom/el.js";
import { icon } from "./icons.js";
import type { Notice, Request, ThreadInfo } from "../protocol/wire.js";
import { todoCard } from "./cards.js";
import { COORDINATOR, coordinatorThread } from "./project-chat.js";
import { setChildren } from "./render.js";
import { isBusy, newestFirst } from "./status.js";

export type ThreadGroup = "needs" | "working" | "done";
/** A section: the two that need looking at, then the finished threads by the day they ended. */
export type ThreadSectionId = "needs" | "working" | "today" | "yesterday" | "earlier";

export interface ThreadRow {
  id: string;
  title: string;
  status: ThreadInfo["status"];
  /** What the row says on its right: `3/5` from its todo list, else why it needs the person. */
  note?: string;
  /** Its second line: the PR it follows and the worktree it ran in, when it has either. */
  meta?: string;
}

export interface ThreadSection {
  group: ThreadSectionId;
  label: string;
  rows: ThreadRow[];
}

const LABEL: Record<ThreadSectionId, string> = { needs: "Needs you", working: "Working", today: "Today", yesterday: "Yesterday", earlier: "Earlier" };
const DAY = 86_400_000;

/** The day a finished thread falls in, by local midnight: today, yesterday or before. */
export function dayOf(updatedAt: string | undefined, now: number): "today" | "yesterday" | "earlier" {
  const at = updatedAt ? Date.parse(updatedAt) : NaN;
  if (Number.isNaN(at)) return "earlier";
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (at >= midnight.getTime()) return "today";
  return at >= midnight.getTime() - DAY ? "yesterday" : "earlier";
}

/** The row's second line: `#128 · fix-export` from its PR and worktree folder. */
function metaOf(t: ThreadInfo, project: string | undefined): string | undefined {
  const tree = t.cwd && t.cwd !== project ? t.cwd.split("/").filter(Boolean).pop() : undefined;
  const parts = [t.pr ? `#${t.pr.number}` : undefined, tree].filter((p): p is string => !!p);
  return parts.length ? parts.join(" · ") : undefined;
}
const STATUS: Record<ThreadInfo["status"], string> = {
  asking: "Waiting", failed: "Failed", interrupted: "Interrupted",
  queued: "Queued", working: "Working", stopped: "Stopped", done: "Done",
};
const ATTENTION: Partial<Record<ThreadInfo["status"], string>> = {
  asking: STATUS.asking, failed: STATUS.failed, interrupted: STATUS.interrupted,
};

/** Which section a thread is in: waiting on the person, at work, or finished. */
export function groupOf(t: ThreadInfo): ThreadGroup {
  if (t.needs_you || t.status === "asking" || t.status === "failed" || t.status === "interrupted") return "needs";
  if (isBusy(t.status)) return "working";
  return "done";
}

/**
 * The sections: needs you, working, then the finished threads today, yesterday and earlier, each
 * newest first, empty ones left out. The coordinator's thread is the project chat, not a row;
 * archived threads and sub-threads stay out. `query` keeps the rows whose title or task holds it,
 * any case. `project` is the project's folder, so a thread in a worktree names that worktree.
 */
export function threadSections(threads: ThreadInfo[], query = "", now = Date.now(), project?: string): ThreadSection[] {
  const coordinator = coordinatorThread(threads)?.id;
  const q = query.trim().toLowerCase();
  const shown = threads
    .filter((t) => !t.archived && !t.parent && t.id !== coordinator && t.profile !== COORDINATOR)
    .filter((t) => !q || `${t.title} ${t.task}`.toLowerCase().includes(q))
    .sort(newestFirst);
  const sectionOf = (t: ThreadInfo): ThreadSectionId => {
    const group = groupOf(t);
    return group === "done" ? dayOf(t.updated_at, now) : group;
  };
  const ids: ThreadSectionId[] = ["needs", "working", "today", "yesterday", "earlier"];
  return ids
    .map((group) => ({
      group,
      label: LABEL[group],
      rows: shown.filter((t) => sectionOf(t) === group).map((t): ThreadRow => {
        const progress = todoCard(t)?.progress ?? (group === "working" ? STATUS[t.status] : undefined);
        const note = ATTENTION[t.status] ?? (t.needs_you ? "Needs you" : progress);
        const meta = metaOf(t, project);
        return { id: t.id, title: t.title || t.task, status: t.status, ...(note ? { note } : {}), ...(meta ? { meta } : {}) };
      }),
    }))
    .filter((s) => s.rows.length > 0);
}

/** What the list needs from the window: where a pick goes, and which thread shows now. */
export interface ThreadListHost {
  cwd: string;
  open(thread: string): void;
  newThread(): void;
  projectChat(): void;
  /** The thread the agent in the middle shows, to mark it. */
  current(): string | undefined;
}

interface RowView {
  button: HTMLButtonElement;
  dot: HTMLElement;
  title: HTMLElement;
  note: HTMLElement;
  meta: HTMLElement;
}

interface SectionView {
  element: HTMLElement;
  heading: HTMLElement;
  count: HTMLElement;
}

export class ThreadList {
  readonly root: HTMLElement;
  private threads: ThreadInfo[] = [];
  private readonly search: HTMLInputElement;
  private readonly body: HTMLElement;
  private readonly off: () => void;
  private shown?: string;
  private readonly rows = new Map<string, RowView>();
  private readonly groups = new Map<ThreadSectionId, SectionView>();

  constructor(private readonly doc: Document, wire: Wire<Request, Notice>, private readonly host: ThreadListHost) {
    this.root = el(doc, "div", "cedian-thread-list");
    this.search = el(doc, "input", "search");
    this.search.type = "search";
    this.search.placeholder = "Search threads";
    this.search.setAttribute("aria-label", "Search threads");
    this.search.addEventListener("input", () => this.render());
    this.search.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const first = threadSections(this.threads, this.search.value, Date.now(), host.cwd)[0]?.rows[0];
        if (first) host.open(first.id);
      }
    });
    const top = el(doc, "div", "top");
    const fresh = button(doc, "", () => host.newThread(), "row-btn new");
    fresh.append(icon(doc, "plus"), el(doc, "span", "", "New thread"));
    const chat = button(doc, "", () => host.projectChat(), "row-btn chat");
    chat.append(icon(doc, "chat"), el(doc, "span", "", "Project chat"));
    top.append(fresh, chat, this.search);
    this.body = el(doc, "div", "sections");
    this.root.append(top, this.body);
    this.off = wire.onAny((n) => {
      if (n.kind === "threads" && n.cwd === host.cwd) {
        this.threads = n.threads;
        this.render();
      } else if (host.current() !== this.shown) this.render();
    });
    wire.request({ op: "threads", cwd: host.cwd });
    this.render();
  }

  /** Marks the thread the agent shows now; the window calls it when that may have changed. */
  refresh(): void {
    if (this.host.current() !== this.shown) this.render();
  }

  dispose(): void {
    this.off();
    this.root.remove();
  }

  /** What the list drew last, so the same list is not drawn again. */
  private drawn = "";

  private row(row: ThreadRow): HTMLButtonElement {
    const d = this.doc;
    let view = this.rows.get(row.id);
    if (!view) {
      const element = button(d, "", () => this.host.open(row.id));
      const line = el(d, "span", "line");
      const dot = el(d, "span", "dot");
      const title = el(d, "span", "title");
      const note = el(d, "span", "note");
      const meta = el(d, "span", "meta");
      const arrow = icon(d, "chevronRight");
      arrow.classList.add("open-thread");
      line.append(dot, title, note, arrow);
      element.append(line, meta);
      view = { button: element, dot, title, note, meta };
      this.rows.set(row.id, view);
    }
    const selected = row.id === this.shown;
    view.button.className = `thread-row st-${row.status}${selected ? " on" : ""}`;
    if (selected) view.button.setAttribute("aria-current", "true");
    else view.button.removeAttribute("aria-current");
    view.button.setAttribute("aria-label", [...new Set([row.title, STATUS[row.status], row.note, row.meta])].filter(Boolean).join(", "));
    view.button.title = row.title;
    view.dot.className = `dot st-${row.status}`;
    view.note.className = `note n-${row.status}`;
    for (const [node, text] of [[view.title, row.title], [view.note, row.note ?? ""], [view.meta, row.meta ?? ""]] as const) {
      if (node.textContent !== text) node.textContent = text;
      node.hidden = !text;
    }
    return view.button;
  }

  private section(section: ThreadSection): HTMLElement {
    let view = this.groups.get(section.group);
    if (!view) {
      const d = this.doc;
      const element = el(d, "section", `group g-${section.group}`);
      element.setAttribute("role", "group");
      element.setAttribute("aria-label", section.label);
      const heading = el(d, "div", "group-head");
      const count = el(d, "span", "count");
      heading.append(el(d, "span", "label", section.label));
      if (section.group === "needs" || section.group === "working") heading.append(count);
      view = { element, heading, count };
      this.groups.set(section.group, view);
    }
    const count = String(section.rows.length);
    if (view.count.textContent !== count) view.count.textContent = count;
    setChildren(view.element, [view.heading, ...section.rows.map(row => this.row(row))]);
    return view.element;
  }

  private render(): void {
    this.shown = this.host.current();
    const query = this.search.value.trim();
    const sections = threadSections(this.threads, query, Date.now(), this.host.cwd);
    // Keep both the focused row and the viewport stable while status notices arrive.
    const drawn = JSON.stringify([this.shown, !!query, sections]);
    if (drawn === this.drawn) return;
    this.drawn = drawn;
    const focused = this.doc.activeElement?.closest<HTMLButtonElement>(".thread-row");
    const restoreFocus = focused && this.body.contains(focused);
    const focusWasVisible = restoreFocus && focused.matches(":focus-visible");
    const visibleIds = new Set(sections.flatMap(section => section.rows.map(row => row.id)));
    for (const id of this.rows.keys()) {
      if (!visibleIds.has(id)) this.rows.delete(id);
    }
    const nodes = sections.map(section => this.section(section));
    if (nodes.length === 0) {
      const empty = el(this.doc, "div", "empty", query ? "No thread matches" : "No threads yet. Start one with ");
      if (!query) empty.append(el(this.doc, "span", "action", "New thread"));
      nodes.push(empty);
    }
    setChildren(this.body, nodes);
    for (const [id, group] of this.groups) {
      if (!this.body.contains(group.element)) this.groups.delete(id);
    }
    // Moving a button to another section can blur it even though it is the same DOM node.
    if (restoreFocus && this.doc.activeElement !== focused) {
      (this.body.contains(focused) ? focused : this.search).focus({ preventScroll: true });
    }
    if (focusWasVisible && this.body.contains(focused)) {
      const row = focused.getBoundingClientRect();
      const view = this.body.getBoundingClientRect();
      if (row.top < view.top || row.bottom > view.bottom) focused.scrollIntoView({ block: "nearest" });
    }
  }
}
