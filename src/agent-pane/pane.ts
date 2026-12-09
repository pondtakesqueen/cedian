// The live agent pane (spec §11 Phase B "One live thread"): the project's threads, the open
// thread drawn from the daemon's notices, its cards (question, todo, review, commit and PR), and
// the composer with its chips. A viewer: every change is a request to the daemon, and what shows
// is only what the daemon sent back, so a reconnect or a restarted daemon redraws it whole.
import { FindBar } from "./find.js";
import { complete, accept, tokenAt, type Completion, type Token } from "../composer/complete.js";
import { coldLines, dropQueued, editQueued, isEmpty, sendNow, submit, type Draft, type RunChoices, mayBeCold, withColdResume } from "../composer/composer.js";
import { button, el, select, type Wire } from "../dom/el.js";
import type { Capability, CommandEntry, GitAction, GitState, ModelList, Notice, PermissionList, PreviewEvidence, PrList, PrView, ProjectAsk, Request, Review, ThreadInfo, ResumeCost, TurnFile } from "../protocol/wire.js";
import { previewUrl } from "../browser-panel/preview-evidence.js";
import { summarize } from "../review/original.js";
import { byFile, commentCount, findingCount, goesNext, openFindings, removeComment, resolveComment, reviewed, sendComments, setComments, stateLabel, stateOf, walkSteps } from "../review/notes.js";
import { allowProject, answer, askCard, projectChanges, todoCard } from "./cards.js";
import { contextMeter, meterLabel, ringDash } from "./context-meter.js";
import { branchLine, MORE_LABEL, moreActions, pendingLine, quickAction, type QuickAction, type QuickContext } from "./git.js";
import { newPrUi, prBlock, type PrUi } from "./pr-block.js";
import { firstTab, prListCard, type PrListTab } from "./pr-list.js";
import { filterOf, issuesCard, issueTask, newIssuesUi, type IssuesUi } from "./issues.js";
import { items, shownText, withRuns, type Item, type RunMark } from "./items.js";
import { ItemsView, type ReadingPlace, setChildren } from "./render.js";
import { NEAR_BOTTOM, watchLogResize } from "./stick.js";
import { icon, type IconName } from "./icons.js";
import { modelPicker, pickerModels } from "./model-picker.js";
import { cancel, confirmCommit, confirmPr, editDraft, idleShip, shipNotice, startCommit, startPr, type Ship } from "./ship.js";
import { prLabel, prText } from "./pr-chip.js";
import { addressed, chatCards, COORDINATOR, coordinatorThread, threadCompletions, type ChatCard, subthreadCards } from "./project-chat.js";
import { currentModel, isRunning, openState, queued, reduce, threadPermission, type ThreadState } from "./thread-state.js";
import { isBusy, newestFirst, statusLabel } from "./status.js";
import { EFFORTS } from "../settings/cedia-settings.js";
import { keyLabel } from "../keybindings/keybindings.js";
import { approveApp, chosenModel, chosenPermission, desktopOf, type Desktop } from "../settings/desktop.js";
import { nextViewMode, VIEW_MODES, viewModeOf, withoutTriage, type ViewMode } from "./view-modes.js";
import { foldWork } from "./work.js";
import type { Block } from "./block.js";

/** A position in a thread's top-level wire blocks returned by saved-history search. */
export interface TranscriptSearchTarget {
  thread: string;
  block: number;
  query: string;
}

/** The thread a side chat is copied from: its id, its title, and the folder it works in. */
export interface SideSource {
  thread: string;
  title: string;
  cwd: string;
}

/** The reading position passed between panes when floating a thread. */
export interface FloatReadingPlace {
  place: ReadingPlace;
  mode: ViewMode;
}

/** What the pane needs from the workbench around it. */
export interface PaneHost {
  /** The window's project folder. */
  cwd: string;
  /** Stable identity of this desktop composer inside the project. */
  draftSlot?: string;
  /** Project files whose path matches, for `@`. */
  files(query: string): Promise<string[]>;
  /** Image files the person picks, and videos too when `video` (cedia takes them). */
  pickImages(video?: boolean): Promise<string[]>;
  /**
   * Writes a pasted image that has no file of its own and returns the file's path. It needs to last
   * only until the run starts: cedia keeps its own copy by hash.
   */
  saveImage?(bytes: Uint8Array, mime: string): Promise<string>;
  /** The diff editor for the thread's review, at one file when named, at one of its lines when given. */
  openReview(thread: string, cwd: string, review: Review, file?: string, line?: number): void;
  /** The thread's review in a window of its own (pop-out); without it the card offers none. */
  openReviewWindow?(thread: string, cwd: string, review: Review): void;
  /**
   * An agent pane in a window of its own on this thread, or on a new one (pop-out). Without it,
   * as in a pane already popped out, the header offers none.
   */
  popOut?(thread: string | undefined): void;
  /** Floats `thread` (a new thread when none) over the window, in the block layer. */
  float?(thread: string | undefined, reading?: FloatReadingPlace): void;
  openPreview?(url: string): void;
  /**
   * A side chat on `thread` (⌘;, `/btw`): a copy of it as it stands, floating beside it, where
   * questions about it run read-only and go nowhere else; `text` is the first question.
   */
  sideChat?(from: SideSource, text?: string): void;
  openUrl(url: string): void;
  /** Shows the PR panel beside the agent (Synara's PR panel), which follows this thread. */
  openPrPanel?(): void;
  /**
   * Whether to archive a thread whose worktree has uncommitted changes in `files`, which go when
   * the worktree is removed after archive. Without it the pane says so inline and archives nothing.
   */
  confirmArchive?(files: string[]): Promise<boolean>;
  /** Source Control (the git pane) on this folder: the open thread's worktree, else the project. */
  showRepository?(path: string): void;
  /** Shows the project of `root`: its window when one is open, else a new one (a project tab's switch). */
  showProject?(root: string): void;
  /** Opens the Source Control view on this folder, for what the Git card does not do. */
  openSourceControl?(path: string): void;
  /** Cedian Settings at a page: where a failed run's button sends the person (failure.ts). */
  openSettings?(page: "models" | "safety"): void;
}

/** What cedia shows a model (`ImageMime`). */
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** Videos cedia shows a model as frames, once it says `video`. */
const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/x-msvideo"];

/** A daemon answer's value, or its error, which the cards show in its place. */
const either = <T, E>(r: { Ok: T } | { Err: E }): T | E => ("Ok" in r ? r.Ok : r.Err);

/** What a new, empty thread offers to start with: each fills the composer, none sends. */
export const STARTERS = ["Explain this repo", "Review my changes", "Find and fix a failing test"] as const;

/**
 * The model picker's options, each model once. cedia's default stands in its own place with the
 * value "" (no choice: cedia's default), not as a second row on top; a label two providers share
 * says its provider. `shown` is kept as a row when cedia does not list it (a thread's own model).
 */
export function modelOptions(models: ModelList, shown: string): { value: string; label: string; disabled?: boolean; title?: string }[] {
  const count = new Map<string, number>();
  for (const m of models.models) count.set(m.label, (count.get(m.label) ?? 0) + 1);
  const listed = models.models.some((m) => m.ref === models.default);
  return [
    ...(listed ? [] : [{ value: "", label: models.default }]),
    ...models.models.map((m) => ({
      value: m.ref === models.default ? "" : m.ref,
      label: (count.get(m.label) ?? 0) > 1 ? `${m.label} · ${m.provider}` : m.label,
      disabled: !m.available,
      title: m.reason ?? m.ref,
    })),
    ...models.modes.map((m) => ({ value: m.name, label: m.label })),
    ...(shown && !models.models.some((m) => m.ref === shown) && !models.modes.some((m) => m.name === shown) ? [{ value: shown, label: shown }] : []),
  ];
}

/** The effort picker's options in level order; the model's default effort is the "" row, not a second one. */
export function effortOptions(levels: readonly string[], defaultEffort?: string | null): { value: string; label: string }[] {
  const own = defaultEffort && levels.includes(defaultEffort);
  return [...(own ? [] : [{ value: "", label: defaultEffort ?? "effort" }]), ...levels.map((l) => ({ value: l === defaultEffort ? "" : l, label: l }))];
}

/** Threads newest first; archived ones and side chats stay out of the list. */
export function threadList(threads: ThreadInfo[]): ThreadInfo[] {
  return threads.filter((t) => !t.archived).sort(newestFirst);
}

/** What the composer takes as the review card's command. */
const CODE_REVIEW = "/code-review";
const CODE_REVIEW_ENTRY: CommandEntry = { name: "code-review", description: "Review what this thread changed, finding by file", kind: "command", source: "user" };
/** What the composer takes as archiving the open thread. */
const ARCHIVE = "/archive";
const ARCHIVE_ENTRY: CommandEntry = { name: "archive", description: "Archive this thread: it leaves the list", kind: "command", source: "user" };
/** What the composer takes as opening the Pull requests card. */
const PRS = "/prs";
const PRS_ENTRY: CommandEntry = { name: "prs", description: "The repository's pull requests: review one in a thread", kind: "command", source: "user" };
/** What the composer takes as a side chat on the open thread, with a first question after it. */
const BTW = "/btw";
const BTW_ENTRY: CommandEntry = { name: "btw", description: "Ask beside this thread in a side chat: read-only, thrown away on close", kind: "command", source: "user" };
/** The permission a side chat's runs take: it reads, and changes nothing. */
export const SIDE_PERMISSION = "read-only";
const ISSUES = "/issues";
const ISSUES_ENTRY: CommandEntry = { name: "issues", description: "The repository's issues: read, comment, close, or start a thread on one", kind: "command", source: "user" };

/** Notices about one thread or a new run that `reduce` alone takes in: one that leaves the state as it was is someone else's. */
const THREAD_NOTICES: ReadonlySet<Notice["kind"]> = new Set(["blocks", "text", "caught", "status", "review", "notes", "preview_evidence", "preparing", "started", "forked", "error"]);

/** The thread picker's value for the project chat. */
export const CHAT = "@chat";

export interface ThreadSearchItem {
  /** A thread's id, or `CHAT` for the project chat. */
  id: string;
  label: string;
  description: string;
  detail?: string;
}

/**
 * What the thread search lists (ARCHITECTURE "Search moves to the top of the thread list"): the
 * project chat first, then the threads newest first, the archived ones last so a finished
 * thread is still found. The coordinator's own thread is the project chat.
 */
export function threadSearch(threads: ThreadInfo[]): ThreadSearchItem[] {
  const coordinator = coordinatorThread(threads);
  const item = (t: ThreadInfo): ThreadSearchItem => {
    const title = t.title || t.task;
    const progress = todoCard(t)?.progress;
    const state = t.archived ? "Archived" : t.needs_you ? `${statusLabel(t.status)} · needs you` : statusLabel(t.status);
    return { id: t.id, label: title, description: [state, progress, t.pr ? prText(t.pr) : undefined].filter(Boolean).join(" · "), ...(t.task && t.task !== title ? { detail: t.task } : {}) };
  };
  const rest = threads.filter((t) => t.id !== coordinator?.id && t.profile !== COORDINATOR).sort((a, b) => Number(a.archived) - Number(b.archived) || newestFirst(a, b));
  return [{ id: CHAT, label: "Project chat", description: coordinator ? statusLabel(coordinator.status) : "" }, ...rest.map(item)];
}

/** How long the composer waits after the last key before it saves the draft. */
const DRAFT_SAVE_MS = 300;

export class AgentPane {
  readonly root: HTMLElement;
  private threads: ThreadInfo[] = [];
  private state: ThreadState;
  private ship: Ship = idleShip();
  /** The open thread's folder in git, or why it has none; the Git card's state. */
  private git?: GitState | string;
  private gitOpen = false;
  private gitBusy?: GitAction;
  /** The Git card's menu under its one button is open. */
  private gitMore = false;
  /** A fetch the card asked for has not answered yet. */
  private gitFetching = false;
  /** The open thread's pull request for the PR block: none yet, none at all, or why not. */
  private pr?: PrView | null | string;
  private prUi: PrUi = newPrUi();
  /** The Pull requests card: shown, its list (or why none), and its tab once the person picked one. */
  private prsOpen = false;
  private prs?: PrList | string;
  private prsTab?: PrListTab;
  /** The Issues card, while open. */
  private issues?: IssuesUi;
  /** Where Walk through is in the open findings, by finding id. */
  private walking?: string;
  private models?: ModelList;
  /** A prompt held while cedia prices it, then while the person answers the cold-cache question. */
  private asking?: { thread: string; request: Extract<Request, { op: "prompt" }>; text: string; images: string[]; cost?: ResumeCost };
  private readonly findBar: FindBar;
  private permissions?: PermissionList;
  private commands: CommandEntry[] = [];
  private capabilities: Capability[] = [];
  /** The model picker's panel: whether it is open, and what its search holds. */
  private picker = false;
  /** The latest turn's files (the edited-files card), and whether Undo has taken them back. */
  private turn: { files: TurnFile[]; undone: boolean; busy: boolean; skipped: string[] } = { files: [], undone: false, busy: false, skipped: [] };
  /** Edit and resend: the run whose message the composer holds, to send as a new thread from just before it; and the draft it put aside. */
  private editing?: { thread: string; run: RunMark; saved: Draft };
  /** Rewind asked about: the run to go back to before, and cedia's refusal when it gave one (`force` when Rewind anyway goes past it). */
  private rewinding?: { thread: string; run: RunMark; busy: boolean; error?: string; force?: boolean };
  /** The drawn messages that started a run, by run number: what Edit and Rewind act on. */
  private marks = new Map<number, RunMark>();
  private pickerQuery = "";
  private pickerTab = "";
  private desktop: Desktop = {};
  private choices: RunChoices = { worktree: false };
  private chosen = new Set<keyof RunChoices>();
  private viewMode: ViewMode = "answers";
  private viewModeChosen = false;
  private images: string[] = [];
  /** What a chip says for an image saved under a made-up name (an element the Browser block picked). */
  private readonly labels = new Map<string, string>();
  private then?: Request;
  private token?: Token;
  private completions: Completion[] = [];
  private picked = 0;
  private reviewOpen = true;
  /** The project chat is showing: the coordinator's thread, or the chat before it starts. */
  private chat = false;
  /** In a side chat: the thread it was copied from, its title, and the folder it works in. */
  private sideOf?: SideSource;
  private readonly threadListeners = new Set<(thread: string | undefined) => void>();
  private toldThread?: string;

  private readonly header: HTMLElement;
  private floatingHeader?: HTMLElement;
  private readonly log: HTMLElement;
  private readonly jumpToLatest: HTMLButtonElement;
  private transcriptTarget?: TranscriptSearchTarget;
  private expandedSearchBlock?: Block;
  private transcriptSearchMiss = false;
  private itemsView: ItemsView;
  /** The thread `itemsView` holds, so another thread starts from nothing drawn. */
  private drawnThread?: string;
  /** Each thread's scroll when it was left mid-way; one left at its end is not kept. */
  private readonly places = new Map<string, { top: number; anchor?: ReadingPlace }>();
  /** The scroll to take the thread being opened back to, once it has caught up. */
  private placeTo?: { top: number; anchor?: ReadingPlace };
  private floatedPlace?: ReadingPlace;
  private previewCard?: { evidence: PreviewEvidence; element: HTMLElement };
  /** Cancels the frame that draws the streamed text waiting to be drawn. */
  private cancelStreamFrame?: () => void;
  private readonly queue: HTMLElement;
  private readonly pinned: HTMLElement;
  /** The pinned plan shows its steps, not only where it is; the person's choice, kept across threads. */
  private stepsOpen = false;
  private drawnPinned?: string;
  private readonly popup: HTMLElement;
  private readonly attachments: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly sendButton: HTMLButtonElement;
  private readonly off: () => void;
  private readonly offPicker: () => void;
  private readonly unwatchLogResize: () => void;
  /**
   * What the header, composer and queue were last drawn from. A notice that leaves them the same
   * leaves their elements in place, so a menu open on a chip, a press on a button and the focus
   * survive a streaming answer (each token used to draw them all again).
   */
  private drawnTop?: string;
  private drawnMeta?: string;
  private headTop?: HTMLElement;
  private headMeta?: HTMLElement;
  private drawnComposer?: string;
  private drawnQueue?: string;
  /** Counts the daemon's model and permission lists, so a new one draws the chips again. */
  private choicesSeen = 0;
  /** The pane takes no room (a hidden view, a stashed block): it draws once it shows again. */
  private hidden = false;
  private stale = false;
  private readonly unwatchSize: () => void;
  private draftLoadedOrEdited = false;
  private savedDraft: Draft | null = null;
  private cancelDraftSave?: () => void;

  constructor(private readonly doc: Document, private readonly wire: Wire<Request, Notice>, private readonly host: PaneHost) {
    this.state = openState(host.cwd);
    this.root = el(doc, "div", "cedian-agent-pane live");
    this.header = el(doc, "div", "head");
    this.log = el(doc, "div", "log");
    this.itemsView = new ItemsView(doc);
    // A computer call refused for an app: its Allow button approves the app for later calls.
    this.log.addEventListener("click", (e) => {
      const app = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-approve-app]")?.dataset.approveApp;
      if (!app) return;
      const r = approveApp(this.desktop, app);
      if (!("error" in r)) this.wire.request({ op: "set_desktop", key: "computer", value: r });
    });
    // A failed run's one thing to do (failure.ts).
    this.log.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-fail-act]")?.dataset.failAct;
      if (act === "settings-models") this.host.openSettings?.("models");
      else if (act === "settings-safety") this.host.openSettings?.("safety");
      else if (act === "pick-model") this.pickModel();
    });
    // Edit and Rewind on a message that started a run.
    this.log.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-act]");
      const run = this.marks.get(Number(act?.closest<HTMLElement>(".umsg")?.dataset.run));
      if (!act || !run || !this.state.thread) return;
      if (act.dataset.act === "edit") this.editRun(run);
      else if (act.dataset.act === "rewind") this.askRewind(run);
    });
    this.log.tabIndex = -1;
    this.log.setAttribute("role", "log");
    this.log.setAttribute("aria-live", "polite");
    this.queue = el(doc, "div", "queue");
    const composer = el(doc, "div", "composer");
    this.popup = el(doc, "div", "popup");
    this.popup.setAttribute("role", "listbox");
    this.attachments = el(doc, "div", "attachments");
    this.input = el(doc, "textarea", "input");
    this.input.rows = 2;
    this.input.setAttribute("aria-label", "Message to the agent");
    this.chips = el(doc, "div", "chips");
    this.sendButton = button(doc, "Send", () => this.primary(), "send");
    const row = el(doc, "div", "row");
    row.append(this.chips, this.sendButton);
    composer.append(this.popup, this.attachments, this.input, row);
    // The queue and composer float over the log's end (design/agent-panel, option D): the log
    // runs under the composer's glass and keeps room for it.
    const dock = el(doc, "div", "dock");
    // What waits on the person (cedia's question) and the plan's progress sit over the composer,
    // where the eye already is, instead of between the conversation and the cards.
    this.pinned = el(doc, "div", "pinned");
    dock.append(this.pinned, this.queue, composer);
    this.jumpToLatest = button(doc, "", () => {
      if (doc.activeElement === this.jumpToLatest) this.log.focus({ preventScroll: true });
      this.log.scrollTop = this.log.scrollHeight;
      this.updateJumpToLatest();
    }, "jump-to-latest");
    this.jumpToLatest.title = "Jump to latest message";
    this.jumpToLatest.setAttribute("aria-label", this.jumpToLatest.title);
    this.jumpToLatest.append(icon(doc, "chevron"));
    this.jumpToLatest.hidden = true;
    this.root.append(this.header, this.log, this.jumpToLatest, dock);
    this.unwatchLogResize = watchLogResize(this.root, this.log, dock);
    this.unwatchSize = this.watchSize();
    // A link in an answer opens outside the workbench, as the PR chip's does; it never navigates the window.
    this.log.addEventListener("click", (e) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a) return;
      e.preventDefault();
      this.host.openUrl(a.getAttribute("href")!);
    });
    this.findBar = new FindBar(doc, this.root, this.log, () => this.input.focus(), () => this.itemsView.all());
    // A long thread opens on its latest items; scrolling near the top draws the ones before.
    this.log.addEventListener("scroll", () => {
      if (this.log.scrollTop < this.log.clientHeight && this.itemsView.hidden > 0) this.itemsView.earlier();
      this.updateJumpToLatest();
    }, { passive: true });
    this.input.addEventListener("input", () => this.typed());
    this.input.addEventListener("blur", () => this.persistDraft());
    this.input.addEventListener("keydown", (e) => this.key(e));
    this.input.addEventListener("paste", (e) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => IMAGE_TYPES.includes(f.type) || (this.takesVideo() && VIDEO_TYPES.includes(f.type)));
      if (files.length === 0) return;
      e.preventDefault();
      void this.paste(files);
    });
    this.off = wire.onAny((n) => this.notice(n));
    // A press outside the model picker and its chip closes the picker.
    const outside = (e: MouseEvent) => {
      if (!this.picker) return;
      const t = e.target as Node | null;
      if (t && (this.root.querySelector(".model-picker")?.contains(t) || this.root.querySelector(".pill.model")?.contains(t))) return;
      this.closePicker();
    };
    doc.addEventListener("mousedown", outside, true);
    this.offPicker = () => doc.removeEventListener("mousedown", outside, true);
    // A pane opened after the daemon's welcome still needs what this cedia offers (the cold-cache
    // question asks only when cedia can price the prompt).
    if (wire.welcome?.kind === "welcome") this.capabilities = "Ok" in wire.welcome.cedia ? wire.welcome.cedia.Ok.capabilities : [];
    // The daemon sends its models, modes and the `desktop` key once, as a window connects: a pane
    // made later (a floating thread, a side chat) asks again, or its composer has no model or
    // permission to pick (UI review 2026-12-03).
    if (wire.welcome) wire.request({ op: "settings" });
    if (host.draftSlot) wire.request({ op: "load_draft", cwd: host.cwd, slot: host.draftSlot });
    wire.request({ op: "threads", cwd: host.cwd });
    wire.request({ op: "commands", cwd: host.cwd });
    this.render();
  }

  dispose(): void {
    this.persistDraft();
    this.off();
    this.offPicker();
    this.clearStreamPaint();
    this.findBar.close(false);
    this.unwatchLogResize();
    this.unwatchSize();
    if (this.state.thread) this.wire.request({ op: "close", thread: this.state.thread });
  }

  get thread(): string | undefined {
    return this.state.thread;
  }

  /** What the pane shows, in a few words: the thread's title, else the project chat or a new thread. */
  title(): string {
    if (this.chat) return "Project chat";
    if (this.sideOf) return `Side chat · ${this.sideOf.title}`;
    const info = this.state.info ?? this.threads.find((t) => t.id === this.state.thread);
    return info?.title || info?.task || (this.state.thread ? "Thread" : "New thread");
  }

  get composer(): HTMLTextAreaElement {
    return this.input;
  }

  /** The thread's own folder (its worktree), else the project's. */
  private get cwd(): string {
    return this.state.info?.cwd ?? this.sideOf?.cwd ?? this.host.cwd;
  }

  /** The folder Source Control was last pointed at. */
  private repository?: string;

  /** Points Source Control at the open thread's folder once it is known, and again when it changes. */
  private followRepository(): void {
    const path = this.state.thread && !this.state.info ? undefined : this.cwd;
    if (!path || path === this.repository || !this.host.showRepository) return;
    this.repository = path;
    this.host.showRepository(path);
  }

  /** Opens the composer's model picker, for a failed run's "Choose another model". */
  private pickModel(): void {
    const chip = this.root.querySelector<HTMLSelectElement>('select[data-chip="model"]');
    if (!chip) return;
    chip.focus();
    try {
      chip.showPicker();
    } catch {
      // Not shown from here (no user gesture, or an older engine): focused is enough.
    }
  }

  /** The open thread, for a side chat on it: its id, title and folder; none for a new thread. */
  sideSource(): SideSource | undefined {
    if (!this.state.thread || this.sideOf) return undefined;
    return { thread: this.state.thread, title: this.title(), cwd: this.cwd };
  }

  /**
   * Makes this pane a side chat (`thread`, copied from `from`): no thread picker, no pop-out or
   * float, and every run read-only. `text`, when given, is sent as its first question.
   */
  side(thread: string, from: SideSource, text?: string): void {
    this.sideOf = from;
    this.openThread(thread);
    if (text?.trim()) {
      this.input.value = text;
      this.typed();
      this.send();
    }
  }

  /**
   * Calls `listener` with the thread this pane shows each time it moves to another (none for a
   * new thread); a side chat on the old one closes then (spec §3.7).
   */
  onThread(listener: (thread: string | undefined) => void): () => void {
    this.threadListeners.add(listener);
    return () => this.threadListeners.delete(listener);
  }

  private tellThread(): void {
    if (this.state.thread === this.toldThread) return;
    this.toldThread = this.state.thread;
    for (const l of [...this.threadListeners]) l(this.toldThread);
  }

  // ---- actions (the keybinding layer calls these) ----

  newThread(): void {
    // A side chat stays on its thread: it closes, it moves to no other.
    if (this.sideOf) return;
    this.leave();
    this.floatedPlace = undefined;
    this.chat = false;
    this.state = openState(this.host.cwd);
    this.ship = idleShip();
    this.render();
    this.input.focus();
  }

  openThread(id: string, reading?: FloatReadingPlace): void {
    this.chat = id === coordinatorThread(this.threads)?.id;
    if (id === this.state.thread) return this.render();
    this.leave();
    this.floatedPlace = reading?.place;
    if (reading) {
      this.viewMode = reading.mode;
      this.viewModeChosen = true;
    }
    this.chosen.delete("model");
    this.chosen.delete("effort");
    this.chosen.delete("permission");
    this.choices.effort = undefined;
    this.defaults();
    this.state = openState(this.host.cwd, id);
    const info = this.threads.find((t) => t.id === id);
    if (info) this.state = { ...this.state, info, status: info.status };
    this.ship = idleShip();
    this.wire.request({ op: "open", cwd: this.host.cwd, thread: id });
    this.git = undefined;
    this.gitOpen = false;
    this.gitMore = false;
    this.gitBusy = undefined;
    this.gitFetching = false;
    this.pr = undefined;
    this.prUi = newPrUi();
    if (info?.pr) {
      this.readPr(id);
    }
    this.readGit(id);
    this.readTurn(id);
    this.wire.request({ op: "review", cwd: this.cwd, thread: id });
    this.render();
    this.followRepository();
  }

  revealTranscriptSearch(target: TranscriptSearchTarget): void {
    if (target.thread !== this.state.thread) this.openThread(target.thread);
    this.transcriptTarget = target;
    this.transcriptSearchMiss = false;
    this.render();
  }

  /** The project chat (⌘0): the coordinator's thread, or a new one started from the composer. */
  /** The thread search's list, for the workbench's quick pick. */
  searchItems(): ThreadSearchItem[] {
    return threadSearch(this.threads);
  }

  /** Opens what the thread search picked. */
  pick(id: string): void {
    if (this.sideOf) return;
    if (id === CHAT) this.projectChat();
    else this.openThread(id);
  }

  projectChat(): void {
    if (this.sideOf) return;
    const coordinator = coordinatorThread(this.threads);
    if (coordinator) this.openThread(coordinator.id);
    else {
      this.newThread();
      this.chat = true;
      this.render();
    }
    this.input.focus();
  }

  /** The next (1) or previous (-1) thread in the list. */
  stepThread(delta: number): void {
    if (this.sideOf) return;
    const list = threadList(this.threads);
    if (list.length === 0) return;
    const at = list.findIndex((t) => t.id === this.state.thread);
    const next = list[(at + delta + list.length) % list.length]!;
    this.openThread(next.id);
  }

  stop(): void {
    if (this.state.thread && isRunning(this.state)) this.wire.request({ op: "stop", thread: this.state.thread });
  }

  cycleViewMode(): void {
    this.viewMode = nextViewMode(this.viewMode);
    this.viewModeChosen = true;
    this.render();
  }

  /** ⌘F: find in the open thread, in a bar over the log. */
  find(): void {
    this.findBar.open();
  }

  focusComposer(): void {
    this.input.focus();
  }

  /** Moves the open thread into a window of its own; this pane goes on with a new thread. */
  popOut(): void {
    if (!this.host.popOut || this.sideOf) return;
    const thread = this.state.thread;
    this.host.popOut(thread);
    if (thread) this.newThread();
  }

  /** Floats the open thread over the window; this pane goes on to a new thread. */
  float(): void {
    if (!this.host.float || this.sideOf) return;
    const thread = this.state.thread;
    const log = this.log;
    const reading = thread && log.scrollHeight - log.scrollTop - log.clientHeight >= NEAR_BOTTOM
      ? this.itemsView.readingPlace(log)
      : undefined;
    this.host.float(thread, reading ? { place: reading, mode: this.viewMode } : undefined);
    if (thread) this.newThread();
  }

  /** Moves the thread picker and status into the floating block's header. */
  mountFloatingHeader(slot: HTMLElement): void {
    this.floatingHeader = slot;
    this.input.rows = 1;
    this.renderHeader();
  }

  /** Bind the capture to the thread selected when the owner pressed Record. */
  previewRecorder(): ((capture: Omit<PreviewEvidence, "worktree">) => void) | undefined {
    const thread = this.state.thread;
    if (!thread || this.sideOf || !this.state.caught) return undefined;
    const worktree = this.cwd;
    return capture => {
      if (this.state.thread !== thread || !this.root.isConnected) throw new Error("The thread changed while recording. Open the thread and try again.");
      this.wire.request({ op: "record_preview", thread, preview: { ...capture, worktree } });
    };
  }

  /** Opens the open thread's review in a window of its own. */
  popOutReview(): void {
    // A side chat's review would accept and reject in the thread's own files: it has none.
    if (this.sideOf) return;
    if (this.state.thread && this.state.review?.files.length) this.host.openReviewWindow?.(this.state.thread, this.cwd, this.state.review);
  }

  toggleReview(): void {
    if (this.sideOf) return;
    this.reviewOpen = !this.reviewOpen;
    if (this.reviewOpen && this.state.thread && this.state.review) this.host.openReview(this.state.thread, this.cwd, this.state.review);
    this.render();
  }

  /** The PR panel's Open diff: this thread's own diff when it has one, else GitHub's. */
  openPrDiff(thread: string, view: PrView): void {
    if (this.state.thread === thread && this.state.review?.files.length) this.host.openReview(thread, this.cwd, this.state.review);
    else this.host.openUrl(`${view.url}/files`);
  }

  /** Opens one of the chips' menus, for Cmd+Shift+M, I and E. */
  menu(which: "permission" | "model" | "effort"): void {
    if (which !== "permission" && this.chips.querySelector(".pill.model")) {
      this.openPicker();
      return;
    }
    const s = this.chips.querySelector<HTMLSelectElement>(`select[data-chip="${which}"]`);
    if (!s) return;
    s.focus();
    try {
      (s as HTMLSelectElement & { showPicker?: () => void }).showPicker?.();
    } catch {
      // Not every engine opens a select from code; focus is enough to pick with the keys.
    }
  }

  /** Puts files in the composer (an image, or a capture from elsewhere). */
  attach(paths: string[]): void {
    this.images.push(...paths.filter((p) => !this.images.includes(p)));
    this.renderComposer();
  }

  /**
   * Puts context from elsewhere in the composer: text (an element the Browser block picked, a
   * console line) after what is typed, and its picture when given, saved through `saveImage`;
   * its chip says `name` rather than the saved file's name.
   */
  async addContext(text: string, png?: Uint8Array, name?: string): Promise<void> {
    const typed = this.input.value.trimEnd();
    this.input.value = typed ? `${typed}\n\n${text}\n` : `${text}\n`;
    this.typed();
    if (png && this.host.saveImage) {
      try {
        const path = await this.host.saveImage(png, "image/png");
        if (name) this.labels.set(path, name);
        this.attach([path]);
      } catch (e) {
        this.state = { ...this.state, error: `Couldn't attach the element's picture: ${(e as Error).message}` };
        this.render();
      }
    }
    this.input.focus();
  }

  /** cedia takes a video on `--image` and shows it as frames. */
  takesVideo(): boolean {
    return this.capabilities.includes("video");
  }

  /** Attaches pasted images and videos: a copied file by its path, a screenshot or picture through `saveImage`. */
  async paste(files: File[]): Promise<void> {
    const paths: string[] = [];
    try {
      for (const file of files) {
        const path = (file as File & { path?: string }).path;
        if (path) paths.push(path);
        else if (this.host.saveImage) paths.push(await this.host.saveImage(new Uint8Array(await file.arrayBuffer()), file.type));
      }
    } catch (e) {
      // Shown in the pane (spec §8.4 inline), with what was saved before it still attached.
      this.state = { ...this.state, error: `Couldn't attach the pasted file: ${(e as Error).message}` };
      this.render();
    }
    if (paths.length) this.attach(paths);
  }

  // ---- notices ----

  private notice(n: Notice): void {
    const before = this.state;
    const shipBefore = this.ship;
    this.state = reduce(this.state, n);
    // Streamed text: the deltas of one frame are drawn together.
    if (n.kind === "text") {
      if (this.state !== before && n.thread === this.state.thread) this.queueStreamPaint();
      this.drawn(n.thread);
      return;
    }
    this.ship = this.state.thread ? shipNotice(this.ship, this.state.thread, n) : this.ship;
    // Another thread's notice, or another project's list, changes nothing here: nothing to draw.
    if (this.state === before && this.ship === shipBefore && (THREAD_NOTICES.has(n.kind) || (n.kind === "threads" && n.cwd !== this.host.cwd))) return;
    switch (n.kind) {
      case "composer_draft":
        if (n.cwd === this.host.cwd && n.slot === this.host.draftSlot && !this.draftLoadedOrEdited) {
          this.draftLoadedOrEdited = true;
          this.savedDraft = n.draft ?? null;
          if (n.draft) {
            this.input.value = n.draft.text;
            this.images = [...n.draft.images];
            this.renderComposer();
          }
        }
        return;
      case "welcome":
        this.capabilities = "Ok" in n.cedia ? n.cedia.Ok.capabilities : [];
        break;
      case "resume_cost":
        if (this.asking?.thread !== n.thread) break;
        // Nothing to ask (warm, small, or cedia could not say): the held prompt goes as it is.
        if (!n.cost?.ask) this.answerCold(undefined);
        else this.asking = { ...this.asking, cost: n.cost };
        break;
      case "threads":
        if (n.cwd === this.host.cwd) this.threads = n.threads;
        // The PR watch found the open thread's PR since it opened: draw its block.
        if (this.state.thread && this.state.info?.pr && this.pr === undefined) {
          this.readPr(this.state.thread);
        }
        break;
      case "choices":
        this.choicesSeen++;
        if (n.models) this.models = n.models;
        if (n.permissions) this.permissions = n.permissions;
        this.defaults();
        break;
      case "commands":
        if (n.cwd === this.host.cwd) this.commands = n.commands;
        break;
      case "settings":
        this.desktop = desktopOf(n.desktop);
        if (!this.viewModeChosen) this.viewMode = viewModeOf(this.desktop.view_mode);
        this.defaults();
        break;
      case "turn":
        if (n.thread === this.state.thread) this.turn = { ...this.turn, files: n.files, busy: false };
        break;
      case "restored":
        if (n.thread !== this.state.thread) break;
        // Undo puts the files back as they were before the turn; Redo brings the turn back.
        this.turn = { ...this.turn, undone: n.result.action === "undo", busy: false, skipped: n.result.skipped };
        this.wire.request({ op: "review", cwd: this.cwd, thread: n.thread });
        break;
      case "rewound": {
        const asked = this.rewinding;
        if (!asked || n.thread !== asked.thread || n.n !== asked.run.n) break;
        if ("error" in n.result) {
          this.rewinding = { ...asked, busy: false, error: n.result.error, force: n.result.force === true };
          break;
        }
        this.rewinding = undefined;
        // The thread as it is now, drawn again from cedia's files; the message's words come back
        // to the composer to send again, changed or not.
        if (n.thread === this.state.thread) this.reload();
        if (isEmpty(this.draft)) {
          this.input.value = asked.run.text;
          this.renderComposer();
        }
        break;
      }
      case "pr_view":
        if (n.thread !== this.state.thread) break;
        this.pr = either(n.view);
        if (n.acted) this.prUi.busy = undefined;
        break;
      case "prs":
        if (n.cwd === this.host.cwd) this.prs = either(n.list);
        break;
      case "issues":
        if (n.cwd === this.host.cwd && this.issues && JSON.stringify(n.filter) === JSON.stringify(filterOf(this.issues))) this.issues.list = either(n.list);
        break;
      case "issue": {
        const ui = this.issues;
        if (n.cwd !== this.host.cwd || !ui) break;
        if (n.acted) {
          // A comment that went with it is on GitHub now; a failed send keeps the text to try again.
          if (!n.failed && (ui.busy === "Comment" || ui.busy === "Close")) ui.draft = "";
          ui.busy = undefined;
        }
        ui.failed = n.failed ?? undefined;
        // A new issue opens once GitHub has it; any other answer is for the issue open now.
        if (ui.writing && n.acted && n.number != null && !n.failed) {
          ui.writing = false;
          ui.newTitle = ui.newBody = "";
          ui.open = n.number;
        }
        if (n.number != null && n.number === ui.open) ui.view = either(n.view);
        break;
      }
      case "pr_log":
        if (n.thread === this.state.thread && this.prUi.log?.run === n.run) this.prUi.log = { run: n.run, text: n.log };
        break;
      case "git":
        if (n.thread !== this.state.thread) break;
        this.git = either(n.state);
        if (n.fetched) this.gitFetching = false;
        // A pushed branch may have a PR the watch does not follow: read it, so the block shows
        // without arming the watch's fixes.
        if ("Ok" in n.state && n.state.Ok.upstream && this.pr === undefined) {
          this.readPr(n.thread);
        }
        // A read that lands mid-push leaves the push's button busy until its own answer.
        if (n.after && n.after === this.gitBusy) this.gitBusy = undefined;
        break;
      case "committed":
        if (n.thread === this.state.thread) this.readGit(n.thread);
        break;
      case "pr_opened":
        // A push read the PR before it existed; read it again so its block shows now.
        if (n.thread === this.state.thread && !("error" in n.result)) this.readPr(n.thread);
        break;
      case "archive_guard":
        void this.archiveGuard(n.cwd, n.thread, n.files);
        break;
      case "carried":
        // This chat goes on in the other project now: show that project, where the new thread
        // waits at the top of its list.
        if (n.thread === this.state.thread) {
          this.wire.request({ op: "threads", cwd: this.host.cwd });
          this.host.showProject?.(n.to);
        }
        break;
      case "started":
        if (before.thread === undefined && this.state.thread) this.wire.request({ op: "threads", cwd: this.host.cwd });
        break;
      case "status":
        if (n.thread === this.state.thread && !isRunning(this.state) && isRunning(before)) {
          // The run ended: what it changed is ready to review, and a "Send now" waits for this.
          this.readGit(n.thread);
          if (this.state.info?.pr || (this.pr && typeof this.pr === "object")) this.wire.request({ op: "pr_view", cwd: this.host.cwd, thread: n.thread });
          this.readTurn(n.thread);
          this.wire.request({ op: "review", cwd: this.cwd, thread: n.thread });
          if (this.then) {
            this.wire.request(this.then);
            this.then = undefined;
          }
        }
        break;
    }
    // Blocks change the conversation and what the header counts; the cards below it are drawn
    // from the thread's row, its review and git, which other notices bring.
    this.render(n.kind === "blocks");
    if (n.kind === "threads") this.followRepository();
    if (n.kind === "blocks") this.drawn(n.thread);
  }

  /** Acks a thread's notice once the frame that shows it is painted (spec §3.9 credit). */
  private drawn(thread: string): void {
    const ack = () => this.wire.request({ op: "ack", thread });
    // The window the pane is drawn in now: a pane popped out makes its DOM from the main window's
    // document (VS Code allows no other), and the main window may be hidden while it paints.
    const view = this.root.ownerDocument.defaultView ?? this.doc.defaultView;
    const frame = view?.requestAnimationFrame;
    if (frame) frame.call(view, ack);
    else setTimeout(ack, 0);
  }

  /** The chips start from `desktop` (Settings), else cedia's own defaults. */
  private defaults(): void {
    if (!this.chosen.has("model")) this.choices.model = chosenModel(this.desktop);
    if (!this.chosen.has("permission")) this.choices.permission = chosenPermission(this.desktop);
  }

  /**
   * Ends the cold-cache question: `fresh` or `keep` sends the held prompt with that answer, none
   * sends it as it is, and `cancel` puts the words back in the composer.
   */
  private answerCold(answer: "fresh" | "keep" | "cancel" | undefined): void {
    const held = this.asking;
    if (!held) return;
    this.asking = undefined;
    if (answer === "cancel") {
      if (!this.input.value) this.input.value = held.text;
      if (!this.images.length) this.images = held.images;
      this.input.focus();
      return this.render();
    }
    this.wire.request(answer ? withColdResume(held.request, answer) : held.request);
    this.state = { ...this.state, error: undefined };
    this.render();
  }

  private leave(): void {
    this.transcriptTarget = undefined;
    this.expandedSearchBlock = undefined;
    this.transcriptSearchMiss = false;
    // A question still open goes with the thread; its words go back to the composer.
    this.answerCold("cancel");
    // An edit or a rewind asked about belongs to the thread it was on.
    this.editing = undefined;
    this.rewinding = undefined;
    if (this.state.thread) this.wire.request({ op: "close", thread: this.state.thread });
    this.then = undefined;
  }

  // ---- composer ----

  private get draft(): Draft {
    return { text: this.input.value, images: this.images };
  }

  /** What the composer holds now, as the daemon keeps it; undefined when that is what it last saved. */
  private unsavedDraft(): Draft | null | undefined {
    const { text, images } = this.asking && isEmpty(this.draft) ? this.asking : this.draft;
    if (text === (this.savedDraft?.text ?? "") && images.length === (this.savedDraft?.images.length ?? 0)
      && images.every((path, i) => this.savedDraft?.images[i] === path)) return undefined;
    return text || images.length ? { text, images: [...images] } : null;
  }

  /**
   * Saves the composer's draft a moment after the typing stops, not on each key: each save is a
   * file the daemon writes. An edit counts at once, so a draft loaded late never replaces it.
   */
  private scheduleDraftSave(): void {
    if (!this.host.draftSlot || this.unsavedDraft() === undefined) return;
    this.draftLoadedOrEdited = true;
    this.cancelDraftSave?.();
    const view = this.doc.defaultView;
    if (!view) return this.persistDraft();
    const timer = view.setTimeout(() => this.persistDraft(), DRAFT_SAVE_MS);
    this.cancelDraftSave = () => view.clearTimeout(timer);
  }

  /** Saves the draft now, when it changed since the last save. */
  private persistDraft(): void {
    this.cancelDraftSave?.();
    this.cancelDraftSave = undefined;
    const { cwd, draftSlot } = this.host;
    const draft = this.unsavedDraft();
    if (!draftSlot || draft === undefined) return;
    this.draftLoadedOrEdited = true;
    this.savedDraft = draft;
    this.wire.request({ op: "save_draft", cwd, slot: draftSlot, draft });
  }

  private primary(): void {
    if (isRunning(this.state) && isEmpty(this.draft)) return this.stop();
    this.send();
  }

  private send(): void {
    if (this.editing) return this.sendEdit();
    if (this.input.value.trim() === CODE_REVIEW) return this.codeReview();
    if (this.input.value.trim() === ARCHIVE) return this.archive();
    if (this.input.value.trim() === PRS) return this.openPrs();
    if (this.input.value.trim() === ISSUES) return this.openIssues();
    if (this.btw()) return;
    if (this.chat && this.state.thread && this.sendToThread()) return;
    const target = { cwd: this.state.thread ? this.cwd : this.host.cwd, ...(this.state.thread ? { thread: this.state.thread } : {}), running: isRunning(this.state) };
    // A thread goes on with its own model and permission unless the person picked others for it.
    const choices = { ...this.choices };
    if (this.state.thread && !this.chosen.has("model")) choices.model = undefined;
    if (this.state.thread && !this.chosen.has("permission")) choices.permission = threadPermission(this.state.info) ?? choices.permission;
    if (this.sideOf) choices.permission = SIDE_PERMISSION;
    let requests = submit(this.draft, target, choices);
    // The chat's first message starts the coordinator's thread in the project itself.
    if (this.chat && !this.state.thread) requests = requests.map((r) => (r.op === "prompt" ? { ...r, profile: COORDINATOR, worktree: false } : r));
    // A thread at rest that has been quiet a while: cedia prices its next prompt first, and the
    // person picks when going on with the whole context is the costly way (the banner).
    const [only] = requests;
    if (only?.op === "prompt" && only.thread && requests.length === 1 && !this.asking && this.capabilities.includes("threads.resume-cost") && mayBeCold(this.state.info?.updated_at, Date.now())) {
      this.asking = { thread: only.thread, request: only, text: this.input.value, images: this.images };
      this.wire.request({ op: "resume_cost", cwd: only.cwd, thread: only.thread, ...(only.model ? { model: only.model } : {}) });
      this.input.value = "";
      this.images = [];
      this.closePopup();
      return this.render();
    }
    this.sent(requests);
  }

  /** `/btw <question>`: a side chat on the open thread, asked the question. True when taken. */
  private btw(): boolean {
    const text = this.input.value.trim();
    if (text !== BTW && !text.startsWith(`${BTW} `)) return false;
    const from = this.sideSource();
    if (!from || !this.host.sideChat) {
      this.state = { ...this.state, error: this.sideOf ? "This is a side chat already: ask here" : "Open a thread first, then ask beside it with /btw" };
      this.render();
      return true;
    }
    this.host.sideChat(from, text.slice(BTW.length).trim() || undefined);
    this.input.value = "";
    this.typed();
    return true;
  }

  /** `/code-review`: cedia reviews what the open thread changed; the card shows the findings. */
  private codeReview(): void {
    const thread = this.state.thread;
    if (!thread || !this.can("code-review")) {
      this.state = { ...this.state, error: thread ? "This cedia cannot review code yet" : "Open a thread that changed files first, then run /code-review" };
      return this.render();
    }
    this.sent([{ op: "code_review", cwd: this.cwd, thread }]);
  }

  /** `/prs`: the Pull requests card, asked of GitHub again each time it opens. */
  private openPrs(): void {
    this.prsOpen = true;
    this.prs = undefined;
    this.prsTab = undefined;
    this.wire.request({ op: "prs", cwd: this.host.cwd });
    this.input.value = "";
    this.closePopup();
    this.render();
  }

  /** `/issues`: the Issues card, asked of GitHub again each time it opens. */
  private openIssues(): void {
    this.issues = newIssuesUi();
    this.wire.request({ op: "issues", cwd: this.host.cwd, filter: filterOf(this.issues) });
    this.input.value = "";
    this.closePopup();
    this.render();
  }

  private issuesCard(ui: IssuesUi): HTMLElement {
    const cwd = this.host.cwd;
    return issuesCard(this.doc, ui, {
      list: () => {
        ui.list = undefined;
        this.wire.request({ op: "issues", cwd, filter: filterOf(ui) });
        this.render();
      },
      open: (number) => {
        ui.open = number;
        ui.view = undefined;
        ui.closeMenu = false;
        this.wire.request({ op: "issue", cwd, number });
        this.render();
      },
      act: (number, action, label) => {
        ui.busy = label;
        ui.failed = undefined;
        this.wire.request({ op: "issue_act", cwd, number, action });
        this.render();
      },
      create: (issue) => {
        ui.busy = "New issue";
        ui.failed = undefined;
        this.wire.request({ op: "new_issue", cwd, issue });
        this.render();
      },
      // As Fix in thread: the person reads the task and sends it, in a new thread's worktree.
      start: (view) => {
        this.issues = undefined;
        this.newThread();
        this.input.value = issueTask(view);
        this.input.focus();
        this.render();
      },
      threadOf: (pr) => {
        const t = this.threads.find((t) => !t.archived && t.pr?.number === pr);
        return t && { label: `thread ${t.state}`, open: () => ((this.issues = undefined), this.openThread(t.id)) };
      },
      openUrl: (url) => this.host.openUrl(url),
      redraw: () => this.render(),
      close: () => ((this.issues = undefined), this.render()),
    });
  }

  private prsCard(): HTMLElement {
    const list = this.prs;
    const tab = this.prsTab ?? (list && typeof list === "object" ? firstTab(list) : "open");
    return prListCard(this.doc, list, tab, {
      tab: (t) => ((this.prsTab = t), this.render()),
      // A new thread: the daemon checks the PR out in a worktree, and its `started` opens it here.
      review: (number) => {
        this.prsOpen = false;
        this.newThread();
        this.wire.request({ op: "review_pr", cwd: this.host.cwd, number });
      },
      openUrl: (url) => this.host.openUrl(url),
      close: () => ((this.prsOpen = false), this.render()),
    });
  }

  /** `/archive`: hides the open thread from the list; a worktree with uncommitted changes asks first. */
  private archive(): void {
    const thread = this.state.thread;
    if (!thread) {
      this.state = { ...this.state, error: "Open a thread first, then run /archive" };
      return this.render();
    }
    this.sent([{ op: "archive", cwd: this.cwd, thread, archived: true }]);
  }

  /** The daemon did not archive: the thread's worktree has uncommitted changes. */
  private async archiveGuard(cwd: string, thread: string, files: string[]): Promise<void> {
    if (!this.host.confirmArchive) {
      const shown = files.slice(0, 3).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");
      this.state = { ...this.state, error: `Not archived: this worktree has uncommitted changes (${shown}). Commit them first.` };
      return this.render();
    }
    if (await this.host.confirmArchive(files)) this.wire.request({ op: "archive", cwd, thread, archived: true, force: true });
  }

  /** Whether this cedia offers `cap`; one that lists no capabilities predates the list and offers all. */
  private can(cap: Capability): boolean {
    return this.capabilities.length === 0 || this.capabilities.includes(cap);
  }

  /** The key for a Cedian command, as `desktop.keymap` has it now. */
  private keyOf(command: string): string {
    return keyLabel(command, this.desktop.keymap) ?? "";
  }

  /** Reads the thread's PR again; its block shows as loading until the answer. */
  private readPr(thread: string): void {
    this.pr = null;
    this.wire.request({ op: "pr_view", cwd: this.host.cwd, thread });
  }

  private readGit(thread: string): void {
    this.wire.request({ op: "git", cwd: this.host.cwd, thread });
  }

  /**
   * In the chat, `@<thread> text` goes to that thread: as its next run when it is at rest, else
   * queued for its next turn. It goes on with its own model and permission. False when the
   * message names no thread of the coordinator's.
   */
  private sendToThread(): boolean {
    const to = addressed(this.input.value, this.threads, this.state.thread!);
    if (!to) return false;
    const t = to.thread;
    const running = isBusy(t.status);
    const permission = threadPermission(t);
    const requests = submit({ text: to.text, images: this.images }, { cwd: t.cwd ?? this.host.cwd, thread: t.id, running }, { worktree: false, ...(permission ? { permission } : {}) });
    this.sent(requests);
    return true;
  }

  private sent(requests: Request[]): void {
    if (requests.length === 0) return;
    for (const r of requests) this.wire.request(r);
    this.input.value = "";
    this.images = [];
    this.state = { ...this.state, error: undefined };
    this.closePopup();
    this.render();
    // What was sent is no longer a draft: cleared now, not after the pause.
    this.persistDraft();
  }

  private typed(): void {
    this.renderSend();
    const token = tokenAt(this.input.value, this.input.selectionStart ?? this.input.value.length);
    this.token = token;
    if (!token) return this.closePopup();
    if (token.trigger === "/") {
      const own = this.sideOf ? [] : [...(this.state.thread ? [...(this.can("code-review") ? [CODE_REVIEW_ENTRY] : []), ARCHIVE_ENTRY, ...(this.host.sideChat ? [BTW_ENTRY] : [])] : []), PRS_ENTRY, ISSUES_ENTRY];
      this.showCompletions(complete(token, [], [...own, ...this.commands]));
      return;
    }
    const asked = token;
    // In the chat, an `@` that starts the message names one of the coordinator's threads first.
    const threads = this.chat && this.state.thread && token.start === 0 ? threadCompletions(token.query, chatCards(this.threads, this.state.thread)) : [];
    if (threads.length) this.showCompletions(threads);
    this.host.files(token.query).then((files) => {
      if (this.token === asked) this.showCompletions([...threads, ...complete(asked, files, [])]);
    }, () => {});
  }

  private showCompletions(list: Completion[]): void {
    this.completions = list;
    this.picked = 0;
    this.renderPopup();
  }

  private closePopup(): void {
    this.completions = [];
    this.token = undefined;
    this.renderPopup();
  }

  private take(completion: Completion): void {
    if (!this.token) return;
    const next = accept(this.input.value, this.token, completion);
    this.input.value = next.text;
    this.input.setSelectionRange(next.cursor, next.cursor);
    this.closePopup();
    this.renderSend();
    this.input.focus();
  }

  private key(e: KeyboardEvent): void {
    if (this.completions.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = this.completions.length;
        this.picked = (this.picked + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.renderPopup();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        this.take(this.completions[this.picked]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.closePopup();
        return;
      }
    }
    if (e.key === "Escape" && this.editing) {
      e.preventDefault();
      this.cancelEdit();
      return;
    }
    // Enter sends; Shift+Enter is a new line; a Thai or other IME composing keeps its Enter.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      this.send();
    }
  }

  // ---- drawing ----

  private render(conversationOnly = false): void {
    this.tellThread();
    if (this.hidden) {
      this.stale = true;
      return;
    }
    this.stale = false;
    this.clearStreamPaint();
    // Read before anything is written, so the read costs no layout of its own.
    const nearBottom = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < NEAR_BOTTOM;
    this.renderHeader();
    if (conversationOnly && this.state.thread && this.drawnThread === this.state.thread) this.renderConversation(nearBottom);
    else this.renderLog(nearBottom);
    this.renderPinned();
    this.renderQueue();
    this.renderComposer();
  }

  /** Follows whether the pane takes room; one that shows again draws what came while it was hidden. */
  private watchSize(): () => void {
    const Observer = this.doc.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (!Observer) return () => {};
    const observer = new Observer((entries) => {
      const box = entries.at(-1)?.contentRect;
      if (!box) return;
      this.hidden = box.width === 0 && box.height === 0;
      if (!this.hidden && (this.stale || (this.floatedPlace && this.state.caught))) this.render();
      this.updateJumpToLatest();
    });
    observer.observe(this.root);
    return () => observer.disconnect();
  }

  /** Only the conversation, as a streamed answer grows it. */
  private renderConversation(nearBottom: boolean): void {
    this.itemsView.update(this.shownItems());
    if (nearBottom) this.log.scrollTop = this.log.scrollHeight;
    this.findBar.refreshIn(this.itemsView.changed);
    this.updateJumpToLatest(!nearBottom);
  }

  /**
   * Two rows: the thread (its picker, read as a title) with how it stands and the window buttons;
   * under it what it works on and what it has cost: branch, PR, context, run cost, and the view.
   */
  private renderHeader(): void {
    const v = this.state.view;
    const open = this.state.thread ? this.threads.find((t) => t.id === this.state.thread) : undefined;
    // Each row is drawn again only when what it shows changed: the cost going up as an answer
    // streams leaves the thread picker (and a menu open on it) alone.
    const top = JSON.stringify([
      this.sideOf?.title,
      this.chat,
      this.state.thread,
      this.state.status,
      this.state.info?.title,
      this.state.info?.task,
      // The picker's rows in their order, not each row's time: a running thread's list comes again
      // every second or so, and an open picker would close each time.
      threadList(this.threads).map((t) => [t.id, t.title, t.task, t.status, t.needs_you, t.profile]),
    ]);
    const meta = JSON.stringify([
      this.sideOf?.title,
      this.state.thread,
      this.git,
      this.gitOpen,
      open?.id,
      open?.pr,
      open?.pr_unwatched,
      v.context,
      v.runCost,
      currentModel(v.blocks as Block[], this.state.info),
      this.choicesSeen,
      this.viewMode,
    ]);
    if (top !== this.drawnTop || !this.headTop) {
      this.drawnTop = top;
      this.headTop = this.sideOf ? this.sideTopRow() : this.topRow();
    }
    if (meta !== this.drawnMeta || !this.headMeta) {
      this.drawnMeta = meta;
      this.headMeta = this.sideOf ? this.sideMetaRow() : this.metaRow(open);
    }
    if (this.floatingHeader) {
      setChildren(this.floatingHeader, [this.headTop]);
      setChildren(this.header, [this.headMeta]);
    } else if (this.header.firstChild !== this.headTop || this.header.lastChild !== this.headMeta) {
      this.header.replaceChildren(this.headTop, this.headMeta);
    }
  }

  /** The thread (its picker, read as a title), how it stands, and the window buttons. */
  private topRow(): HTMLElement {
    const d = this.doc;
    const top = el(d, "div", "r1");
    const picker = el(d, "label", "picker");
    picker.append(this.threadPicker(), icon(d, "chevron"));
    top.append(picker, ...this.statusPill());
    if (this.host.float) top.append(this.iconButton("float", "Float over the window", () => this.float(), "float"));
    if (this.host.popOut) top.append(this.iconButton("popOut", "Open in new window", () => this.popOut(), "pop"));
    return top;
  }

  /** What the thread works on and what it has cost: branch, PR, context, run cost, and the view. */
  private metaRow(open: ThreadInfo | undefined): HTMLElement {
    const d = this.doc;
    const meta = el(d, "div", "r2");
    if (this.state.thread && this.git && typeof this.git !== "string") meta.append(this.branchChip(this.git));
    if (open?.pr) {
      meta.append(this.prChip(open.pr));
      if (open.pr.state === "open") meta.append(this.watchButton(open.id, false));
    } else if (open?.pr_unwatched) meta.append(this.watchButton(open.id, true));
    const ring = this.contextRing();
    if (ring) meta.append(ring);
    if (this.state.view.runCost > 0) meta.append(el(d, "span", "meta m cost", `$${this.state.view.runCost.toFixed(2)}`));
    meta.append(el(d, "span", "sp"), this.viewButton());
    return meta;
  }

  /** The thread picker: the project chat, a new thread, then the threads by what they need. */
  private threadPicker(): HTMLSelectElement {
    const d = this.doc;
    const coordinator = coordinatorThread(this.threads);
    const list = threadList(this.threads).filter((t) => t.id !== coordinator?.id);
    const picker = el(d, "select", "sel threads");
    picker.setAttribute("aria-label", "Thread");
    const option = (value: string, label: string) => {
      const o = el(d, "option", "", label);
      o.value = value;
      return o;
    };
    picker.append(option(CHAT, "Project chat"), option("", "New thread"));
    const groups: [string, ThreadInfo[]][] = [
      ["Needs you", list.filter((t) => t.needs_you)],
      ["Working", list.filter((t) => !t.needs_you && isBusy(t.status))],
      ["Threads", list.filter((t) => !t.needs_you && !isBusy(t.status))],
    ];
    for (const [label, threads] of groups) {
      if (threads.length === 0) continue;
      const group = el(d, "optgroup");
      group.label = label;
      group.append(...threads.map((t) => option(t.id, t.title || t.task)));
      picker.append(group);
    }
    picker.value = this.chat ? CHAT : (this.state.thread ?? "");
    picker.title = this.title();
    picker.addEventListener("change", () => (picker.value === CHAT ? this.projectChat() : picker.value ? this.openThread(picker.value) : this.newThread()));
    return picker;
  }

  /** How the open thread stands, in words beside its colour; nothing for a thread not started. */
  private statusPill(): HTMLElement[] {
    const status = this.state.status;
    if (!status) return [];
    const label = statusLabel(status);
    const pill = el(this.doc, "span", `status st-${status}`);
    pill.title = label;
    pill.append(el(this.doc, "span", `dot st-${status}`), el(this.doc, "span", "l", label));
    return [pill];
  }

  private iconButton(name: IconName, label: string, onClick: () => void, cls: string): HTMLButtonElement {
    const b = button(this.doc, "", onClick, `ib ${cls}`);
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(icon(this.doc, name));
    return b;
  }

  /** The thread's branch: a click opens the Git card (and fetches, so behind is current). */
  private branchChip(git: GitState): HTMLButtonElement {
    const d = this.doc;
    const chip = button(d, "", () => {
      this.gitOpen = !this.gitOpen;
      // Opening it is the person's ask to look at the remote: fetch, so behind is current.
      if (this.gitOpen) {
        this.gitFetching = true;
        this.wire.request({ op: "git", cwd: this.host.cwd, thread: this.state.thread!, fetch: true });
      }
      this.render();
    }, "chip meta m git");
    chip.append(icon(d, "branch"), el(d, "span", "l", git.branch ?? "detached"));
    chip.setAttribute("aria-expanded", String(this.gitOpen));
    chip.title = branchLine(git);
    return chip;
  }

  /** How full the context is, as a ring and a percent; none until a turn has reported it. */
  private contextRing(): HTMLElement | undefined {
    const d = this.doc;
    const meter = contextMeter(this.state.view.context ?? undefined, currentModel(this.state.view.blocks as Block[], this.state.info), this.models);
    if (!meter) return undefined;
    const ns = "http://www.w3.org/2000/svg";
    const svg = d.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", meter.high ? "ring high" : "ring");
    svg.setAttribute("aria-hidden", "true");
    const track = d.createElementNS(ns, "circle");
    const arc = d.createElementNS(ns, "circle");
    for (const c of [track, arc]) {
      c.setAttribute("cx", "8");
      c.setAttribute("cy", "8");
      c.setAttribute("r", "6");
    }
    track.setAttribute("class", "track");
    arc.setAttribute("class", "arc");
    arc.setAttribute("stroke-dasharray", ringDash(meter));
    arc.setAttribute("transform", "rotate(-90 8 8)");
    svg.append(track, arc);
    const box = el(d, "span", "meta m ctx");
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", meterLabel(meter));
    box.title = `${meterLabel(meter)} (${meter.percent}%)`;
    box.append(svg, el(d, "span", "l", `${meter.percent}%`));
    return box;
  }

  /** The view mode (answers, thinking, all tools); a click or Ctrl+O moves to the next. */
  private viewButton(): HTMLButtonElement {
    const d = this.doc;
    const label = VIEW_MODES.find((v) => v.mode === this.viewMode)!.label;
    const mode = button(d, "", () => this.cycleViewMode(), "chip view");
    mode.title = `View: ${label}. Switch view (${this.keyOf("cedian.cycleViewMode")})`;
    mode.setAttribute("aria-label", `View: ${label}`);
    mode.append(icon(d, "eye"), el(d, "span", "l", label));
    return mode;
  }

  /** A streamed answer's text: the state is current on arrival; the conversation is drawn once a frame. */
  private queueStreamPaint(): void {
    if (this.cancelStreamFrame) return;
    const view = this.doc.defaultView;
    const paint = () => {
      this.cancelStreamFrame = undefined;
      this.render(true);
    };
    if (!view) return paint();
    const frame = view.requestAnimationFrame(paint);
    this.cancelStreamFrame = () => view.cancelAnimationFrame(frame);
  }

  private clearStreamPaint(): void {
    this.cancelStreamFrame?.();
    this.cancelStreamFrame = undefined;
  }

  private renderLog(nearBottom: boolean): void {
    const d = this.doc;
    const parts: HTMLElement[] = [];
    let restoreIndex: number | undefined;
    let searchIndex: number | undefined;
    if (this.drawnThread !== this.state.thread) {
      // Where the person was reading in the thread they leave, and where to take them back to in
      // the one they open: a thread left mid-way opened again at its end (UI review 2026-12-03).
      if (this.drawnThread && !this.placeTo) {
        if (nearBottom) this.places.delete(this.drawnThread);
        else {
          const anchor = this.itemsView.readingPlace(this.log);
          this.places.set(this.drawnThread, { top: this.log.scrollTop, ...(anchor ? { anchor } : {}) });
        }
      }
      this.placeTo = this.state.thread ? this.places.get(this.state.thread) : undefined;
      this.itemsView = new ItemsView(d);
      this.drawnThread = this.state.thread;
    }
    if (!this.state.thread) {
      // A heading and a line under it, as Cursor's and Claude's new chats open, not one line of
      // instructions that read as a placeholder (UI review 2026-12-03).
      if (this.state.preparing) parts.push(el(d, "div", "empty", this.state.preparing));
      else {
        const empty = el(d, "div", "empty hero");
        const project = this.host.cwd.split("/").filter(Boolean).pop() ?? this.host.cwd;
        empty.append(
          el(d, "div", "hero-title", this.chat ? "Project chat" : "What should we work on?"),
          el(d, "div", "hero-sub", this.chat ? "Say what you want done: the coordinator splits it up and opens a thread for each part" : `cedia works in ${project}. Type below, or start with one of these.`),
        );
        parts.push(empty);
      }
      // A few ways to start, so a new thread is more than one line in a blank pane (audit 2026-12-03).
      // Each fills the composer and leaves the sending to the person.
      if (!this.chat && !this.state.preparing && isEmpty(this.draft)) {
        const starters = el(d, "div", "starters");
        for (const text of STARTERS) {
          starters.append(button(d, text, () => {
            this.input.value = text;
            this.input.dispatchEvent(new Event("input", { bubbles: true }));
            this.input.focus();
          }, "starter"));
        }
        parts.push(starters);
      }
    } else {
      const target = this.state.caught ? this.transcriptTarget : undefined;
      if (target) {
        this.transcriptTarget = undefined;
        const raw = this.state.view.blocks as Block[];
        const found = raw[target.block];
        const normalize = (text: string) => text.trim().replace(/\s+/gu, " ").toLowerCase();
        const text = found?.kind === "user" ? shownText(found.text) : found?.kind === "text" ? found.text : undefined;
        this.expandedSearchBlock = target.thread === this.state.thread && found && text !== undefined
          && normalize(text).includes(normalize(target.query)) && withoutTriage(raw).includes(found) ? found : undefined;
        this.transcriptSearchMiss = !this.expandedSearchBlock;
        this.itemsView.root.querySelector("[data-transcript-search-hit]")?.removeAttribute("data-transcript-search-hit");
      }
      const items = this.shownItems(target ? (block, row) => {
        if (block === this.expandedSearchBlock) searchIndex = row;
      } : undefined);
      if (searchIndex !== undefined) this.itemsView.showSearchResult(items, searchIndex);
      const anchor = this.floatedPlace ?? this.placeTo?.anchor;
      if (this.state.caught && anchor) restoreIndex = this.itemsView.showPlace(items, anchor);
      if (this.transcriptSearchMiss) {
        parts.push(el(d, "div", "small transcript-search-miss", "The original message has changed. Search again for an updated result."));
      }
      parts.push(this.itemsView.update(items));
      if (!this.state.caught) parts.push(el(d, "div", "small loading", "Loading thread…"));
    }
    // A side chat is read-only (spec §3.7): the cards that accept, reject, commit or open a PR
    // belong to the thread it is beside, not to it.
    const writes = !this.sideOf;
    if (writes && this.state.review && this.state.review.files.length > 0 && !isRunning(this.state)) parts.push(this.reviewCard(this.state.review));
    if (this.state.thread) {
      // The project chat's threads, or an ordinary thread's sub-threads.
      const cards = this.chat ? chatCards(this.threads, this.state.thread) : subthreadCards(this.threads, this.state.thread);
      if (cards.length) parts.push(this.threadCards(cards, this.chat));
    }
    if (writes && this.turn.files.length && !isRunning(this.state)) parts.push(this.turnCard());
    if (this.state.notes?.comments.length) parts.push(this.commentsCard(this.state.notes.comments));
    if (this.state.notes?.reviewing || this.state.notes?.review) parts.push(this.codeReviewCard());
    if (this.state.preview) parts.push(this.renderPreview(this.state.preview));
    else this.previewCard = undefined;
    // A commit started from the Git card shows here too, with or without a review.
    if (writes && this.shipShown()) parts.push(this.shipCard());
    if (writes && this.gitOpen && this.state.thread) parts.push(this.gitCard());
    if (this.prsOpen) parts.push(this.prsCard());
    if (this.issues) parts.push(this.issuesCard(this.issues));
    if (writes && this.state.thread && this.pr && typeof this.pr === "object") parts.push(this.prCard(this.pr));
    if (this.rewinding && this.rewinding.thread === this.state.thread) parts.push(this.rewindCard(this.rewinding));
    if (this.state.error) parts.push(el(d, "div", "error bad", this.state.error));
    setChildren(this.log, parts);
    if (searchIndex !== undefined) {
      this.itemsView.revealSearchResult(this.log, searchIndex);
      this.log.focus({ preventScroll: true });
      this.floatedPlace = undefined;
      this.placeTo = undefined;
    } else if (this.floatedPlace && this.state.caught && this.log.clientHeight > 0) {
      if (restoreIndex !== undefined) this.itemsView.restorePlace(this.log, this.floatedPlace, restoreIndex);
      this.floatedPlace = undefined;
      this.placeTo = undefined;
    } else if (!this.floatedPlace && this.placeTo !== undefined && this.state.caught) {
      if (this.placeTo.anchor && restoreIndex !== undefined) this.itemsView.restorePlace(this.log, this.placeTo.anchor, restoreIndex);
      else this.log.scrollTop = this.placeTo.top;
      this.placeTo = undefined;
    } else if (nearBottom || this.placeTo !== undefined) this.log.scrollTop = this.log.scrollHeight;
    this.findBar.refresh();
    this.updateJumpToLatest();
  }

  private updateJumpToLatest(awayFromLatest?: boolean): void {
    const log = this.log;
    const away = awayFromLatest ?? (log.clientHeight > 0 && log.scrollHeight - log.scrollTop - log.clientHeight >= NEAR_BOTTOM);
    const hide = this.hidden || !this.state.thread || !this.state.caught || !away;
    if (hide && this.doc.activeElement === this.jumpToLatest) log.focus({ preventScroll: true });
    if (this.jumpToLatest.hidden !== hide) this.jumpToLatest.hidden = hide;
  }

  private renderPreview(evidence: PreviewEvidence): HTMLElement {
    if (this.previewCard?.evidence === evidence) return this.previewCard.element;
    const d = this.doc;
    const card = el(d, "div", "card preview-evidence");
    const summary = el(d, "details");
    const shot = el(d, "img");
    shot.alt = "Saved screenshot of the preview";
    shot.src = `data:image/jpeg;base64,${evidence.screenshot}`;
    summary.append(el(d, "summary", "", "Screenshot"), shot);
    const errors = evidence.consoleErrors;
    card.append(
      el(d, "strong", "", "Preview captured"),
      el(d, "div", "small preview-route", evidence.url),
      el(d, "div", "small", `${evidence.width} × ${evidence.height} · ${errors} recent console ${errors === 1 ? "error" : "errors"}`),
      el(d, "div", "small preview-route", `Thread folder: ${evidence.worktree}`),
      summary,
    );
    const actions = el(d, "div", "row");
    const url = previewUrl(evidence.url);
    if (url && this.host.openPreview) actions.append(button(d, "Open preview", () => this.host.openPreview?.(url), "btn small"));
    const thread = this.state.thread;
    if (thread) actions.append(button(d, "Remove capture", () => this.wire.request({ op: "record_preview", thread, preview: null }), "btn small"));
    card.append(actions);
    this.previewCard = { evidence, element: card };
    return card;
  }

  /** The thread's PR: where it stands; a click opens it. */
  private prChip(pr: NonNullable<ThreadInfo["pr"]>): HTMLElement {
    const chip = button(this.doc, prText(pr), () => this.host.openUrl(pr.url), `chip pr pr-${prLabel(pr).tone}`);
    chip.title = pr.url;
    return chip;
  }

  /** Stop watching (×) beside an open PR's chip, or Watch PR once the person stopped it. */
  private watchButton(thread: string, watch: boolean): HTMLElement {
    const b = button(this.doc, watch ? "Watch PR" : "×", () => this.wire.request({ op: "pr_watch", cwd: this.host.cwd, thread, watch }), "chip pr-watch");
    b.title = watch ? "Watch this thread's PR again" : "Stop watching this thread's PR";
    return b;
  }

  /** The coordinator's threads, one card each: open it, or answer its question here. */
  private threadCards(cards: ChatCard[], chat: boolean): HTMLElement {
    const d = this.doc;
    const box = el(d, "div", "card threads");
    for (const c of cards) {
      const row = el(d, "div", `thread-card st-${c.status}${c.archived ? " archived" : ""}`);
      row.dataset.thread = c.id;
      const head = el(d, "div", "row");
      const state = c.archived ? "Archived" : statusLabel(c.status);
      head.append(el(d, "span", `dot st-${c.status}`), el(d, "span", "title ell", c.title), el(d, "span", "small", [state, c.progress].filter(Boolean).join(" · ")));
      if (c.model) {
        // The model's own name as the row says it; the whole reference on hover.
        const model = el(d, "span", "small model", this.models?.models.find((m) => m.ref === c.model)?.label ?? c.model.slice(c.model.lastIndexOf("/") + 1));
        model.title = c.model;
        head.append(model);
      }
      if (c.pr) head.append(this.prChip(c.pr));
      head.append(button(d, "Open", () => this.openThread(c.id), "btn small"));
      row.append(head);
      if (c.step && !c.archived) row.append(el(d, "div", "small step", c.step));
      if (c.question) {
        const q = c.question;
        row.append(el(d, "div", "q", q.text));
        const choices = el(d, "div", "row");
        q.options.forEach((option, i) =>
          choices.append(button(d, option, () => {
            const r = answer(c.cwd ?? this.host.cwd, c.id, option);
            if (r) this.wire.request(r);
          }, i === 0 ? "btn primary" : "btn")),
        );
        if (q.options.length === 0) choices.append(button(d, "Answer in the thread", () => this.openThread(c.id), "btn"));
        row.append(choices);
      }
      box.append(row);
    }
    if (chat) box.append(el(d, "div", "small hint", "Type @ and a thread to message that thread directly"));
    return box;
  }

  /** cedia's question and the plan, over the composer; drawn again only when either changed. */
  private renderPinned(): void {
    const todo = this.state.thread ? todoCard(this.state.info) : undefined;
    const ask = this.state.thread ? askCard(this.state.info) : undefined;
    const editing = this.editing?.thread === this.state.thread ? this.editing?.run.n : undefined;
    const drawn = JSON.stringify([this.state.thread, this.cwd, todo, ask, this.stepsOpen, editing]);
    if (drawn === this.drawnPinned) return;
    this.drawnPinned = drawn;
    const parts: HTMLElement[] = [];
    if (editing !== undefined) parts.push(this.editingCard(editing));
    if (todo) parts.push(this.todoCard(todo));
    if (ask) parts.push(this.askCard(ask));
    this.pinned.replaceChildren(...parts);
  }

  /**
   * The thread's plan: how far it is, as a count and a bar, and the step it is on; open, each step
   * with its mark. Folded by default so it takes one line over the composer.
   */
  private todoCard(todo: NonNullable<ReturnType<typeof todoCard>>): HTMLElement {
    const d = this.doc;
    const card = el(d, "details", "card todo");
    if (this.stepsOpen) card.setAttribute("open", "");
    card.addEventListener("toggle", () => {
      this.stepsOpen = (card as HTMLDetailsElement).open;
      this.drawnPinned = undefined;
    });
    const head = el(d, "summary", "ch");
    const now = todo.steps.find((s) => s.state === "doing") ?? todo.steps.find((s) => s.state !== "done");
    head.append(el(d, "span", "t", "Steps"), el(d, "span", "n m", todo.progress), el(d, "span", "now ell", now?.text ?? "All done"));
    head.setAttribute("aria-label", `Steps ${todo.progress}${now ? `, now: ${now.text}` : ""}`);
    const bar = el(d, "div", "bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el(d, "i");
    fill.style.width = `${Math.round((todo.done / todo.steps.length) * 100)}%`;
    bar.append(fill);
    const list = el(d, "ul", "steps");
    for (const step of todo.steps) {
      const li = el(d, "li", `step ${step.state}`);
      const mark = el(d, "span", "mark");
      mark.append(icon(d, step.state === "done" ? "check" : step.state === "doing" ? "spinner" : "pending"), el(d, "span", "vh", step.state === "done" ? "done: " : step.state === "doing" ? "doing: " : "to do: "));
      li.append(mark, el(d, "span", "t", step.text));
      list.append(li);
    }
    card.append(head, bar, list);
    return card;
  }

  /**
   * cedia's question: the choices it offered, the recommended first (marked so), each a button
   * that answers with its text; or a free answer typed in the composer.
   */
  private askCard(ask: NonNullable<ReturnType<typeof askCard>>): HTMLElement {
    if (ask.request) return this.projectCard(ask.request);
    const d = this.doc;
    const card = el(d, "div", "card ask");
    const label = el(d, "div", "lab");
    label.append(icon(d, "question"), el(d, "span", "", "cedia asks"));
    card.append(label, el(d, "div", "q", ask.question));
    const reply = (text: string) => {
      const r = answer(this.cwd, this.state.thread!, text, this.runChoices());
      if (r) this.wire.request(r);
    };
    const options = el(d, "div", "opts");
    ask.options.forEach((option, i) => {
      const b = button(d, option, () => reply(option), i === 0 ? "opt rec" : "opt");
      // The label is the answer sent; the tag beside it is only for the eye.
      if (i === 0) {
        const tag = el(d, "span", "rtag", "Recommended");
        tag.setAttribute("aria-hidden", "true");
        b.append(tag);
        b.setAttribute("aria-label", `${option} (recommended)`);
      }
      options.append(b);
    });
    if (ask.options.length) card.append(options);
    card.append(el(d, "div", "small", ask.options.length ? "Or type your own answer below" : "Type your answer below"));
    return card;
  }

  /**
   * cedia's add_project: what Allow changes, line by line, with the writer's reason. Allow has the
   * daemon carry out the request it reads from the thread file; Deny answers the thread, which
   * goes on without it. Nothing changes from the card alone.
   */
  private projectCard(r: ProjectAsk): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const card = el(d, "div", "card ask project");
    const label = el(d, "div", "lab");
    label.append(icon(d, "question"), el(d, "span", "", r.carry ? "cedia asks to move this chat to a project" : "cedia asks to add a project"));
    card.append(label, el(d, "div", "q", r.why));
    const list = el(d, "ul", "changes");
    for (const line of projectChanges(r)) list.append(el(d, "li", "", line));
    card.append(list);
    const options = el(d, "div", "opts");
    options.append(
      button(d, "Allow", () => this.wire.request(allowProject(this.cwd, thread)), "opt rec"),
      button(d, "Deny", () => {
        const a = answer(this.cwd, thread, "Deny. The owner did not allow it; go on without it.", this.runChoices());
        if (a) this.wire.request(a);
      }, "opt"),
    );
    card.append(options);
    return card;
  }

  /** The thread's items as drawn, its messages that started a run marked for Edit and Rewind. */
  private shownItems(locate?: (block: Block, row: number) => void): Item[] {
    const list = items(foldWork(withoutTriage(this.state.view.blocks as Block[]), this.viewMode, this.expandedSearchBlock), locate);
    const marked = withRuns(list, this.rewritable() ? (this.state.info?.runs ?? []) : []);
    this.marks = new Map(marked.flatMap((i): [number, RunMark][] => (i.k === "user" && i.run ? [[i.run.n, i.run]] : [])));
    return marked;
  }

  /**
   * Whether the open thread's messages offer Edit and Rewind: a thread at rest (cedia refuses to
   * rewind one at work, and a fork of one mid-run would miss its end), not a side chat or the
   * project chat, from a cedia that forks and rewinds.
   */
  private rewritable(): boolean {
    return !!this.state.thread && !this.sideOf && !this.chat && !isRunning(this.state) && this.can("threads.fork") && this.can("threads.restore-json");
  }

  /** Edit: the message's words go to the composer, and Send makes a new thread from just before it. */
  private editRun(run: RunMark): void {
    const thread = this.state.thread!;
    this.rewinding = undefined;
    this.editing = { thread, run, saved: this.editing?.saved ?? this.draft };
    this.input.value = run.text;
    // None named: the resent message keeps the run's own images (cedia names them in its fork).
    this.images = [];
    this.render();
    this.input.focus();
    this.input.setSelectionRange(this.input.value.length, this.input.value.length);
  }

  private cancelEdit(): void {
    const saved = this.editing?.saved;
    this.editing = undefined;
    this.input.value = saved?.text ?? "";
    this.images = [...(saved?.images ?? [])];
    this.render();
  }

  /** The edited message, sent as a new thread from just before its run; the thread it came from stays as it was. */
  private sendEdit(): void {
    const { thread, run } = this.editing!;
    const text = this.input.value.trim();
    if (!text) return;
    const permission = this.chosen.has("permission") ? this.choices.permission : threadPermission(this.state.info) ?? this.choices.permission;
    const request: Request = {
      op: "fork",
      cwd: this.cwd,
      thread,
      run: run.id,
      text,
      ...(this.chosen.has("model") && this.choices.model ? { model: this.choices.model } : {}),
      ...(permission ? { permission } : {}),
      ...(this.choices.effort ? { effort: this.choices.effort } : {}),
      ...(this.images.length ? { images: this.images } : {}),
    };
    this.editing = undefined;
    this.sent([request]);
  }

  private askRewind(run: RunMark): void {
    this.rewinding = { thread: this.state.thread!, run, busy: false };
    this.render();
  }

  /** The thread again from cedia's files, after a rewind took runs out of it. */
  private reload(): void {
    const id = this.state.thread!;
    const info = this.state.info;
    this.leave();
    this.state = { ...openState(this.host.cwd, id), ...(info ? { info, status: info.status } : {}) };
    this.wire.request({ op: "open", cwd: this.host.cwd, thread: id });
    this.wire.request({ op: "threads", cwd: this.host.cwd });
    this.readTurn(id);
    this.wire.request({ op: "review", cwd: this.cwd, thread: id });
  }

  /** Over the composer while it holds a message to resend: what Send does, and the way out. */
  private editingCard(n: number): HTMLElement {
    const d = this.doc;
    const card = el(d, "div", "card editing");
    const row = el(d, "div", "row");
    row.append(
      el(d, "span", "", `Editing message ${n}: Send starts a new thread from just before it, and this one stays as it is`),
      el(d, "span", "sp"),
      button(d, "Cancel", () => this.cancelEdit(), "btn small"),
    );
    card.append(row);
    return card;
  }

  /** Rewind, asked first: what goes, and cedia's refusal with Rewind anyway when it allows one. */
  private rewindCard(r: NonNullable<AgentPane["rewinding"]>): HTMLElement {
    const d = this.doc;
    const card = el(d, "div", "card rewind");
    card.append(el(d, "div", "", `Rewind to before message ${r.run.n}?`));
    card.append(el(d, "div", "small", "What came after it leaves the conversation, and the files the agent changed since go back as they were. Its words come back to the composer."));
    if (r.error) card.append(el(d, "div", "small warn", r.error));
    const row = el(d, "div", "row");
    const go = button(d, r.busy ? "Rewinding…" : r.force ? "Rewind anyway" : "Rewind", () => {
      this.rewinding = { ...r, busy: true };
      this.wire.request({ op: "rewind", cwd: this.cwd, thread: r.thread, n: r.run.n, ...(r.force ? { force: true } : {}) });
      this.render();
    }, "btn small primary");
    go.disabled = r.busy || (r.error !== undefined && !r.force);
    row.append(el(d, "span", "sp"), button(d, "Cancel", () => {
      this.rewinding = undefined;
      this.render();
    }, "btn small"), go);
    card.append(row);
    return card;
  }

  private runChoices(): { model?: string; permission?: string; effort?: string } {
    const { model, permission, effort } = this.choices;
    return { ...(model ? { model } : {}), ...(permission ? { permission } : {}), ...(effort ? { effort } : {}) };
  }

  private readTurn(thread: string): void {
    this.turn = { files: [], undone: false, busy: false, skipped: [] };
    this.wire.request({ op: "turn", cwd: this.cwd, thread });
  }

  private mergedCheckout(): boolean {
    return typeof this.pr === "object" && this.pr?.state === "merged" && this.pr.merged_checkout === true;
  }

  /**
   * Synara's edited-files card under the latest turn: what it changed, file by file, with Undo
   * (`cedia threads undo`: the files as they were before the turn) and Redo.
   */
  private turnCard(): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const t = this.turn;
    const card = el(d, "div", `card turn${t.undone ? " undone" : ""}`);
    const head = el(d, "div", "row");
    const title = el(d, "div", "edited");
    const added = t.files.reduce((n, f) => n + f.added, 0);
    const removed = t.files.reduce((n, f) => n + f.removed, 0);
    const counts = el(d, "div", "counts");
    counts.append(el(d, "span", "ok m", `+${added}`), el(d, "span", "bad m", `−${removed}`));
    title.append(el(d, "span", "", `${t.undone ? "Undid" : "Edited"} ${t.files.length} ${t.files.length === 1 ? "file" : "files"}`), counts);
    head.append(title, el(d, "span", "sp"));
    if (!this.mergedCheckout() && this.can("threads.restore-json")) {
      const restore = button(d, t.busy ? (t.undone ? "Redoing…" : "Undoing…") : t.undone ? "Redo" : "Undo", () => {
        this.turn = { ...this.turn, busy: true };
        this.wire.request({ op: "restore", cwd: this.cwd, thread, ...(t.undone ? { redo: true } : {}) });
        this.render();
      }, "btn small");
      restore.disabled = t.busy;
      restore.title = t.undone ? "Put the turn's changes back" : "Put these files back as they were before this turn";
      head.append(restore);
    }
    const review = this.state.review;
    card.append(head);
    for (const f of t.files) {
      const row = el(d, "div", "file");
      const name = review?.files.some((r) => r.path === f.path && !r.binary) && !t.undone ? button(d, f.path, () => this.host.openReview(thread, this.cwd, review, f.path), "link m ell") : el(d, "span", "m ell", f.path);
      row.append(name, el(d, "span", "ok m small", `+${f.added}`), el(d, "span", "bad m small", `−${f.removed}`));
      card.append(row);
    }
    if (t.skipped.length) card.append(el(d, "div", "small warn", `Left as they are, changed since the turn: ${t.skipped.join(", ")}`));
    return card;
  }

  private reviewCard(review: Review): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const sum = summarize(review.files);
    const merged = this.mergedCheckout();
    const card = el(d, "div", "card review");
    const head = el(d, "div", "row");
    // Synara's edited-files card: what changed as its title with the line counts under it, the
    // actions on its right, each file a row under a rule.
    const title = el(d, "div", "edited");
    const counts = el(d, "div", "counts");
    counts.append(el(d, "span", "ok m", `+${sum.added}`), el(d, "span", "bad m", `−${sum.removed}`));
    title.append(el(d, "span", "", `${sum.files} ${sum.files === 1 ? "file" : "files"} changed`), counts);
    head.append(title);
    if (merged) counts.append(el(d, "span", "small", "Merged"));
    else if (sum.pending) counts.append(el(d, "span", "small", `${sum.pending} to review`));
    // Spec §8.4: a stale hunk is said inline. Its lines were edited after the agent wrote them,
    // so accepting or rejecting it no longer applies.
    if (!merged && sum.stale) counts.append(el(d, "span", "small warn", `${sum.stale} changed since`));
    head.append(el(d, "span", "sp"));
    const hasTextDiff = review.files.some(file => !file.binary);
    if (hasTextDiff) head.append(button(d, "Review changes", () => this.host.openReview(thread, this.cwd, review), "btn primary"));
    if (hasTextDiff && this.host.openReviewWindow) head.append(button(d, "New window", () => this.host.openReviewWindow?.(thread, this.cwd, review)));
    const pending = review.files.flatMap((f) => f.hunks).filter((h) => h.state === "pending");
    if (!merged && pending.length) {
      head.append(button(d, "Accept all", () => {
        for (const h of pending) this.wire.request({ op: "decide", cwd: this.cwd, thread, hunk: h.id, decision: { decision: "accept" } });
      }, "btn"));
    }
    card.append(head);
    for (const file of review.files) {
      const row = el(d, "div", "file");
      if (file.binary) {
        row.append(el(d, "span", "m ell", file.path), el(d, "span", "small", "Binary file"));
        card.append(row);
        continue;
      }
      const name = button(d, file.path, () => this.host.openReview(thread, this.cwd, review, file.path), "link m ell");
      row.append(name, el(d, "span", "ok m small", `+${file.added}`), el(d, "span", "bad m small", `−${file.removed}`));
      const states = file.hunks.map((h) => h.state);
      const filePending = file.hunks.filter((h) => h.state === "pending");
      if (merged) {
        card.append(row);
        continue;
      }
      if (filePending.length) {
        row.append(
          button(d, "Accept", () => filePending.forEach((h) => this.wire.request({ op: "decide", cwd: this.cwd, thread, hunk: h.id, decision: { decision: "accept" } })), "btn small"),
          button(d, "Reject", () => filePending.forEach((h) => this.wire.request({ op: "decide", cwd: this.cwd, thread, hunk: h.id, decision: { decision: "reject", reason: "" } })), "btn small danger"),
        );
      } else if (states.length && states.every((s) => s === "stale")) {
        const tag = el(d, "span", "small warn", "Changed since");
        tag.title = "These lines were edited after the agent wrote them; there is nothing left to accept or reject";
        row.append(tag);
      } else if (states.length) {
        row.append(el(d, "span", "small", states.every((s) => s === "accepted") ? "Accepted" : states.every((s) => s === "rejected") ? "Rejected" : "Reviewed"));
      }
      card.append(row);
    }
    return card;
  }

  /**
   * The line comments: each one with its state, Resolve or Reopen, and Delete; Send all (Cmd+Enter
   * in the diff) sends the unsent and still-open ones as one message. Resolved ones go last.
   */
  private commentsCard(comments: NonNullable<ThreadState["notes"]>["comments"]): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const card = el(d, "div", "card comments");
    const head = el(d, "div", "row");
    head.append(el(d, "span", "", commentCount(comments)));
    if (comments.some(goesNext)) head.append(button(d, "Send all", () => this.wire.request(sendComments(this.cwd, thread)), "btn primary"));
    card.append(head);
    const order = [...comments].sort((a, b) => Number(stateOf(a) === "resolved") - Number(stateOf(b) === "resolved"));
    for (const c of order) {
      const state = stateOf(c);
      const row = el(d, "div", `file comment-${state}`);
      const at = button(d, `${c.path}:${c.line}`, () => this.state.review && this.host.openReview(thread, this.cwd, this.state.review, c.path, c.line), "link m ell");
      row.append(at, el(d, "span", "small ell", c.text), el(d, "span", "small state", stateLabel(c)));
      if (state === "open" || state === "sent") row.append(button(d, "Resolve", () => this.wire.request(setComments(thread, resolveComment(comments, c.id, true))), "btn small"));
      if (state === "resolved") row.append(button(d, "Reopen", () => this.wire.request(setComments(thread, resolveComment(comments, c.id, false))), "btn small"));
      row.append(button(d, "Delete", () => this.wire.request(setComments(thread, removeComment(comments, c.id))), "btn small"));
      card.append(row);
    }
    return card;
  }

  /**
   * The `/code-review` card: the findings by file, each with Fix this one and Dismiss; Walk
   * through steps the open ones in the diff, and Apply fixes asks the thread to fix them all.
   */
  private codeReviewCard(): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const notes = this.state.notes!;
    const card = el(d, "div", "card code-review");
    const head = el(d, "div", "row");
    head.append(el(d, "span", "", "Code review"));
    if (notes.reviewing) {
      card.append(head, el(d, "div", "small", "Reviewing what this thread changed…"));
      return card;
    }
    const review = reviewed(notes);
    if (!review) {
      const why = notes.review && "error" in notes.review ? notes.review.error : "";
      head.append(button(d, "Try again", () => this.wire.request({ op: "code_review", cwd: this.cwd, thread }), "btn small"));
      card.append(head, el(d, "div", "small bad", `Review failed: ${why}`));
      return card;
    }
    head.append(el(d, "span", "small", `${findingCount(notes)} · ${review.model}`));
    const open = openFindings(notes);
    const steps = walkSteps(notes);
    const fix = (findings: string[]) => this.wire.request({ op: "fix_findings", cwd: this.cwd, thread, findings });
    const busy = isRunning(this.state);
    if (steps.length && this.state.review) {
      const at = Math.max(0, steps.findIndex((f) => f.id === this.walking));
      const walk = () => {
        const step = steps[(this.walking === undefined ? 0 : at + 1) % steps.length]!;
        this.walking = step.id;
        this.host.openReview(thread, this.cwd, this.state.review!, step.path, step.line);
        this.render();
      };
      head.append(button(d, this.walking === undefined ? "Walk through" : `Next (${at + 1}/${steps.length})`, walk, "btn small"));
    }
    if (open.length && !busy) head.append(button(d, "Fix all", () => fix([]), "btn primary"));
    head.append(button(d, "Review again", () => this.wire.request({ op: "code_review", cwd: this.cwd, thread }), "btn small"));
    card.append(head);
    if (review.summary) card.append(el(d, "div", "small", review.summary));
    for (const group of byFile(notes)) {
      card.append(el(d, "div", "m small", group.path ?? "No file"));
      for (const { finding, dismissed } of group.rows) {
        const row = el(d, "div", dismissed ? "file finding dismissed" : this.walking === finding.id ? "file finding current" : "file finding");
        const text = typeof finding.line === "number" && finding.path && this.state.review
          ? button(d, finding.text, () => {
              this.walking = finding.id;
              this.host.openReview(thread, this.cwd, this.state.review!, finding.path!, finding.line!);
              this.render();
            }, "link ell")
          : el(d, "span", "ell", finding.text);
        row.append(text);
        if (dismissed) row.append(button(d, "Restore", () => this.wire.request({ op: "dismiss", thread, finding: finding.id, dismissed: false }), "btn small"));
        else {
          if (!busy) row.append(button(d, "Fix this one", () => fix([finding.id]), "btn small"));
          row.append(button(d, "Dismiss", () => this.wire.request({ op: "dismiss", thread, finding: finding.id, dismissed: true }), "btn small"));
        }
        card.append(row);
      }
    }
    return card;
  }

  /** The PR block: the thread's pull request, its conversation and checks, Review and Merge. */
  private prCard(view: PrView): HTMLElement {
    const thread = this.state.thread!;
    return prBlock(this.doc, view, this.prUi, {
      act: (action, label) => {
        this.prUi.busy = label;
        this.wire.request({ op: "pr_act", cwd: this.host.cwd, thread, action });
        this.render();
      },
      log: (run) => {
        this.prUi.log = this.prUi.log?.run === run ? undefined : { run };
        if (this.prUi.log) this.wire.request({ op: "pr_log", cwd: this.host.cwd, thread, run });
        this.render();
      },
      // The message waits in the composer for the person to send, or change first.
      fix: (text) => {
        this.input.value = text;
        this.input.focus();
        this.render();
      },
      openUrl: (url) => this.host.openUrl(url),
      ...(this.host.openPrPanel ? { openPanel: () => this.host.openPrPanel?.() } : {}),
      // The thread's own diff when it has one; else GitHub's, since this thread did not write it.
      openDiff: () => (this.state.review?.files.length ? this.host.openReview(thread, this.cwd, this.state.review) : this.host.openUrl(`${view.url}/files`)),
      redraw: () => this.render(),
    });
  }

  /** The Git card, from the branch chip: where the branch stands, and Pull and Push. */
  private gitCard(): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const card = el(d, "div", "card git");
    const git = this.git;
    if (git === undefined) {
      card.append(el(d, "div", "small", "Reading git…"));
      return card;
    }
    if (typeof git === "string") {
      card.append(el(d, "div", "small bad", git));
      return card;
    }
    card.append(el(d, "div", "m ell", branchLine(git)));
    const pending = pendingLine(git);
    if (pending) card.append(el(d, "div", "small", pending));
    if (git.rebasing) card.append(el(d, "div", "small warn", "A rebase stopped part way here. Finish or abort it in Source Control before the next run."));
    if (this.gitFetching) card.append(el(d, "div", "small m", "Fetching from origin…"));
    else if (git.fetch_error) card.append(el(d, "div", "small warn", `Couldn't fetch, so these counts may be old: ${git.fetch_error}`));
    // One button for the next step, after Synara's git control, and the rest under its chevron.
    const pr = (this.pr && typeof this.pr === "object") ? this.pr : this.state.info?.pr;
    const prOpen = pr?.state === "open" ? pr : undefined;
    const ctx: QuickContext = {
      ...(this.gitBusy ? { busy: this.gitBusy } : {}),
      // Commit as the receipt does (`cedia commit` drafts the message). The commit card under the
      // turn offers it already when it shows: one Commit on screen.
      canCommit: this.ship.commit.step === "idle" && !isRunning(this.state) && this.can("commit") && !this.shipShown(),
      canPr: this.can("pr") && this.ship.pr.step === "idle" && !isRunning(this.state),
      hasPr: Boolean(prOpen),
    };
    const run = (kind: Exclude<QuickAction["kind"], "hint">) => {
      this.gitMore = false;
      if (kind === "pull" || kind === "push") {
        this.gitBusy = kind;
        this.wire.request({ op: "git_action", cwd: this.host.cwd, thread, action: kind });
      } else if (kind === "commit" || kind === "pr") {
        const r = kind === "commit" ? startCommit(this.ship, this.cwd, thread) : startPr(this.ship, this.cwd, thread);
        this.ship = r.ship;
        this.wire.request(r.request);
      } else if (prOpen) {
        this.host.openUrl(prOpen.url);
      }
      this.render();
    };
    const primary = quickAction(git, ctx);
    const more = moreActions(git, ctx, primary);
    const row = el(d, "div", "row quick");
    const main = button(d, primary.label, () => {
      if (primary.kind !== "hint") run(primary.kind);
    }, "btn small primary quick-main");
    if (primary.kind === "hint") {
      main.disabled = true;
      main.title = primary.hint;
      if (this.gitBusy) main.setAttribute("aria-busy", "true");
    }
    row.append(main);
    if (more.length || this.host.openSourceControl) {
      const chevron = button(d, "", () => {
        this.gitMore = !this.gitMore;
        this.render();
      }, "btn small quick-more");
      chevron.append(icon(d, "chevron"));
      chevron.setAttribute("aria-label", "More git actions");
      chevron.setAttribute("aria-expanded", String(this.gitMore));
      row.append(chevron);
    }
    if (primary.kind === "hint" && !this.gitBusy) row.append(el(d, "span", "small m", primary.hint));
    card.append(row);
    if (this.gitMore) {
      const menu = el(d, "div", "quick-menu");
      menu.setAttribute("role", "menu");
      for (const kind of more) menu.append(button(d, MORE_LABEL[kind], () => run(kind), "btn small menu-item"));
      if (this.host.openSourceControl) menu.append(button(d, "Source Control", () => this.host.openSourceControl!(this.cwd), "btn small menu-item"));
      for (const item of Array.from(menu.children)) item.setAttribute("role", "menuitem");
      card.append(menu);
    }
    return card;
  }

  /** The commit card shows: the thread at rest with files to review, or a commit under way. */
  private shipShown(): boolean {
    return Boolean(this.state.thread && !isRunning(this.state) && ((this.state.review && this.state.review.files.length > 0) || this.ship.commit.step !== "idle" || this.ship.pr.step !== "idle"));
  }

  private shipCard(): HTMLElement {
    const d = this.doc;
    const thread = this.state.thread!;
    const card = el(d, "div", "card ship");
    const go = (r: { ship: Ship; request?: Request }) => {
      this.ship = r.ship;
      if (r.request) this.wire.request(r.request);
      this.render();
    };
    const c = this.ship.commit;
    const p = this.ship.pr;
    switch (c.step) {
      case "idle":
        if (this.can("commit")) card.append(button(d, "Commit", () => go(startCommit(this.ship, this.cwd, thread)), "btn primary"));
        break;
      case "drafting":
        card.append(el(d, "div", "small", "Drafting the commit message…"));
        break;
      case "draft": {
        const message = el(d, "textarea", "input msg");
        message.value = c.message;
        message.rows = 4;
        message.addEventListener("change", () => (this.ship = editDraft(this.ship, { message: message.value })));
        card.append(message);
        for (const file of c.files) {
          const label = el(d, "label", "row small m");
          const box = el(d, "input");
          box.type = "checkbox";
          box.checked = c.chosen.includes(file);
          box.addEventListener("change", () => {
            const now = this.ship.commit.step === "draft" ? this.ship.commit.chosen : [];
            this.ship = editDraft(this.ship, { chosen: box.checked ? [...now, file] : now.filter((f) => f !== file) });
          });
          label.append(box, el(d, "span", "", file));
          card.append(label);
        }
        const row = el(d, "div", "row");
        row.append(
          button(d, "Commit", () => {
            this.ship = editDraft(this.ship, { message: message.value });
            go(confirmCommit(this.ship, this.cwd, thread));
          }, "btn primary"),
          button(d, "Cancel", () => go({ ship: cancel(this.ship, "commit") })),
        );
        if (c.branch) row.append(el(d, "span", "small m", c.branch));
        card.append(row);
        break;
      }
      case "committing":
        card.append(el(d, "div", "small", "Committing…"));
        break;
      case "committed":
        card.append(el(d, "div", "ok", `✓ ${c.commit.slice(0, 7)} ${c.subject}`));
        break;
      case "failed":
        card.append(el(d, "div", "bad", c.error), button(d, "Try again", () => go(startCommit(cancel(this.ship, "commit"), this.cwd, thread))));
        break;
    }
    if (this.can("pr") && (c.step === "committed" || c.step === "idle")) {
      switch (p.step) {
        case "idle":
          card.append(button(d, "Open PR", () => go(startPr(this.ship, this.cwd, thread))));
          break;
        case "checking":
          card.append(el(d, "div", "small", "Checking where the PR would go…"));
          break;
        case "plan": {
          const row = el(d, "div", "row");
          row.append(
            el(d, "span", "small", `Push ${p.branch}${p.base ? ` and open a PR into ${p.base}` : " and open a PR"}`),
            button(d, "Open it", () => go(confirmPr(this.ship, this.cwd, thread)), "btn primary"),
            button(d, "Cancel", () => go({ ship: cancel(this.ship, "pr") })),
          );
          card.append(row);
          break;
        }
        case "blocked":
          card.append(el(d, "div", "small bad", `Can't open a PR: ${p.reason}`));
          break;
        case "opening":
          card.append(el(d, "div", "small", "Pushing and opening the PR…"));
          break;
        case "opened":
          card.append(p.url ? button(d, `PR: ${p.url}`, () => this.host.openUrl(p.url!), "link") : el(d, "div", "ok", `✓ Opened a PR from ${p.branch}`));
          break;
        case "failed":
          card.append(el(d, "div", "bad", p.error));
          break;
      }
    }
    return card;
  }

  private renderQueue(): void {
    const d = this.doc;
    const thread = this.state.thread;
    const waiting = thread ? queued(this.state.info) : [];
    const drawn = JSON.stringify([thread, this.cwd, waiting, this.asking?.thread, this.asking?.cost, this.asking?.text]);
    if (drawn === this.drawnQueue) return;
    this.drawnQueue = drawn;
    this.queue.replaceChildren();
    if (this.asking?.cost && this.asking.thread === thread) this.queue.append(this.coldBanner(this.asking.cost, this.asking.text));
    if (!thread || waiting.length === 0) return;
    const target = { cwd: this.cwd, thread };
    // cedia shows a queued message to the model at the run's next step (after the tool calls in
    // flight), so the run is steered without being stopped.
    this.queue.append(el(d, "div", "small", `${waiting.length} message${waiting.length === 1 ? " goes" : "s go"} in at the next step`));
    for (const q of waiting) {
      const row = el(d, "div", "queued row");
      row.append(
        el(d, "span", "ell", q.text),
        button(d, "Edit", () => {
          const r = editQueued(q, target);
          this.wire.request(r.request);
          this.input.value = r.draft.text;
          this.input.focus();
        }, "btn small"),
        button(d, "Stop and send", () => {
          const r = sendNow(q, target, this.choices);
          for (const req of r.now) this.wire.request(req);
          this.then = r.then;
        }, "btn small"),
        button(d, "×", () => this.wire.request(dropQueued(q, target)), "btn small"),
      );
      this.queue.append(row);
    }
  }

  /** The cold-cache question over the composer: what each way costs, the cheaper one first. */
  private coldBanner(cost: ResumeCost, text: string): HTMLElement {
    const d = this.doc;
    const lines = coldLines(cost);
    const box = el(d, "div", "cold");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "This thread's cache expired");
    const actions = el(d, "div", "row");
    actions.append(
      button(d, "New session (recommended)", () => this.answerCold("fresh"), "btn small primary"),
      button(d, "Whole context", () => this.answerCold("keep"), "btn small"),
      button(d, "Cancel", () => this.answerCold("cancel"), "btn small"),
    );
    box.append(el(d, "div", "small", `${lines.state}. ${lines.whole}. ${lines.fresh}.`), el(d, "div", "ell held", text.trim()), actions);
    return box;
  }

  private renderPopup(): void {
    const d = this.doc;
    this.popup.replaceChildren();
    this.popup.hidden = this.completions.length === 0;
    this.completions.forEach((c, i) => {
      const row = el(d, "div", i === this.picked ? "opt on" : "opt");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === this.picked));
      row.append(el(d, "span", "m", c.label));
      if (c.detail) row.append(el(d, "span", "small ell", c.detail));
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.take(c);
      });
      this.popup.append(row);
    });
  }

  /** A side chat's header: what it is beside, and its state; it moves to no other thread. */
  private sideTopRow(): HTMLElement {
    const d = this.doc;
    const label = el(d, "span", "side-label");
    label.textContent = `Side chat · ${this.sideOf!.title}`;
    label.title = "Read-only: it sees the thread as it stood, changes nothing, and is thrown away when closed";
    const top = el(d, "div", "r1");
    top.append(label, ...this.statusPill());
    return top;
  }

  private sideMetaRow(): HTMLElement {
    const d = this.doc;
    const meta = el(d, "div", "r2");
    const ring = this.contextRing();
    if (ring) meta.append(ring);
    meta.append(el(d, "span", "sp"), this.viewButton());
    return meta;
  }

  private openPicker(): void {
    this.picker = true;
    this.pickerQuery = "";
    this.renderComposer();
    this.root.querySelector<HTMLInputElement>(".model-picker input")?.focus();
  }

  private closePicker(focusComposer = false): void {
    if (!this.picker) return;
    this.picker = false;
    this.renderComposer();
    if (focusComposer) this.input.focus();
  }

  /** The model picker's panel over the composer, from the two selects it stands for. */
  private renderPicker(model: HTMLSelectElement | undefined, effort: HTMLSelectElement | undefined): void {
    const composer = this.input.parentElement!;
    composer.querySelector(":scope > .model-picker")?.remove();
    if (!this.picker || !model || !this.models) return;
    const choose = (s: HTMLSelectElement, value: string) => {
      s.value = value;
      this.picker = false;
      s.dispatchEvent(new Event("change"));
      this.input.focus();
    };
    const panel = modelPicker(this.doc, {
      models: pickerModels(this.models),
      model: model.value,
      efforts: effort ? [...effort.options].map((o) => ({ value: o.value, label: o.textContent ?? o.value })) : [],
      effort: effort?.value ?? "",
      query: this.pickerQuery,
      tab: this.pickerTab,
      onTab: (t) => {
        this.pickerTab = t;
        this.renderComposer();
      },
      onQuery: (q) => {
        this.pickerQuery = q;
        this.renderComposer();
        const field = this.root.querySelector<HTMLInputElement>(".model-picker input");
        field?.focus();
        field?.setSelectionRange(q.length, q.length);
      },
      onModel: (v) => choose(model, v),
      // The picker stays open on an effort, as Synara's does, and its slider moves in place: the
      // choice is kept without drawing the composer again, and the chip's label follows.
      onEffort: (v) => {
        if (!effort) return;
        effort.value = v;
        this.choices.effort = v || undefined;
        this.chosen.add("effort");
        const shown = effort.selectedOptions[0]?.textContent ?? "";
        const pill = this.chips.querySelector<HTMLElement>(".pill.model");
        if (pill) pill.title = pill.title.replace(/(Effort \([^)]*\): ).*$/, `$1${shown}`);
        // Drawn as it stands: the next notice leaves the slider in the person's hand.
        this.drawnComposer = this.composerSignature();
      },
      onClose: () => this.closePicker(true),
    });
    composer.append(panel);
  }

  /** Everything the composer's attachments, chips and model picker are drawn from. */
  private composerSignature(): string {
    const info = this.state.info;
    return JSON.stringify([
      this.sideOf?.title,
      this.state.thread,
      this.images,
      [...this.labels],
      this.capabilities,
      this.choicesSeen,
      this.choices,
      [...this.chosen],
      this.picker,
      this.pickerQuery,
      this.pickerTab,
      this.state.thread ? currentModel(this.state.view.blocks as Block[], info) : undefined,
      this.state.thread ? threadPermission(info) : undefined,
    ]);
  }

  /** A composer picker as a pill: an icon, the native select (keyboard and VoiceOver as is), a chevron. */
  private pill(select: HTMLSelectElement, name: IconName | undefined, cls: string): HTMLElement {
    const d = this.doc;
    const pill = el(d, "label", `pill ${cls}`);
    // Its value too: in a narrow pane the pill is its icon alone, and its hover says what it is set to.
    const shown = select.selectedOptions[0]?.textContent;
    pill.title = shown ? `${select.title}: ${shown}` : select.title;
    if (name) pill.append(icon(d, name));
    pill.append(select, icon(d, "chevron"));
    return pill;
  }

  /**
   * The send button as the click would act: Stop while a run goes and nothing is typed, Queue
   * while it goes, else Send. Drawn again on each keystroke, so it never says Stop over a draft.
   */
  private renderSend(): void {
    this.scheduleDraftSave();
    const d = this.doc;
    const running = isRunning(this.state);
    const stop = running && isEmpty(this.draft);
    const word = stop ? "Stop" : running ? "Queue" : "Send";
    if (this.sendButton.getAttribute("aria-label") === word && this.sendButton.dataset.idle === String(isEmpty(this.draft))) return;
    this.sendButton.replaceChildren(icon(d, stop ? "stop" : "send"), el(d, "span", "vh", word));
    this.sendButton.setAttribute("aria-label", word);
    this.sendButton.dataset.idle = String(isEmpty(this.draft));
    this.sendButton.title = stop ? "Stop the run" : running ? "Queue for the agent's next turn" : "Send (Enter)";
    this.sendButton.className = stop ? "send stop" : isEmpty(this.draft) ? "send idle" : "send";
  }

  private renderComposer(): void {
    const d = this.doc;
    const running = isRunning(this.state);
    this.input.placeholder = running ? "Your message waits for the agent's next turn" : this.sideOf ? "Ask about this thread: read-only, and nothing here goes back to it" : this.state.thread ? "Continue this thread · @ files · / commands" : "Ask anything · @ files · / commands";
    this.renderSend();
    const drawn = this.composerSignature();
    if (drawn === this.drawnComposer) return;
    this.drawnComposer = drawn;
    this.attachments.replaceChildren(
      ...this.images.map((path) => {
        const chip = el(d, "span", "tag");
        chip.title = path;
        chip.append(el(d, "span", "ell", this.labels.get(path) ?? path.split("/").pop() ?? path), button(d, "×", () => {
          this.images = this.images.filter((p) => p !== path);
          this.renderComposer();
        }, "x"));
        return chip;
      }),
    );
    // Synara's composer row: attach (+) and the permission at the start, the model and its effort
    // at the end beside send.
    const start: HTMLElement[] = [];
    const end: HTMLElement[] = [];
    if (this.can("images")) {
      const video = this.takesVideo();
      const attach = video ? "Attach image or video" : "Attach image";
      const pick = button(d, "", () => this.host.pickImages(video).then((paths) => this.attach(paths), () => {}), "ib attach");
      pick.title = attach;
      pick.setAttribute("aria-label", attach);
      pick.append(icon(d, "plus"));
      start.push(pick);
    }
    const pick = <K extends "model" | "permission" | "effort">(key: K) => (value: string) => {
      this.choices[key] = value || undefined;
      this.chosen.add(key);
      this.renderComposer();
    };
    if (this.models) {
      const threadModel = this.state.thread && !this.chosen.has("model") ? currentModel(this.state.view.blocks as Block[], this.state.info) : undefined;
      const shown = threadModel ?? this.choices.model ?? "";
      const s = select(d, modelOptions(this.models, shown), shown === this.models.default ? "" : shown, pick("model"), "chip");
      s.dataset.chip = "model";
      s.title = `Model (${this.keyOf("cedian.modelMenu")})`;
      const modelPill = this.pill(s, "model", "model");
      // The chip names the model alone. A provider it shares the label with ("· opencode-go") is
      // in its hover and the picker: the chip cut it to "opencod…" (audit 2026-12-03).
      const chosen = s.selectedOptions[0];
      if (chosen?.textContent?.includes(" · ")) chosen.textContent = chosen.textContent.slice(0, chosen.textContent.indexOf(" · "));
      // The chip opens the model picker; the selects inside stay for the keys and the tests.
      modelPill.addEventListener("click", (ev) => {
        ev.preventDefault();
        if (this.picker) this.closePicker();
        else this.openPicker();
      });
      modelPill.setAttribute("role", "button");
      modelPill.setAttribute("aria-haspopup", "dialog");
      modelPill.setAttribute("aria-expanded", String(this.picker));
      end.push(modelPill);
      let effortSelect: HTMLSelectElement | undefined;
      const entry = this.models.models.find((m) => m.ref === (shown || this.models!.default));
      if (entry?.effort) {
        const levels = entry.effortLevels?.length ? entry.effortLevels : EFFORTS;
        const effort = this.choices.effort ?? "";
        const e = select(d, effortOptions(levels, entry.defaultEffort), effort === entry.defaultEffort ? "" : effort, pick("effort"), "chip");
        e.dataset.chip = "effort";
        e.title = `Effort (${this.keyOf("cedian.effortMenu")})`;
        // One chip for both, as Synara's model picker: the model, a bolt and the effort, one chevron.
        modelPill.classList.add("merged");
        modelPill.lastElementChild?.before(icon(d, "bolt"), e);
        modelPill.title = `${modelPill.title} · ${e.title}: ${e.selectedOptions[0]?.textContent ?? ""}`;
        effortSelect = e;
      }
      this.renderPicker(s, effortSelect);
    }
    if (this.permissions && !this.sideOf) {
      const threadMode = this.state.thread && !this.chosen.has("permission") ? threadPermission(this.state.info) : undefined;
      const s = select(d, this.permissions.modes.map((m) => ({ value: m.mode, label: m.label, title: m.description })), threadMode ?? this.choices.permission ?? this.permissions.default, pick("permission"), "chip");
      s.dataset.chip = "permission";
      s.title = `Permission (${this.keyOf("cedian.permissionMenu")})`;
      // The mode that may write anywhere in the project reads in the warning colour, as Synara's
      // "Full access" does.
      const mode = threadMode ?? this.choices.permission ?? this.permissions.default;
      start.push(this.pill(s, "shield", mode === "workspace" ? "permission wide" : "permission"));
    }
    if (!this.state.thread) {
      const label = el(d, "label", "chip check");
      label.title = "Start the thread in a new git worktree";
      const box = el(d, "input");
      box.type = "checkbox";
      box.checked = this.choices.worktree;
      box.addEventListener("change", () => {
        this.choices.worktree = box.checked;
        this.drawnComposer = this.composerSignature();
      });
      label.append(box, el(d, "span", "", "New worktree"));
      start.push(label);
    }
    this.chips.replaceChildren(...start, el(d, "span", "sp"), ...end);
  }
}
