// @vitest-environment happy-dom
// The live pane against a fake daemon: what it asks for, and what it draws from the answers.
import { describe, expect, it, vi } from "vitest";
import type { Notice, Request, Review, ThreadInfo } from "../protocol/wire";
import { AgentPane, CHAT, modelOptions, STARTERS, threadList, threadSearch, type PaneHost } from "./pane";

function setup(over: Partial<PaneHost> = {}) {
  const sent: Request[] = [];
  let listener: (n: Notice) => void = () => {};
  const opened: string[] = [];
  const host: PaneHost = {
    cwd: "/r",
    files: async () => ["src/main.ts", "README.md"],
    pickImages: async () => ["/tmp/shot.png"],
    openReview: (thread, _cwd, _review, file) => opened.push(`${thread}:${file ?? "*"}`),
    openUrl: () => {},
    ...over,
  };
  const pane = new AgentPane(document, { request: (r) => sent.push(r), onAny: (l) => ((listener = l), () => {}) }, host);
  document.body.replaceChildren(pane.root);
  return { pane, sent, emit: (n: Notice) => listener(n), opened, last: () => sent.at(-1) };
}

const info = (over: Partial<ThreadInfo>): ThreadInfo => ({ id: "t-1", title: "Fix sum", task: "fix", archived: false, messages: [], pending: [], sessions: [], state: "done", status: "done", updated_at: "2026-10-28T10:00:00Z", ...over }) as ThreadInfo;
const type = (pane: AgentPane, text: string) => {
  pane.composer.value = text;
  pane.composer.setSelectionRange(text.length, text.length);
  pane.composer.dispatchEvent(new Event("input"));
};
const enter = (pane: AgentPane) => pane.composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
const tick = () => new Promise((r) => setTimeout(r, 0));
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const buttons = (root: HTMLElement, text: string) => [...root.querySelectorAll("button")].filter((b) => b.textContent === text);
const labelled = (root: HTMLElement, name: string) => [...root.querySelectorAll("button")].filter((b) => b.getAttribute("aria-label") === name);

describe("agent pane", () => {
  it("offers a keyboard-accessible way back to the latest message and resumes following", () => {
    const { pane, emit } = setup();
    const log = pane.root.querySelector<HTMLElement>(":scope > .log")!;
    Object.defineProperties(log, { clientHeight: { value: 200 }, scrollHeight: { value: 800 } });
    const jump = pane.root.querySelector<HTMLButtonElement>('button[aria-label="Jump to latest message"]')!;
    expect(jump.hidden).toBe(true);
    pane.openThread("t-1");
    emit({ kind: "caught", thread: "t-1" });
    log.scrollTop = 80;
    log.dispatchEvent(new Event("scroll"));
    expect(jump.hidden).toBe(false);
    jump.focus();
    jump.click();
    expect(log.scrollTop).toBe(800);
    expect(jump.hidden).toBe(true);
    expect(document.activeElement).toBe(log);
    pane.dispose();
  });

  it("opens the exact transcript search result when an earlier answer has the same text", () => {
    const { pane, emit } = setup();
    pane.revealTranscriptSearch({ thread: "t-1", block: 2, query: "duplicate" });
    emit({ kind: "blocks", thread: "t-1", from: 0, run_cost: 0, blocks: [
      { kind: "text", text: "Duplicate match", streaming: false },
      { kind: "thinking", text: "hidden", streaming: false, ms: null },
      { kind: "text", text: "Duplicate match", streaming: false },
    ] });
    emit({ kind: "caught", thread: "t-1" });
    const matches = [...pane.root.querySelectorAll(".ans")];
    expect(matches).toHaveLength(2);
    expect(pane.root.querySelector("[data-transcript-search-hit]")).toBe(matches[1]);
    pane.dispose();
  });

  it("reveals an old answer inside collapsed work without changing the view mode", () => {
    const { pane, emit } = setup();
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, run_cost: 0, blocks: [
      { kind: "user", text: "Investigate", images: [] },
      { kind: "thinking", text: "hidden", streaming: false, ms: null },
      { kind: "text", text: "Historical result", streaming: false },
      { kind: "text", text: "Final result", streaming: false },
      { kind: "result", subtype: "success", text: "Final result", cost_usd: 0, turns: 1, wall_ms: 2000, evidence: null },
      ...Array.from({ length: 300 }, (_, index) => ({ kind: "text" as const, text: String(index), streaming: false })),
    ] });
    emit({ kind: "caught", thread: "t-1" });
    expect(pane.root.textContent).not.toContain("Historical result");
    pane.revealTranscriptSearch({ thread: "t-1", block: 2, query: "historical result" });
    expect(pane.root.querySelector("[data-transcript-search-hit]")?.textContent).toContain("Historical result");
    expect(pane.root.querySelector(".think")).toBeNull();
    pane.dispose();
  });

  it("explains a stale transcript hit instead of jumping to another matching answer", () => {
    const { pane, emit } = setup();
    pane.revealTranscriptSearch({ thread: "t-1", block: 3, query: "duplicate" });
    emit({ kind: "blocks", thread: "t-1", from: 0, run_cost: 0, blocks: [
      { kind: "text", text: "Duplicate match", streaming: false },
    ] });
    emit({ kind: "caught", thread: "t-1" });
    expect(pane.root.querySelector("[data-transcript-search-hit]")).toBeNull();
    expect(pane.root.textContent).toContain("The original message has changed");
    pane.dispose();
  });

  it("renders saved preview evidence and reopens its local page", () => {
    const opened: string[] = [];
    const { pane, emit, last } = setup({ openPreview: url => opened.push(url) });
    pane.openThread("t-1");
    emit({ kind: "preview_evidence", thread: "t-1", preview: {
      url: "http://localhost:3000/settings", worktree: "/work/task", width: 390, height: 844,
      consoleErrors: 2, screenshot: "/9j/2Q==",
    } });
    const card = pane.root.querySelector(".preview-evidence")!;
    expect(card.textContent).toContain("390 × 844");
    expect(card.textContent).toContain("2 recent console errors");
    expect(card.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,/9j/2Q==");
    (card.querySelector("button") as HTMLButtonElement).click();
    expect(opened).toEqual(["http://localhost:3000/settings"]);
    buttons(card as HTMLElement, "Remove capture")[0]!.click();
    expect(last()).toEqual({ op: "record_preview", thread: "t-1", preview: null });
    emit({ kind: "preview_evidence", thread: "t-1", preview: null });
    expect(pane.root.querySelector(".preview-evidence")).toBeNull();
    pane.dispose();
  });

  it("never saves an in-flight preview to a different thread", () => {
    const { pane, emit, sent } = setup();
    pane.openThread("t-1");
    expect(pane.previewRecorder()).toBeUndefined();
    emit({ kind: "caught", thread: "t-1" });
    const record = pane.previewRecorder()!;
    const capture = { url: "http://localhost/", width: 390, height: 844, consoleErrors: 0, screenshot: "/9j/2Q==" };
    record(capture);
    expect(sent).toContainEqual({ op: "record_preview", thread: "t-1", preview: { ...capture, worktree: "/r" } });
    pane.openThread("t-2");
    expect(() => record(capture)).toThrow("The thread changed");
    expect(sent.filter(r => r.op === "record_preview")).toHaveLength(1);
    pane.dispose();
  });
  it("offers a new thread a few ways to start, each filling the composer without sending", () => {
    const { pane, sent } = setup();
    const starters = [...pane.root.querySelectorAll<HTMLButtonElement>(".starters .starter")];
    expect(starters.map((b) => b.textContent)).toEqual([...STARTERS]);
    starters[1]!.click();
    expect(pane.root.querySelector("textarea")!.value).toBe("Review my changes");
    expect(sent.filter((r) => r.op === "prompt" || r.op === "send")).toEqual([]);
  });

  it("coalesces text notices into one DOM mutation per frame", async () => {
    const { pane, emit } = setup();
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "text", text: "one", streaming: true }], run_cost: 0 });
    const answer = pane.root.querySelector(".ans")!;
    emit({ kind: "text", thread: "t-1", index: 0, append: " two" });
    emit({ kind: "text", thread: "t-1", index: 0, append: " three" });
    expect(answer.textContent).toBe("one");
    await frame();
    expect(answer.textContent).toBe("one two three");
    pane.dispose();
  });
  it("restores the same old message and offset after switching away and back", () => {
    const { pane, emit } = setup();
    const log = pane.root.querySelector<HTMLElement>(".log")!;
    Object.defineProperties(log, { scrollHeight: { value: 5000 }, clientHeight: { value: 100 } });
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this === log) return new DOMRect(0, 0, 300, 100);
      const messages = [...log.querySelectorAll(".ubub")];
      const descendants = this.classList.contains("history-batch") ? [...this.querySelectorAll(".ubub")] : [this.closest(".ubub")!];
      const first = messages.indexOf(descendants[0]!);
      return first < 0 ? new DOMRect() : new DOMRect(0, first * 20 - log.scrollTop, 300, descendants.length * 20);
    });
    const message = (text: string) => ({ kind: "user" as const, text, images: [] });
    const history = Array.from({ length: 230 }, (_, index) => message(`Message ${index}`));
    const load = (blocks: typeof history) => {
      emit({ kind: "blocks", thread: "t-1", from: 0, blocks, run_cost: 0 });
      emit({ kind: "caught", thread: "t-1" });
    };
    try {
      pane.openThread("t-1");
      load(history);
      pane.root.querySelector<HTMLButtonElement>(".earlier")!.click();
      expect(log.querySelector(".ubub")?.textContent).toContain("Message 0");
      log.scrollTop = 7;
      pane.openThread("t-2");
      pane.openThread("t-1");
      load([message("An older message arrived"), ...history]);
      const original = [...log.querySelectorAll(".ubub")].find((node) => node.textContent === "Message 0");
      expect(original?.getBoundingClientRect().top).toBe(-7);
      expect(log.scrollTop).toBe(27);
    } finally {
      pane.dispose();
      geometry.mockRestore();
    }
  });

  it("restores the matching composer draft and clears it when sent", () => {
    const { pane, sent, emit } = setup({ draftSlot: "project" });
    expect(sent).toContainEqual({ op: "load_draft", cwd: "/r", slot: "project" });
    emit({ kind: "composer_draft", cwd: "/elsewhere", slot: "project", draft: { text: "other", images: [] } });
    expect(pane.composer.value).toBe("");
    const draft = { text: "unfinished", images: ["/tmp/shot.png"] };
    emit({ kind: "composer_draft", cwd: "/r", slot: "project", draft });
    expect(pane.composer.value).toBe(draft.text);
    expect(pane.root.querySelector(".attachments")?.textContent ?? pane.root.textContent).toContain("shot.png");
    expect(sent.some(r => r.op === "save_draft")).toBe(false);
    enter(pane);
    expect(sent).toContainEqual({ op: "save_draft", cwd: "/r", slot: "project", draft: null });
  });

  it("keeps typing that happens before the saved draft arrives", () => {
    const { pane, sent, emit } = setup({ draftSlot: "project" });
    type(pane, "new text");
    emit({ kind: "composer_draft", cwd: "/r", slot: "project", draft: { text: "older", images: [] } });
    expect(pane.composer.value).toBe("new text");
    expect(sent.some((r) => r.op === "save_draft")).toBe(false);
    // Saved once the typing pauses, or at once when the composer loses focus.
    pane.composer.dispatchEvent(new Event("blur"));
    expect(sent).toContainEqual({ op: "save_draft", cwd: "/r", slot: "project", draft: { text: "new text", images: [] } });
  });

  it("watches the project's threads and starts a new one in a worktree", () => {
    const { pane, sent, emit, last } = setup();
    expect(sent).toEqual([{ op: "threads", cwd: "/r" }, { op: "commands", cwd: "/r" }]);
    emit({ kind: "choices", models: { default: "anthropic/claude-opus-5-5", models: [{ ref: "anthropic/claude-opus-5-5", label: "Opus", provider: "anthropic", available: true, contextWindow: 200000, effort: true, effortLevels: ["low", "high"] }], modes: [] }, permissions: { default: "workspace", modes: [{ mode: "read-only", label: "อ่าน", description: "" }, { mode: "workspace", label: "แก้ได้", description: "" }, { mode: "auto", label: "auto", description: "" }, { mode: "plan", label: "plan", description: "" }] } });
    const perm = pane.root.querySelector<HTMLSelectElement>('select[data-chip="permission"]')!;
    expect([...perm.options].map((o) => o.value)).toEqual(["read-only", "workspace", "auto", "plan"]);
    perm.value = "auto";
    perm.dispatchEvent(new Event("change"));
    const worktree = pane.root.querySelector<HTMLInputElement>(".chip.check input")!;
    worktree.checked = true;
    worktree.dispatchEvent(new Event("change"));
    type(pane, "add a test");
    enter(pane);
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "add a test", thread: null, worktree: true, permission: "auto" });
    expect(pane.composer.value).toBe("");
    emit({ kind: "preparing", cwd: "/r", step: "Creating worktree" });
    expect(pane.root.textContent).toContain("Creating worktree");
    emit({ kind: "started", cwd: "/r", thread: "t-9" });
    expect(pane.thread).toBe("t-9");
    expect(last()).toEqual({ op: "threads", cwd: "/r" });
  });

  it("draws a thread, queues while it runs, and reviews when it ends", () => {
    const { pane, emit, last, opened } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a", status: "working", state: "working" }), info({ id: "t-0", archived: true })] });
    expect(pane.root.querySelectorAll("select.threads option")).toHaveLength(3);
    pane.openThread("t-1");
    expect(last()).toEqual({ op: "review", cwd: "/r/.cedian/worktrees/a", thread: "t-1" });
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "fix", images: [] }, { kind: "text", text: "on it", streaming: true }], run_cost: 0.12 });
    emit({ kind: "caught", thread: "t-1" });
    expect(pane.root.querySelector(".ans")?.textContent).toBe("on it");
    expect(pane.root.textContent).toContain("$0.12");
    type(pane, "also docs");
    enter(pane);
    expect(last()).toEqual({ op: "send", cwd: "/r/.cedian/worktrees/a", thread: "t-1", text: "also docs" });
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a", status: "working", state: "working", pending: ["m-1"], messages: [{ id: "m-1", from: "user", text: "also docs", at: "" }] })] });
    expect(pane.root.querySelector(".queued")?.textContent).toContain("also docs");
    // The message goes in at the run's next step on its own; stopping the run for it is the other button.
    expect(pane.root.querySelector(".queue")?.textContent).toContain("1 message goes in at the next step");
    expect(buttons(pane.root, "Send now")).toEqual([]);
    buttons(pane.root, "Stop and send")[0]!.click();
    expect(last()).toEqual({ op: "stop", thread: "t-1" });
    // The send button stops an empty composer's running thread.
    expect(pane.root.querySelector(".send")?.textContent).toBe("Stop");
    emit({ kind: "status", thread: "t-1", status: "stopped" });
    expect(last()).toEqual({ op: "prompt", cwd: "/r/.cedian/worktrees/a", text: "also docs", thread: "t-1", worktree: false });
    const review: Review = { files: [{ path: "src/a.ts", added: 2, removed: 1, binary: false, hunks: [{ id: "h1", header: "@@ -1 +1,2 @@", lines: ["-a", "+b", "+c"], new_start: 1, path: "src/a.ts", state: "pending" }] }] };
    emit({ kind: "review", thread: "t-1", review });
    expect(pane.root.querySelector(".review")?.textContent).toContain("1 file");
    buttons(pane.root, "Accept all")[0]!.click();
    expect(last()).toEqual({ op: "decide", cwd: "/r/.cedian/worktrees/a", thread: "t-1", hunk: "h1", decision: { decision: "accept" } });
    buttons(pane.root, "src/a.ts")[0]!.click();
    expect(opened).toEqual(["t-1:src/a.ts"]);
  });

  it("/code-review asks the daemon, then the card groups findings by file: walk, fix one, dismiss, fix all", () => {
    const opened: string[] = [];
    const { pane, emit, last } = setup({ openReview: (thread, _cwd, _review, file, line) => opened.push(`${thread}:${file}:${line}`) });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const review: Review = { files: [{ path: "src/a.ts", added: 1, removed: 0, binary: false, hunks: [] }] };
    emit({ kind: "review", thread: "t-1", review });
    type(pane, "/code-review");
    // The first Enter takes the completion, the second sends.
    enter(pane);
    enter(pane);
    expect(last()).toEqual({ op: "code_review", cwd: "/r", thread: "t-1" });
    expect(pane.composer.value).toBe("");
    emit({ kind: "notes", thread: "t-1", notes: { comments: [], reviewing: true } });
    expect(pane.root.querySelector(".code-review")?.textContent).toContain("Reviewing");
    const findings = [
      { id: "f1", path: "src/a.ts", line: 4, text: "src/a.ts:4 drops the last item" },
      { id: "f2", path: "src/b.ts", line: 2, text: "src/b.ts:2 never closes" },
      { id: "f3", text: "the tests are gone" },
    ];
    emit({ kind: "notes", thread: "t-1", notes: { comments: [], review: { model: "faux/review", verdict: "changes", summary: "Read both.", files: ["src/a.ts", "src/b.ts"], dropped: [], costUsd: 0, findings } } });
    const card = pane.root.querySelector(".code-review")!;
    expect(card.textContent).toContain("3 findings");
    expect([...card.querySelectorAll(".m.small")].map((e) => e.textContent)).toEqual(["src/a.ts", "src/b.ts", "No file"]);
    buttons(pane.root, "Walk through")[0]!.click();
    buttons(pane.root, "Next (1/2)")[0]!.click();
    expect(opened).toEqual(["t-1:src/a.ts:4", "t-1:src/b.ts:2"]);
    buttons(pane.root, "Fix this one")[1]!.click();
    expect(last()).toEqual({ op: "fix_findings", cwd: "/r", thread: "t-1", findings: ["f2"] });
    buttons(pane.root, "Dismiss")[0]!.click();
    expect(last()).toEqual({ op: "dismiss", thread: "t-1", finding: "f1", dismissed: true });
    emit({ kind: "notes", thread: "t-1", notes: { comments: [], dismissed: ["f1"], review: { model: "faux/review", verdict: "changes", summary: "", files: [], dropped: [], costUsd: 0, findings } } });
    expect(pane.root.querySelector(".code-review")?.textContent).toContain("1 skipped");
    expect(buttons(pane.root, "Restore")).toHaveLength(1);
    buttons(pane.root, "Fix all")[0]!.click();
    expect(last()).toEqual({ op: "fix_findings", cwd: "/r", thread: "t-1", findings: [] });
    emit({ kind: "notes", thread: "t-1", notes: { comments: [], review: { error: "no snapshots" } } });
    expect(pane.root.querySelector(".code-review")?.textContent).toContain("Review failed: no snapshots");
  });

  it("line comments wait in a card until Send all; one can be removed", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const comments = [
      { id: "c1", path: "src/a.ts", line: 3, text: "return y" },
      { id: "c2", path: "src/b.ts", line: 9, text: "why?" },
    ];
    emit({ kind: "notes", thread: "t-1", notes: { comments } });
    expect(pane.root.querySelector(".comments")?.textContent).toContain("2 to send");
    buttons(pane.root, "Delete")[0]!.click();
    expect(last()).toEqual({ op: "comments", thread: "t-1", comments: [comments[1]] });
    buttons(pane.root, "Send all")[0]!.click();
    expect(last()).toEqual({ op: "send_comments", cwd: "/r", thread: "t-1" });
  });

  it("after a run each comment says still open or resolved; resolved ones go last and can be reopened", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const comments = [
      { id: "c1", path: "src/a.ts", line: 3, text: "return y", state: "resolved" as const },
      { id: "c2", path: "src/b.ts", line: 9, text: "why?", state: "open" as const },
    ];
    emit({ kind: "notes", thread: "t-1", notes: { comments } });
    const card = pane.root.querySelector(".comments")!;
    expect(card.textContent).toContain("1 to send · 1 resolved");
    expect([...card.querySelectorAll(".file")].map((r) => r.className)).toEqual(["file comment-open", "file comment-resolved"]);
    expect(card.textContent).toContain("Still open");
    buttons(pane.root, "Resolve")[0]!.click();
    expect(last()).toEqual({ op: "comments", thread: "t-1", comments: [comments[0], { ...comments[1], state: "resolved" }] });
    buttons(pane.root, "Reopen")[0]!.click();
    expect(last()).toEqual({ op: "comments", thread: "t-1", comments: [{ ...comments[0], state: "open" }, comments[1]] });
    // Nothing left to send: no Send all.
    emit({ kind: "notes", thread: "t-1", notes: { comments: [comments[0]] } });
    expect(buttons(pane.root, "Send all")).toHaveLength(0);
  });

  it("/code-review with no thread open says so and sends nothing", () => {
    const { pane, sent } = setup();
    const before = sent.length;
    type(pane, "/code-review");
    enter(pane);
    expect(sent).toHaveLength(before);
    expect(pane.root.textContent).toContain("Open a thread that changed files first");
  });

  it("/archive archives the open thread, and a worktree with uncommitted changes asks first", async () => {
    const asked: string[][] = [];
    let answer = false;
    const { pane, emit, last } = setup({ confirmArchive: async (files) => (asked.push(files), answer) });
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" })] });
    pane.openThread("t-1");
    type(pane, "/archive");
    enter(pane);
    enter(pane);
    expect(last()).toEqual({ op: "archive", cwd: "/r/.cedian/worktrees/a", thread: "t-1", archived: true });
    emit({ kind: "archive_guard", cwd: "/r/.cedian/worktrees/a", thread: "t-1", files: ["login.js"] });
    await tick();
    expect(asked).toEqual([["login.js"]]);
    // Cancel keeps them: nothing more is sent.
    expect(last()).toEqual({ op: "archive", cwd: "/r/.cedian/worktrees/a", thread: "t-1", archived: true });
    answer = true;
    emit({ kind: "archive_guard", cwd: "/r/.cedian/worktrees/a", thread: "t-1", files: ["login.js"] });
    await tick();
    expect(last()).toEqual({ op: "archive", cwd: "/r/.cedian/worktrees/a", thread: "t-1", archived: true, force: true });
  });

  it("without a dialog, the archive guard says so in the pane", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "archive_guard", cwd: "/r", thread: "t-1", files: ["a", "b", "c", "d"] });
    expect(pane.root.textContent).toContain("Not archived: this worktree has uncommitted changes (a, b, c and 1 more)");
  });

  it("puts one review action next to the file count directly after the answer", () => {
    const { pane, emit, opened } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, run_cost: 0, blocks: [
      { kind: "text", text: "Updated the two files.", streaming: false },
    ] });
    emit({ kind: "caught", thread: "t-1" });
    const files = ["README.md", "src/a.ts"].map(path => ({ path, added: 1, removed: 0, binary: false, hunks: [] }));
    emit({ kind: "turn", thread: "t-1", files });
    emit({ kind: "review", thread: "t-1", review: { files } });
    const review = pane.root.querySelector<HTMLElement>(".card.review")!;
    expect(pane.root.querySelector(".ans")?.closest(".conv")?.nextElementSibling).toBe(review);
    expect(review.querySelector(".edited")?.textContent).toContain("2 files changed");
    expect(buttons(review, "Review changes")).toHaveLength(1);
    expect(buttons(pane.root.querySelector<HTMLElement>(".card.turn")!, "Review")).toEqual([]);
    buttons(review, "Review changes")[0]!.click();
    buttons(review, "src/a.ts")[0]!.click();
    expect(opened).toEqual(["t-1:*", "t-1:src/a.ts"]);
    pane.dispose();
  });

  it("keeps the no-changes disclosure for a completed answer with no files", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, run_cost: 0, blocks: [
      { kind: "text", text: "Nothing to edit.", streaming: false },
      { kind: "result", subtype: "success", text: "Nothing to edit.", cost_usd: 0, turns: 1, wall_ms: 100, evidence: null },
    ] });
    emit({ kind: "caught", thread: "t-1" });
    emit({ kind: "review", thread: "t-1", review: { files: [] } });
    expect(pane.root.querySelector(".receipt summary")?.textContent).toBe("No changes");
    expect(buttons(pane.root, "Review changes")).toEqual([]);
    pane.dispose();
  });

  it("lists binary-only changes without offering an empty text diff", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "review", thread: "t-1", review: { files: [{ path: "asset.png", added: 0, removed: 0, binary: true, hunks: [] }] } });
    const review = pane.root.querySelector<HTMLElement>(".card.review")!;
    expect(review.textContent).toContain("1 file changed");
    expect(review.textContent).toContain("Binary file");
    expect(buttons(review, "asset.png")).toEqual([]);
    expect(buttons(review, "Review changes")).toEqual([]);
    pane.dispose();
  });

  it("says inline which hunks were changed since the agent wrote them", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const hunk = (id: string, state: "pending" | "stale") => ({ id, header: "@@ -1 +1 @@", lines: ["-a", "+b"], new_start: 1, path: "a", state });
    emit({ kind: "review", thread: "t-1", review: { files: [
      { path: "a", added: 1, removed: 1, binary: false, hunks: [hunk("h1", "stale")] },
      { path: "b", added: 1, removed: 1, binary: false, hunks: [hunk("h2", "pending")] },
    ] } });
    const card = pane.root.querySelector(".review")!;
    expect(card.querySelector(".row")?.textContent).toContain("1 changed since");
    const rows = [...card.querySelectorAll(".file")];
    expect(rows[0]?.textContent).toContain("Changed since");
    expect(rows[0]?.querySelector("button.danger")).toBeNull();
    expect(rows[1]?.textContent).toContain("Accept");
  });

  it("points Source Control at the open thread's worktree, once per folder", () => {
    const shown: string[] = [];
    const { pane, emit } = setup({ showRepository: (path) => shown.push(path) });
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" }), info({ id: "t-2", cwd: "/r/.cedian/worktrees/b" })] });
    expect(shown).toEqual(["/r"]);
    pane.openThread("t-1");
    expect(shown).toEqual(["/r", "/r/.cedian/worktrees/a"]);
    // The same list again changes nothing.
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" }), info({ id: "t-2", cwd: "/r/.cedian/worktrees/b" })] });
    pane.openThread("t-2");
    expect(shown).toEqual(["/r", "/r/.cedian/worktrees/a", "/r/.cedian/worktrees/b"]);
  });

  it("the branch chip opens the Git card: where the branch stands, Pull and Push", () => {
    const sc: string[] = [];
    const { pane, emit, last, sent } = setup({ openSourceControl: (path) => sc.push(path) });
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" })] });
    pane.openThread("t-1");
    expect(sent).toContainEqual({ op: "git", cwd: "/r", thread: "t-1" });
    expect(pane.root.querySelector(".chip.git")).toBeNull();
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix-login", base: "origin/main", ahead: 2, behind: 1, upstream: null, unpushed: 2, changed: 1 } } });
    const chip = pane.root.querySelector<HTMLButtonElement>(".chip.git")!;
    expect(chip.textContent).toBe("fix-login");
    expect(chip.closest(".head")).not.toBeNull();
    chip.click();
    expect(last()).toEqual({ op: "git", cwd: "/r", thread: "t-1", fetch: true });
    const card = pane.root.querySelector(".card.git")!;
    expect(card.textContent).toContain("fix-login → origin/main · ahead 2 · behind 1");
    expect(card.textContent).toContain("1 uncommitted file · 2 not pushed");
    expect(card.textContent).toContain("Fetching from origin…");
    emit({ kind: "git", thread: "t-1", fetched: true, state: { Ok: { branch: "fix-login", base: "origin/main", ahead: 2, behind: 1, upstream: null, unpushed: 2, changed: 1 } } });
    expect(pane.root.querySelector(".card.git")!.textContent).not.toContain("Fetching");
    // One button for the next step (Synara's git control): uncommitted files, so Commit; the rest
    // wait under the chevron.
    const card2 = () => pane.root.querySelector(".card.git")!;
    expect(card2().querySelector(".quick-main")!.textContent).toBe("Commit");
    expect(buttons(pane.root, "Push")).toHaveLength(0);
    card2().querySelector<HTMLButtonElement>(".quick-more")!.click();
    expect([...card2().querySelectorAll(".quick-menu button")].map((b) => b.textContent)).toEqual(["Pull", "Push", "Push & open PR", "Source Control"]);
    buttons(pane.root, "Push")[0]!.click();
    expect(last()).toEqual({ op: "git_action", cwd: "/r", thread: "t-1", action: "push" });
    expect(card2().querySelector(".quick-menu")).toBeNull();
    expect(buttons(pane.root, "Pushing…")[0]!.disabled).toBe(true);
    // A plain read mid-push keeps the push's button busy.
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix-login", base: "origin/main", ahead: 2, behind: 1, upstream: null, unpushed: 2, changed: 1 } } });
    expect(buttons(pane.root, "Pushing…")[0]!.disabled).toBe(true);
    emit({ kind: "git", thread: "t-1", after: "push", state: { Ok: { branch: "fix-login", base: "origin/main", ahead: 2, behind: 1, upstream: "origin/fix-login", unpushed: 0, changed: 1 } } });
    card2().querySelector<HTMLButtonElement>(".quick-more")!.click();
    expect(buttons(pane.root, "Push")).toHaveLength(0);
    expect(buttons(pane.root, "Pull")).toHaveLength(1);
    buttons(pane.root, "Source Control")[0]!.click();
    expect(sc).toEqual(["/r/.cedian/worktrees/a"]);
    // Commit from the card drafts the message as the receipt's Commit does.
    card2().querySelector<HTMLButtonElement>(".quick-main")!.click();
    expect(last()).toEqual({ op: "commit_draft", cwd: "/r/.cedian/worktrees/a", thread: "t-1" });
    expect(pane.root.textContent).toContain("Drafting the commit message");
    // A rebase left part way: no Pull or Push, and the card says why.
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix-login", base: "origin/main", ahead: 2, behind: 1, upstream: "origin/fix-login", unpushed: 0, changed: 1, rebasing: true, fetch_error: "git fetch: no answer in 120 s" } } });
    expect(buttons(pane.root, "Pull")).toHaveLength(0);
    expect(pane.root.querySelector(".card.git .quick-main")?.textContent).toBe("Finish rebase");
    expect(pane.root.querySelector<HTMLButtonElement>(".card.git .quick-main")?.disabled).toBe(true);
    expect(pane.root.querySelector(".card.git")?.textContent).toContain("A rebase stopped part way");
    expect(pane.root.querySelector(".card.git")?.textContent).toContain("Couldn't fetch");
    // A folder outside git says so in the card.
    emit({ kind: "git", thread: "t-1", state: { Err: "not a git repository" } });
    expect(pane.root.querySelector(".card.git")?.textContent).toContain("not a git repository");
  });

  it("draws the PR block for a thread with a PR, and acts through the daemon", () => {
    const { pane, emit, last, sent } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ pr: { number: 7, url: "u", state: "open", ci: "failing", conflict: false, review: null, fixing: false } })] });
    pane.openThread("t-1");
    expect(sent).toContainEqual({ op: "pr_view", cwd: "/r", thread: "t-1" });
    const view = { number: 7, url: "u", title: "Fix it", body: "", state: "open" as const, draft: false, author: "x", mine: false, head: "h", base: "main", additions: 1, deletions: 0, commits: 1, changed_files: 1, conflict: false, behind: false, review_decision: null, reviewers: [], labels: [], closes: [], checks: [], comments: [], threads: [], history: [], auto_merge: null };
    emit({ kind: "pr_view", thread: "t-1", view: { Ok: view } });
    expect(pane.root.querySelector(".pr-block")?.textContent).toContain("#7 Fix it");
    buttons(pane.root, "Approve")[0]!.click();
    expect(last()).toEqual({ op: "pr_act", cwd: "/r", thread: "t-1", action: { do: "review", event: "approve", body: "" } });
    expect(buttons(pane.root, "Approve…")[0]!.disabled).toBe(true);
    emit({ kind: "pr_view", thread: "t-1", view: { Ok: { ...view, review_decision: "approved" } }, acted: true });
    expect(buttons(pane.root, "Approve")[0]!.disabled).toBe(false);
  });

  it("keeps a merged checkout's review readable and restores actions for fresh work", () => {
    const { pane, emit } = setup();
    emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: ["threads.restore-json"] } } } as Notice);
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const path = "src/a.ts";
    const review = { files: [{ path, added: 1, removed: 0, binary: false, hunks: [{ id: "a", state: "pending" }] }] };
    emit({ kind: "review", thread: "t-1", review } as Notice);
    emit({ kind: "turn", thread: "t-1", files: [{ path, added: 1, removed: 0 }] });
    expect(buttons(pane.root, "Undo")).toHaveLength(1);
    expect(buttons(pane.root, "Reject")).toHaveLength(1);

    const merged = { number: 7, url: "u", title: "Fix it", body: "", state: "merged", draft: false, author: "x", mine: true, head: "h", base: "main", additions: 1, deletions: 0, commits: 1, changed_files: 1, conflict: false, behind: false, review_decision: null, reviewers: [], labels: [], closes: [], checks: [], comments: [], threads: [], history: [], auto_merge: null };
    emit({ kind: "pr_view", thread: "t-1", view: { Ok: { ...merged, merged_checkout: true } } } as Notice);
    expect(buttons(pane.root, "Review changes")).toHaveLength(1);
    for (const action of ["Undo", "Redo", "Accept all", "Accept", "Reject"]) {
      expect(buttons(pane.root, action)).toHaveLength(0);
    }
    expect(pane.root.querySelector(".card.review")?.textContent).not.toContain("to review");

    emit({ kind: "pr_view", thread: "t-1", view: { Ok: merged } } as Notice);
    expect(buttons(pane.root, "Undo")).toHaveLength(1);
    expect(buttons(pane.root, "Reject")).toHaveLength(1);
  });

  it("a pushed branch's PR shows its block without the PR watch", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" })] });
    pane.openThread("t-1");
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "b", base: "origin/main", ahead: 1, behind: 0, upstream: "origin/b", unpushed: 0, changed: 0 } } });
    expect(last()).toEqual({ op: "pr_view", cwd: "/r", thread: "t-1" });
  });

  it("opens the existing PR from the Git card even when it is unwatched", () => {
    const urls: string[] = [];
    const { pane, emit } = setup({ openUrl: (url) => urls.push(url) });
    emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: ["pr"] } } });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix", base: "origin/main", ahead: 1, behind: 0, upstream: "origin/fix", unpushed: 0, changed: 0 } } });
    const url = "https://example.test/pull/7";
    const view = { number: 7, url, title: "Fix it", body: "", state: "open" as const, draft: false, author: "x", mine: true, head: "fix", base: "main", additions: 1, deletions: 0, commits: 1, changed_files: 1, conflict: false, behind: false, review_decision: null, reviewers: [], labels: [], closes: [], checks: [], comments: [], threads: [], history: [], auto_merge: null };
    emit({ kind: "pr_view", thread: "t-1", view: { Ok: view } });
    pane.root.querySelector<HTMLButtonElement>(".chip.git")!.click();
    const main = pane.root.querySelector<HTMLButtonElement>(".card.git .quick-main")!;
    expect(main.textContent).toBe("View PR");
    main.click();
    expect(urls).toEqual([url]);
  });

  it("a PR opened after the push is read again, so its block shows without reopening", () => {
    const { pane, emit, sent } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" })] });
    pane.openThread("t-1");
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "b", base: "origin/main", ahead: 1, behind: 0, upstream: "origin/b", unpushed: 0, changed: 0 } } });
    // Pushed, no PR yet: the daemon answers none.
    emit({ kind: "pr_view", thread: "t-1", view: { Ok: null } });
    const reads = () => sent.filter((r) => r.op === "pr_view").length;
    const before = reads();
    emit({ kind: "pr_opened", thread: "t-1", result: { branch: "b", base: "main", url: "https://x/pr/5", out: "" } });
    expect(reads()).toBe(before + 1);
    // A failed open, or one for another thread, asks for nothing.
    emit({ kind: "pr_opened", thread: "t-1", result: { error: "gh: no" } });
    emit({ kind: "pr_opened", thread: "t-2", result: { branch: "c", out: "" } });
    expect(reads()).toBe(before + 1);
  });

  it("/prs opens the Pull requests card, and Review in a thread starts one", () => {
    const { pane, emit, last } = setup();
    type(pane, "/prs");
    enter(pane);
    enter(pane);
    expect(last()).toEqual({ op: "prs", cwd: "/r" });
    expect(pane.root.querySelector(".pr-list")?.textContent).toContain("Asking GitHub");
    emit({ kind: "prs", cwd: "/r", list: { Ok: { to_review: [{ number: 11, url: "u", title: "Cache", author: "t", head: "c", base: "main", draft: false, additions: 1, deletions: 0, ci: "none", review_requested: true }], mine: [], open: [] } } });
    buttons(pane.root, "Review in a thread")[0]!.click();
    expect(last()).toEqual({ op: "review_pr", cwd: "/r", number: 11 });
    expect(pane.root.querySelector(".pr-list")).toBeNull();
  });

  it("/issues opens the Issues card; an issue's Start a thread fills a new thread's message", () => {
    const { pane, emit, last } = setup();
    type(pane, "/issues");
    enter(pane);
    enter(pane);
    expect(last()).toEqual({ op: "issues", cwd: "/r", filter: { state: "open", assigned: false, search: "" } });
    emit({ kind: "issues", cwd: "/r", filter: { state: "open", assigned: false, search: "" }, list: { Ok: [{ number: 14, url: "u", title: "Median", author: "m", mine: false, state: "open", labels: [], comments: 0, created: "" }] } });
    buttons(pane.root, "Median")[0]!.click();
    expect(last()).toEqual({ op: "issue", cwd: "/r", number: 14 });
    emit({ kind: "issue", cwd: "/r", number: 14, view: { Ok: { number: 14, url: "u", title: "Median", body: "b", state: "open", author: "m", labels: [], assignees: [], me: "p", comments: [], linked: [], repo_labels: [], can_triage: true } } });
    buttons(pane.root, "Start a thread")[0]!.click();
    expect(pane.root.querySelector(".card.issues")).toBeNull();
    expect(pane.root.querySelector("textarea")!.value).toContain("Fix issue #14: Median");
  });

  it("commits and opens a PR from the receipt", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "review", thread: "t-1", review: { files: [{ path: "a", added: 1, removed: 0, binary: false, hunks: [] }] } });
    buttons(pane.root, "Commit")[0]!.click();
    expect(last()).toEqual({ op: "commit_draft", cwd: "/r", thread: "t-1" });
    emit({ kind: "commit_draft", thread: "t-1", draft: { message: "Fix sum", files: ["a"] } });
    expect(pane.root.querySelector<HTMLTextAreaElement>(".msg")!.value).toBe("Fix sum");
    buttons(pane.root, "Commit")[0]!.click();
    expect(last()).toEqual({ op: "commit", cwd: "/r", thread: "t-1", message: "Fix sum", files: ["a"] });
    emit({ kind: "committed", thread: "t-1", result: { commit: "abcdef123", subject: "Fix sum", files: ["a"] } });
    expect(pane.root.textContent).toContain("abcdef1 Fix sum");
    buttons(pane.root, "Open PR")[0]!.click();
    emit({ kind: "pr_plan", thread: "t-1", plan: { branch: "fix", base: "main" } });
    buttons(pane.root, "Open it")[0]!.click();
    expect(last()).toEqual({ op: "pr", cwd: "/r", thread: "t-1" });
  });

  it("answers a question, shows the todo list, and cycles the view", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ status: "asking", state: "asking", question: { question: "ลบไฟล์เก่าด้วยไหม", options: ["ลบ", "เก็บไว้"] }, todo: [{ state: "done", text: "อ่าน" }, { state: "doing", text: "แก้" }] })] });
    pane.openThread("t-1");
    expect(pane.root.querySelector(".ask .q")?.textContent).toBe("ลบไฟล์เก่าด้วยไหม");
    // The question and the plan wait over the composer; the plan folds to the step it is on.
    expect(pane.root.querySelector(".dock .pinned .ask")).not.toBeNull();
    expect(pane.root.querySelector(".todo .ch")?.getAttribute("aria-label")).toBe("Steps 1/2, now: แก้");
    expect(pane.root.querySelector<HTMLDetailsElement>(".dock .pinned details.todo")?.open).toBe(false);
    expect(pane.root.querySelector<HTMLElement>(".todo .bar i")?.style.width).toBe("50%");
    buttons(pane.root, "เก็บไว้")[0]!.click();
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "เก็บไว้", thread: "t-1", worktree: false });
    // The first choice is cedia's recommendation: marked, yet it answers with its own text only.
    const rec = pane.root.querySelector<HTMLButtonElement>(".ask .opt.rec")!;
    expect(rec.getAttribute("aria-label")).toBe("ลบ (recommended)");
    rec.click();
    expect(last()).toMatchObject({ op: "prompt", text: "ลบ" });
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "thinking", text: "hmm", streaming: false, ms: 1000 }, { kind: "text", text: "ok", streaming: false }], run_cost: 0 });
    expect(pane.root.querySelector(".think")).toBeNull();
    pane.cycleViewMode();
    expect(pane.root.querySelector(".think")).not.toBeNull();
    emit({ kind: "settings", desktop: { view_mode: "answers" }, path: "" });
    expect(pane.root.querySelector(".think")).not.toBeNull();
  });

  it("completes @ files and / commands, and attaches images", async () => {
    const { pane, emit, last } = setup();
    emit({ kind: "commands", cwd: "/r", commands: [{ name: "review", description: "Review the diff", kind: "skill", source: "user" }] });
    type(pane, "/rev");
    expect(pane.root.querySelector(".popup .opt")?.textContent).toContain("/review");
    pane.composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(pane.composer.value).toBe("/review ");
    type(pane, "look at @mai");
    await tick();
    expect(pane.root.querySelector(".popup .opt")?.textContent).toBe("src/main.ts");
    enter(pane);
    expect(pane.composer.value).toBe("look at @src/main.ts ");
    labelled(pane.root, "Attach image")[0]!.click();
    await tick();
    expect(pane.root.querySelector(".attachments")?.textContent).toContain("shot.png");
    enter(pane);
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "look at @src/main.ts", thread: null, worktree: false, images: ["/tmp/shot.png"] });
  });

  it("attaches a pasted screenshot through the host and a copied file by its path", async () => {
    const saved: string[] = [];
    const { pane } = setup({ saveImage: async (bytes, mime) => (saved.push(`${mime}:${bytes.length}`), "/cache/paste-1.png") });
    const shot = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    const copied = Object.assign(new File([new Uint8Array([9])], "a.jpg", { type: "image/jpeg" }), { path: "/Users/p/a.jpg" });
    await pane.paste([shot, copied]);
    expect(saved).toEqual(["image/png:3"]);
    expect([...pane.root.querySelectorAll(".tag .ell")].map((e) => e.textContent)).toEqual(["paste-1.png", "a.jpg"]);
  });

  it("takes an element the Browser block picked: its text after what is typed, its picture attached", async () => {
    const saved: string[] = [];
    const { pane } = setup({ saveImage: async (bytes, mime) => (saved.push(`${mime}:${bytes.length}`), "/cache/el.png") });
    pane.composer.value = "make this red";
    await pane.addContext("Element on http://localhost:3000/: <button>", new Uint8Array([1, 2]));
    expect(pane.composer.value).toBe("make this red\n\nElement on http://localhost:3000/: <button>\n");
    expect(saved).toEqual(["image/png:2"]);
    expect([...pane.root.querySelectorAll(".tag .ell")].map((e) => e.textContent)).toEqual(["el.png"]);
  });

  it("names a picked element's picture by what it is, keeping the file as the chip's title", async () => {
    const { pane } = setup({ saveImage: async () => "/cache/f94aaeba-1c2d.png" });
    await pane.addContext("Element on http://localhost:3000/: <button>", new Uint8Array([1]), "button#add.png");
    expect([...pane.root.querySelectorAll(".tag .ell")].map((e) => e.textContent)).toEqual(["button#add.png"]);
    expect(pane.root.querySelector<HTMLElement>(".tag")?.title).toBe("/cache/f94aaeba-1c2d.png");
  });

  it("says in the pane when a pasted screenshot can't be saved, and attaches nothing", async () => {
    const { pane } = setup({ saveImage: async () => Promise.reject(new Error("disk full")) });
    await pane.paste([new File([new Uint8Array([1])], "image.png", { type: "image/png" })]);
    expect(pane.root.querySelector(".error")?.textContent).toBe("Couldn't attach the pasted file: disk full");
    expect(pane.root.querySelectorAll(".tag .ell").length).toBe(0);
  });

  it("takes a video once cedia says it can: the chip, the picker and a paste", async () => {
    const asked: (boolean | undefined)[] = [];
    const { pane, emit } = setup({ pickImages: async (video) => (asked.push(video), ["/tmp/bug.mov"]) });
    const welcome = (capabilities: string[]) => emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities } } } as Notice);
    const paste = (file: File) => {
      const e = new Event("paste", { cancelable: true }) as Event & { clipboardData: { files: File[] } };
      e.clipboardData = { files: [file] };
      pane.composer.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const clip = Object.assign(new File([new Uint8Array([0])], "bug.mp4", { type: "video/mp4" }), { path: "/Users/p/bug.mp4" });
    welcome(["images"]);
    expect(labelled(pane.root, "Attach image")).toHaveLength(1);
    expect(paste(clip)).toBe(false);
    welcome(["images", "video"]);
    labelled(pane.root, "Attach image or video")[0]!.click();
    await tick();
    expect(asked).toEqual([true]);
    expect(paste(clip)).toBe(true);
    await tick();
    expect([...pane.root.querySelectorAll(".tag .ell")].map((e) => e.textContent)).toEqual(["bug.mov", "bug.mp4"]);
  });

  it("a thread shows a card per sub-thread it spawned, each with the model it runs on", () => {
    const { pane, emit, sent } = setup();
    const parent = info({ id: "t-1", title: "Split the parser work", status: "working", state: "working" });
    const lexer = info({ id: "t-2", title: "Port the lexer", parent: "t-1", status: "working", state: "working", sessions: [{ id: "s-1", role: "code", model: "anthropic/claude-haiku-5-5" }] as never });
    const tests = info({ id: "t-3", title: "Write parser tests", parent: "t-1", status: "done", state: "done", sessions: [{ id: "s-2", role: "code", model: "openrouter/deepseek-v4.1-flash" }] as never });
    emit({ kind: "threads", cwd: "/r", threads: [parent, lexer, tests, info({ id: "t-9", title: "Unrelated", parent: "t-8" })] });
    pane.openThread("t-1");
    emit({ kind: "caught", thread: "t-1" } as never);
    const cards = [...pane.root.querySelectorAll<HTMLElement>(".thread-card")];
    expect(cards.map((c) => c.dataset.thread)).toEqual(["t-2", "t-3"]);
    expect(cards[0]!.querySelector(".model")!.textContent).toBe("claude-haiku-5-5");
    expect(cards[0]!.querySelector<HTMLElement>(".model")!.title).toBe("anthropic/claude-haiku-5-5");
    expect(cards[1]!.querySelector(".model")!.textContent).toBe("deepseek-v4.1-flash");
    // The `@` hint is the project chat's.
    expect(pane.root.querySelector(".card.threads")!.textContent).not.toContain("Type @");
    buttons(cards[0]!, "Open")[0]!.click();
    expect(sent).toContainEqual({ op: "open", cwd: "/r", thread: "t-2" });
  });

  it("asks before a prompt goes to a large thread whose cache expired, and sends the answer with it", () => {
    const { pane, emit, sent, last } = setup();
    emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: ["threads.resume-cost"] } } } as Notice);
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-1", updated_at: "2026-10-28T10:00:00Z" })] });
    pane.openThread("t-1");
    emit({ kind: "caught", thread: "t-1" } as never);
    const cost = { thread: "t-1", model: "faux/a", ask: true, cold: true, idleMs: 7_200_000, contextTokens: 150_000, freshTokens: 12_000, resumeUsd: 0.9, freshUsd: 0.07 };
    const ask = (text: string) => {
      type(pane, text);
      enter(pane);
      // Held: cedia is asked what each way costs, and nothing runs yet.
      expect(last()).toEqual({ op: "resume_cost", cwd: "/r", thread: "t-1" });
      expect(sent.filter((r) => r.op === "prompt")).toHaveLength(prompts);
      emit({ kind: "resume_cost", thread: "t-1", cost } as Notice);
    };
    let prompts = 0;
    ask("go on");
    const banner = pane.root.querySelector<HTMLElement>(".cold")!;
    expect(banner.textContent).toContain("Idle 2 h, cache expired");
    expect(banner.textContent).toContain("150k tokens, about $0.90");
    expect(banner.textContent).toContain("about 12k, $0.07");
    expect(banner.textContent).toContain("go on");
    buttons(banner, "New session (recommended)")[0]!.click();
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "go on", thread: "t-1", worktree: false, cold_resume: "fresh" });
    expect(pane.root.querySelector(".cold")).toBeNull();
    prompts = 1;
    ask("again");
    buttons(pane.root.querySelector<HTMLElement>(".cold")!, "Whole context")[0]!.click();
    expect(last()).toMatchObject({ op: "prompt", text: "again", cold_resume: "keep" });
    prompts = 2;
    // Cancel puts the words back in the composer and sends nothing.
    ask("never mind");
    buttons(pane.root.querySelector<HTMLElement>(".cold")!, "Cancel")[0]!.click();
    expect(pane.composer.value).toBe("never mind");
    expect(sent.filter((r) => r.op === "prompt")).toHaveLength(2);
    expect(pane.root.querySelector(".cold")).toBeNull();
  });

  it("knows what cedia offers when it opens after the daemon's welcome", () => {
    const sent: Request[] = [];
    let listener: (n: Notice) => void = () => {};
    const welcome = { kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: ["threads.resume-cost"] } } } as Notice;
    const wire = { request: (r: Request) => sent.push(r), onAny: (l: (n: Notice) => void) => ((listener = l), () => {}), welcome };
    const pane = new AgentPane(document, wire, { cwd: "/r", files: async () => [], pickImages: async () => [], openReview: () => {}, openUrl: () => {} });
    document.body.replaceChildren(pane.root);
    listener({ kind: "threads", cwd: "/r", threads: [info({ id: "t-1", updated_at: "2026-10-28T10:00:00Z" })] });
    pane.openThread("t-1");
    type(pane, "go on");
    enter(pane);
    expect(sent.at(-1)).toEqual({ op: "resume_cost", cwd: "/r", thread: "t-1" });
  });

  it("asks for the models and modes when it opens after the daemon's welcome, as a floating thread does", () => {
    const sent: Request[] = [];
    const welcome = { kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: [] } } } as Notice;
    new AgentPane(document, { request: (r: Request) => sent.push(r), onAny: () => () => {}, welcome }, { cwd: "/r", files: async () => [], pickImages: async () => [], openReview: () => {}, openUrl: () => {} });
    expect(sent[0]).toEqual({ op: "settings" });
  });

  it("sends at once when there is nothing to ask: a warm thread, a small one, or a cedia that cannot say", () => {
    const { pane, emit, last } = setup();
    const welcome = (capabilities: string[]) => emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities } } } as Notice);
    const open = (updated_at: string) => {
      emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-1", updated_at })] });
      pane.openThread("t-1");
    };
    const prompt = (text: string) => ({ op: "prompt", cwd: "/r", text, thread: "t-1", worktree: false });
    // A cedia without the capability is never asked.
    welcome(["threads"]);
    open("2026-10-28T10:00:00Z");
    type(pane, "one");
    enter(pane);
    expect(last()).toEqual(prompt("one"));
    // A thread that answered a moment ago is warm: no question, no wait.
    welcome(["threads.resume-cost"]);
    open(new Date().toISOString());
    type(pane, "two");
    enter(pane);
    expect(last()).toEqual(prompt("two"));
    // An old thread is asked about, and cedia says there is nothing to ask.
    open("2026-10-28T10:00:00Z");
    type(pane, "three");
    enter(pane);
    expect(last()).toMatchObject({ op: "resume_cost" });
    emit({ kind: "resume_cost", thread: "t-1", cost: null } as Notice);
    expect(last()).toEqual(prompt("three"));
    type(pane, "four");
    enter(pane);
    emit({ kind: "resume_cost", thread: "t-1", cost: { thread: "t-1", model: "faux/a", ask: false, cold: true, idleMs: 9e6, contextTokens: 9000, freshTokens: 8000, resumeUsd: 0.01, freshUsd: 0.01 } } as Notice);
    expect(last()).toEqual(prompt("four"));
    expect(pane.root.querySelector(".cold")).toBeNull();
  });

  it("appends a streaming answer in place without taking focus from the thread picker", async () => {
    const { pane, emit } = setup();
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "text", text: "Find pa", streaming: true }], run_cost: 0 });
    pane.find();
    const input = pane.root.querySelector<HTMLInputElement>(".find input")!;
    input.value = "parser";
    input.dispatchEvent(new Event("input"));
    const picker = pane.root.querySelector<HTMLSelectElement>("select.threads")!;
    const answer = pane.root.querySelector(".ans")!;
    picker.focus();

    emit({ kind: "text", thread: "t-1", sub: null, index: 0, append: "rser" });
    await frame();

    expect(document.activeElement).toBe(picker);
    expect(pane.root.querySelector(".ans")).toBe(answer);
    expect(answer.textContent).toBe("Find parser");
    expect(pane.root.querySelector(".find .count")?.textContent).toBe("1/1");

    // A new snapshot may replace the streamed text, even with the original payload.
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "text", text: "Find pa", streaming: true }], run_cost: 0 });
    expect(pane.root.querySelector(".ans")?.textContent).toBe("Find pa");
    expect(pane.root.querySelector(".find .count")?.textContent).toBe("No results");
    pane.dispose();
    expect(pane.root.querySelector(".find")).toBeNull();
  });

  it("keeps hidden thinking up to date and supports text notices for earlier blocks", async () => {
    const { pane, emit } = setup();
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [
      { kind: "text", text: "answer", streaming: true },
      { kind: "thinking", text: "one", streaming: true, ms: null },
    ], run_cost: 0 });
    emit({ kind: "text", thread: "t-1", index: 1, append: " more" });
    expect(pane.root.querySelector(".thinkbody")).toBeNull();
    emit({ kind: "text", thread: "t-1", index: 0, append: " explained" });
    await frame();
    expect(pane.root.querySelector(".ans")?.textContent).toBe("answer explained");
    pane.cycleViewMode();
    expect(pane.root.querySelector(".thinkbody")?.textContent).toBe("one more");
  });

  it("⌘F opens find over the thread, and Escape gives the composer the focus back", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-1" })] });
    pane.openThread("t-1");
    pane.find();
    const input = pane.root.querySelector<HTMLInputElement>(".find input")!;
    expect(pane.root.ownerDocument.activeElement).toBe(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(pane.root.querySelector(".find")).toBeNull();
    expect(pane.root.ownerDocument.activeElement).toBe(pane.composer);
  });

  it("⌘0 starts the project chat as the coordinator, then shows a card per thread it opened", () => {
    const { pane, emit, sent, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [] });
    pane.projectChat();
    expect(pane.root.textContent).toContain("Project chat");
    type(pane, "fix login and update the docs");
    enter(pane);
    expect(last()).toMatchObject({ op: "prompt", cwd: "/r", text: "fix login and update the docs", profile: "coordinator", worktree: false });
    emit({ kind: "started", cwd: "/r", thread: "c-1" });
    const coordinator = info({ id: "c-1", title: "Project chat", profile: "coordinator", status: "working", state: "working", updated_at: "2026-10-28T11:00:00Z" });
    const login = info({ id: "t-2", title: "Fix login", by: "c-1", status: "working", state: "working", cwd: "/r/.cedian/worktrees/login", todo: [{ state: "done", text: "find" }, { state: "doing", text: "patch the redirect" }] });
    const docs = info({ id: "t-3", title: "Update docs", by: "c-1", status: "asking", state: "asking", question: { question: "Which README?", options: ["root", "packages"] } });
    emit({ kind: "threads", cwd: "/r", threads: [coordinator, login, docs, info({ id: "t-9", title: "Unrelated" })] });
    const cards = [...pane.root.querySelectorAll<HTMLElement>(".thread-card")];
    expect(cards.map((c) => c.dataset.thread)).toEqual(["t-3", "t-2"]);
    expect(cards[1]!.textContent).toContain("1/2");
    expect(cards[1]!.textContent).toContain("patch the redirect");
    // Answering on the card replies to that thread, in its own place.
    buttons(cards[0]!, "root")[0]!.click();
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "root", thread: "t-3", worktree: false });
    buttons(cards[1]!, "Open")[0]!.click();
    expect(sent).toContainEqual({ op: "open", cwd: "/r", thread: "t-2" });
    expect(pane.root.querySelector(".thread-card")).toBeNull();
    // ⌘0 goes back to the chat.
    pane.projectChat();
    expect(sent.at(-4)).toEqual({ op: "open", cwd: "/r", thread: "c-1" });
    expect(pane.root.querySelector<HTMLSelectElement>("select.threads")!.value).toBe("@chat");
  });

  it("@ in the chat sends straight to one of the coordinator's threads", async () => {
    const { pane, emit, last } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [] });
    pane.projectChat();
    type(pane, "split the work");
    enter(pane);
    emit({ kind: "started", cwd: "/r", thread: "c-1" });
    const coordinator = info({ id: "c-1", profile: "coordinator", status: "done", updated_at: "2026-10-28T11:00:00Z" });
    const login = info({ id: "t-2", title: "Fix login", by: "c-1", status: "working", state: "working", cwd: "/r/wt/login" });
    const docs = info({ id: "t-3", title: "Update docs", by: "c-1", cwd: "/r/wt/docs", runs: [{ id: "r1", prompt: "docs", permission: "workspace" }] });
    emit({ kind: "threads", cwd: "/r", threads: [coordinator, login, docs, info({ id: "t-9", title: "Unrelated" })] });
    // `@` at the start of the message offers the coordinator's threads before files.
    type(pane, "@upd");
    await tick();
    const options = [...pane.root.querySelectorAll(".opt")].map((o) => o.textContent);
    expect(options[0]).toBe("Update docst-3");
    enter(pane);
    expect(pane.composer.value).toBe("@t-3 ");
    // A thread at rest takes it as its next run, with its own permission; a working one queues it.
    type(pane, "@t-3 use the root README");
    enter(pane);
    expect(last()).toEqual({ op: "prompt", cwd: "/r/wt/docs", text: "use the root README", thread: "t-3", worktree: false, permission: "workspace" });
    type(pane, "@t-2 cover logout too");
    enter(pane);
    expect(last()).toEqual({ op: "send", cwd: "/r/wt/login", thread: "t-2", text: "cover logout too" });
    // Any other `@` is the coordinator's.
    type(pane, "@t-9 hi");
    enter(pane);
    expect(last()).toMatchObject({ op: "prompt", cwd: "/r", text: "@t-9 hi", thread: "c-1" });
  });

  it("keeps an archived thread's card in the chat, last, as finished", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [] });
    pane.projectChat();
    type(pane, "go");
    enter(pane);
    emit({ kind: "started", cwd: "/r", thread: "c-1" });
    const coordinator = info({ id: "c-1", profile: "coordinator", updated_at: "2026-10-28T11:00:00Z" });
    emit({ kind: "threads", cwd: "/r", threads: [coordinator, info({ id: "t-2", title: "Shipped", by: "c-1", archived: true, updated_at: "2026-10-28T12:00:00Z" }), info({ id: "t-3", title: "Still going", by: "c-1", status: "working", state: "working" })] });
    const cards = [...pane.root.querySelectorAll<HTMLElement>(".thread-card")];
    expect(cards.map((c) => c.dataset.thread)).toEqual(["t-3", "t-2"]);
    expect(cards[1]!.classList.contains("archived")).toBe(true);
    expect(cards[1]!.textContent).toContain("Archived");
  });

  it("a thread's PR shows as a chip on its card and its header, and opens on a click", () => {
    const urls: string[] = [];
    const { pane, emit } = setup({ openUrl: (u) => urls.push(u) });
    emit({ kind: "threads", cwd: "/r", threads: [] });
    pane.projectChat();
    type(pane, "go");
    enter(pane);
    emit({ kind: "started", cwd: "/r", thread: "c-1" });
    const pr = { number: 7, url: "https://github.com/o/r/pull/7", state: "open", ci: "failing", conflict: false, review: null, fixing: true } as const;
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "c-1", profile: "coordinator" }), info({ id: "t-2", title: "Fix login", by: "c-1", pr })] });
    const chip = pane.root.querySelector<HTMLElement>(".thread-card .chip.pr")!;
    expect(chip.textContent).toBe("#7 · CI failing · fixing");
    expect(chip.classList.contains("pr-bad")).toBe(true);
    chip.click();
    expect(urls).toEqual(["https://github.com/o/r/pull/7"]);
    pane.openThread("t-2");
    expect(pane.root.querySelector(".chip.pr")!.textContent).toBe("#7 · CI failing · fixing");
  });

  it("× stops following an open PR, and Watch PR follows it again", () => {
    const { pane, emit, last } = setup();
    const pr = { number: 7, url: "https://github.com/o/r/pull/7", state: "open", ci: "passing", conflict: false, review: null, fixing: false } as const;
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-2", pr })] });
    pane.openThread("t-2");
    pane.root.querySelector<HTMLElement>(`button[title="Stop watching this thread's PR"]`)!.click();
    expect(last()).toEqual({ op: "pr_watch", cwd: "/r", thread: "t-2", watch: false });
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-2", pr_unwatched: true })] });
    expect(pane.root.querySelector(".chip.pr")).toBeNull();
    buttons(pane.root, "Watch PR")[0]!.click();
    expect(last()).toEqual({ op: "pr_watch", cwd: "/r", thread: "t-2", watch: true });
    // A merged PR is no longer followed: nothing to stop.
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-2", pr: { ...pr, state: "merged" } })] });
    expect(pane.root.querySelector(`button[title="Stop watching this thread's PR"]`)).toBeNull();
  });

  it("a computer call refused for an app offers Allow, which adds the app to desktop.computer.apps", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "settings", desktop: { computer: { enabled: true, apps: ["Maps"] } }, path: "" } as Notice);
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const tool = { kind: "tool", call_id: "c1", name: "computer", input: { action: "read", app: "Notes" }, permission: null, output: "Notes is not approved for computer use in this session. The owner can approve it, or allow computer(com.apple.Notes)", is_error: true, exit_code: null, started_at: null, ms: 3, state: "done", status: "completed" };
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "write a note", images: [] }, tool], run_cost: 0 } as Notice);
    pane.root.querySelector<HTMLButtonElement>("[data-approve-app]")!.click();
    expect(last()).toEqual({ op: "set_desktop", key: "computer", value: { enabled: true, apps: ["Maps", "com.apple.Notes"] } });
  });

  it("a new block draws one element and keeps the rest, with what the person opened", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const tool = { kind: "tool", id: "c1", name: "read", input: { path: "a.ts" }, result: { text: "x", is_error: false } };
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "fix", images: [] }, tool, { kind: "text", text: "on", streaming: true }], run_cost: 0 } as Notice);
    const user = pane.root.querySelector(".ubub")!;
    const tools = pane.root.querySelector<HTMLDetailsElement>("details.tools")!;
    tools.open = true;
    emit({ kind: "blocks", thread: "t-1", from: 2, blocks: [{ kind: "text", text: "on it", streaming: true }], run_cost: 0 });
    expect(pane.root.querySelector(".ubub")).toBe(user);
    expect(pane.root.querySelector("details.tools")).toBe(tools);
    expect(tools.open).toBe(true);
    expect(pane.root.querySelector(".ans")!.textContent).toBe("on it");
    // Another thread draws from nothing.
    emit({ kind: "threads", cwd: "/r", threads: [info({}), info({ id: "t-2" })] });
    pane.openThread("t-2");
    emit({ kind: "blocks", thread: "t-2", from: 0, blocks: [{ kind: "user", text: "fix", images: [] }], run_cost: 0 });
    expect(pane.root.querySelector(".ubub")).not.toBe(user);
  });

  it("streamed text arrives as appends: the answer grows, the rest stays drawn, then it settles", async () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "fix", images: [] }, { kind: "thinking", text: "hm", streaming: true, ms: null }, { kind: "text", text: "on", streaming: true }], run_cost: 0 } as Notice);
    const user = pane.root.querySelector(".ubub")!;
    emit({ kind: "text", thread: "t-1", index: 2, append: " it" });
    emit({ kind: "text", thread: "t-2", index: 2, append: "!" });
    await frame();
    expect(pane.root.querySelector(".ubub")).toBe(user);
    const answer = pane.root.querySelector(".ans")!;
    expect(answer.textContent).toBe("on it");
    // The final block settles it in its own element, so a selection in it survives.
    emit({ kind: "blocks", thread: "t-1", from: 1, blocks: [{ kind: "thinking", text: "hmm", streaming: false, ms: 1000 }, { kind: "text", text: "on it", streaming: false }], run_cost: 0 } as Notice);
    expect(pane.root.querySelector(".ans")).toBe(answer);
    expect(pane.root.querySelector(".ans")!.className).toBe("ans");
  });

  it("acks each blocks or text notice once its frame is painted", async () => {
    const { pane, emit, sent } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "text", text: "on", streaming: true }], run_cost: 0 } as Notice);
    emit({ kind: "text", thread: "t-1", index: 0, append: " it" });
    emit({ kind: "caught", thread: "t-1" });
    const acks = () => sent.filter((r) => r.op === "ack");
    expect(acks()).toEqual([]);
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    await tick();
    expect(acks()).toEqual([{ op: "ack", thread: "t-1" }, { op: "ack", thread: "t-1" }]);
  });

  it("the thread search lists the chat first, then threads newest first, archived last", () => {
    const items = threadSearch([
      info({ id: "c-1", profile: "coordinator", status: "working", state: "working" }),
      info({ id: "t-old", title: "Old", archived: true, updated_at: "2026-10-28T13:00:00Z" }),
      info({ id: "t-a", title: "A", task: "fix the login form", updated_at: "2026-10-28T11:00:00Z", todo: [{ state: "done", text: "x" }, { state: "pending", text: "y" }] }),
      info({ id: "t-b", title: "B", status: "asking", state: "asking", needs_you: true, updated_at: "2026-10-28T12:00:00Z" }),
    ]);
    expect(items.map((i) => i.id)).toEqual([CHAT, "t-b", "t-a", "t-old"]);
    expect(items[0]!.description).toBe("Working");
    expect(items[1]!.description).toBe("Waiting for you · needs you");
    expect(items[2]).toEqual({ id: "t-a", label: "A", description: "Done · 1/2", detail: "fix the login form" });
    expect(items[3]!.description).toBe("Archived");
  });

  it("lists threads newest first without archived ones", () => {
    expect(threadList([info({ id: "a", updated_at: "1" }), info({ id: "b", updated_at: "2" }), info({ id: "c", archived: true })]).map((t) => t.id)).toEqual(["b", "a"]);
  });
});

describe("agent pane, from the Mac gate", () => {
  it("leaves cedia's triage session out and the loading line goes once the run streams", () => {
    const { pane, emit } = setup();
    type(pane, "hi");
    enter(pane);
    emit({ kind: "started", cwd: "/r", thread: "t-2" });
    emit({ kind: "blocks", thread: "t-2", from: 0, blocks: [
      { kind: "session", model: "anthropic/h", role: "triage" },
      { kind: "user", text: "<message>hi</message>", images: [] },
      { kind: "text", text: "DIRECT", streaming: false },
      { kind: "session", model: "openrouter/h", role: "code" },
      { kind: "user", text: "hi", images: [] },
      { kind: "text", text: "hello", streaming: false },
    ], run_cost: 0 });
    expect([...pane.root.querySelectorAll(".ubub")].map((b) => b.textContent)).toEqual(["hi"]);
    expect(pane.root.textContent).not.toContain("DIRECT");
    expect(pane.root.textContent).not.toContain("triage");
    expect(pane.root.textContent).not.toContain("Loading thread");
  });

  it("shows a later run that goes on with the writer's session after its triage", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [
      { kind: "session", model: "openrouter/h", role: "code" },
      { kind: "user", text: "read sum.js", images: [] },
      { kind: "text", text: "it subtracts", streaming: false },
      // The next run: triage first, then the writer's own session goes on with no session line.
      { kind: "session", model: "openrouter/h", role: "triage" },
      { kind: "user", text: "<message>Your pull request #1 failed CI</message>", images: [] },
      { kind: "text", text: "DIRECT", streaming: false },
      { kind: "user", text: "Your pull request #1 failed CI", images: [] },
      { kind: "text", text: "fixed sum", streaming: false },
    ], run_cost: 0 });
    expect([...pane.root.querySelectorAll(".ubub")].map((b) => b.textContent)).toEqual(["read sum.js", "Your pull request #1 failed CI"]);
    expect(pane.root.textContent).toContain("fixed sum");
    expect(pane.root.textContent).not.toContain("DIRECT");
  });

  it("shows the thread's own model and keeps it unless the person picks another", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "choices", models: { default: "anthropic/h", models: [{ ref: "anthropic/h", label: "H", provider: "anthropic", available: true, contextWindow: 200000, effort: false }], modes: [] } });
    emit({ kind: "settings", desktop: { model: "anthropic/h" }, path: "" });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "session", model: "openrouter/h", role: "code" }], run_cost: 0 });
    expect(pane.root.querySelector<HTMLSelectElement>('select[data-chip="model"]')!.value).toBe("openrouter/h");
    type(pane, "more");
    enter(pane);
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "more", thread: "t-1", worktree: false });
  });

  it("a reopened thread's chips show its writer's model and its last run's permission", () => {
    const { pane, emit, last } = setup();
    emit({ kind: "choices", models: { default: "anthropic/h", models: [{ ref: "anthropic/h", label: "H", provider: "anthropic", available: true, contextWindow: 200000, effort: false }], modes: [] }, permissions: { default: "read-only", modes: [{ mode: "read-only", label: "อ่าน", description: "" }, { mode: "workspace", label: "แก้ได้", description: "" }] } });
    emit({ kind: "settings", desktop: { model: "anthropic/h", permission: "read-only" }, path: "" });
    // The triage helper ran last, on a cheaper model: the chip still names the writer's.
    const sessions = [{ session_id: "s1", model: "openrouter/w", role: "code" }, { session_id: "s2", model: "anthropic/cheap", role: "triage" }];
    emit({ kind: "threads", cwd: "/r", threads: [info({ sessions, runs: [{ id: "r1", prompt: "fix", permission: "workspace" }] })] });
    pane.openThread("t-1");
    const chip = (name: string) => pane.root.querySelector<HTMLSelectElement>(`select[data-chip="${name}"]`)!.value;
    expect(chip("model")).toBe("openrouter/w");
    expect(chip("permission")).toBe("workspace");
    type(pane, "more");
    enter(pane);
    expect(last()).toEqual({ op: "prompt", cwd: "/r", text: "more", thread: "t-1", worktree: false, permission: "workspace" });
  });

  it("pops the open thread out into its own window and goes on with a new thread here", () => {
    const popped: (string | undefined)[] = [];
    const windows: string[] = [];
    const { pane, emit, sent } = setup({ popOut: (t) => popped.push(t), openReviewWindow: (thread, cwd, review) => windows.push(`${thread}:${cwd}:${review.files.length}`) });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "review", thread: "t-1", review: { files: [{ path: "src/a.ts", added: 1, removed: 0, binary: false, hunks: [] }] } });
    buttons(pane.root, "New window")[0]!.click();
    expect(windows).toEqual(["t-1:/r:1"]);
    const pop = pane.root.querySelector<HTMLButtonElement>(".head .pop")!;
    expect(pop.getAttribute("aria-label")).toBe("Open in new window");
    pop.click();
    expect(popped).toEqual(["t-1"]);
    expect(pane.thread).toBeUndefined();
    expect(sent).toContainEqual({ op: "close", thread: "t-1" });
    // From a new thread, a new window opens on a new thread too, and this one stays as it is.
    pane.popOut();
    expect(popped).toEqual(["t-1", undefined]);
  });

  it("floats the open thread over the window and goes on with a new thread here; its title says which", () => {
    const floated: (string | undefined)[] = [];
    const { pane, emit } = setup({ float: (t) => floated.push(t) });
    expect(pane.title()).toBe("New thread");
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    expect(pane.title()).toBe(info({}).title || info({}).task);
    const float = pane.root.querySelector<HTMLButtonElement>(".head .float")!;
    expect(float.getAttribute("aria-label")).toBe("Float over the window");
    float.click();
    expect(floated).toEqual(["t-1"]);
    expect(pane.thread).toBeUndefined();
    pane.projectChat();
    expect(pane.title()).toBe("Project chat");
  });

  it("keeps a single thread picker and status in the floating header as the thread updates", () => {
    const { pane, emit } = setup();
    const header = document.createElement("div");
    pane.mountFloatingHeader(header);
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    expect(header.querySelector<HTMLSelectElement>('select[aria-label="Thread"]')?.value).toBe("t-1");
    expect(header.querySelector(".status")?.textContent).toBe("Done");
    expect(pane.root.querySelector('select[aria-label="Thread"]')).toBeNull();
    expect(pane.root.querySelector(".head > .r2")).not.toBeNull();
    expect(pane.composer.getAttribute("rows")).toBe("1");
    pane.dispose();
  });

  it("/btw asks the host for a side chat on the open thread, with the question after it", () => {
    const asked: [string, string | undefined][] = [];
    const { pane, emit, sent } = setup({ sideChat: (from, text) => asked.push([from.thread, text]) });
    type(pane, "/btw why");
    enter(pane);
    expect(asked).toEqual([]);
    expect(pane.root.textContent).toContain("Open a thread first");
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    type(pane, "/b");
    expect(pane.root.querySelector(".popup")?.textContent).toContain("btw");
    const before = sent.length;
    type(pane, "/btw why is sum off by one?");
    enter(pane);
    expect(asked).toEqual([["t-1", "why is sum off by one?"]]);
    expect(sent.slice(before).filter((r) => r.op === "prompt" || r.op === "send")).toEqual([]);
    expect(pane.composer.value).toBe("");
    expect(pane.thread).toBe("t-1");
  });

  it("as a side chat it stays on its copy, runs read-only, and offers no way elsewhere", () => {
    const { pane, emit, sent, last } = setup({ float: () => {}, popOut: () => {}, sideChat: () => {} });
    emit({ kind: "choices", permissions: { default: "workspace", modes: [{ mode: "read-only", label: "Read only", description: "" }, { mode: "workspace", label: "Edit", description: "" }] } });
    emit({ kind: "threads", cwd: "/r", threads: [info({ cwd: "/r/.cedian/worktrees/a" })] });
    pane.openThread("t-1");
    expect(pane.sideSource()).toEqual({ thread: "t-1", title: "Fix sum", cwd: "/r/.cedian/worktrees/a" });
    const side = setup({ float: () => {}, popOut: () => {}, sideChat: () => {} });
    side.emit({ kind: "choices", permissions: { default: "workspace", modes: [{ mode: "read-only", label: "Read only", description: "" }] } });
    side.pane.side("t-side", pane.sideSource()!, "why?");
    expect(side.sent).toContainEqual({ op: "open", cwd: "/r", thread: "t-side" });
    expect(side.last()).toEqual({ op: "prompt", cwd: "/r/.cedian/worktrees/a", text: "why?", thread: "t-side", worktree: false, permission: "read-only" });
    expect(side.pane.title()).toBe("Side chat · Fix sum");
    expect(side.pane.root.querySelector(".head .side-label")?.textContent).toBe("Side chat · Fix sum");
    for (const gone of [".head select.threads", ".head .pop", ".head .float", 'select[data-chip="permission"]']) expect(side.pane.root.querySelector(gone)).toBeNull();
    expect(side.pane.composer.placeholder).toContain("read-only");
    side.pane.newThread();
    side.pane.stepThread(1);
    side.pane.projectChat();
    side.pane.float();
    expect(side.pane.thread).toBe("t-side");
    expect(side.pane.sideSource()).toBeUndefined();
    // The thread list asks which pane to steer: never the side chat.
    expect(side.pane.isSide).toBe(true);
    expect(pane.isSide).toBe(false);
    void sent; void last;
  });

  it("as a side chat it offers nothing that writes: no Accept, Reject, Commit or PR", () => {
    const { pane, emit } = setup({ sideChat: () => {} });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    const side = setup({ sideChat: () => {} });
    side.pane.side("t-side", pane.sideSource()!);
    // The copy carries the thread's changes as they stood.
    const review: Review = { files: [{ path: "src/a.ts", added: 2, removed: 1, binary: false, hunks: [{ id: "h1", header: "@@ -1 +1,2 @@", lines: ["-a", "+b", "+c"], new_start: 1, path: "src/a.ts", state: "pending" }] }] };
    side.emit({ kind: "review", thread: "t-side", review });
    for (const write of ["Accept all", "Accept", "Reject", "Commit", "Review changes", "Open PR"]) expect(buttons(side.pane.root, write)).toEqual([]);
    expect(side.pane.root.querySelector(".review")).toBeNull();
    expect(side.pane.root.querySelector(".ship")).toBeNull();
    // Nor by its keys (⇧⌘D, Open Review in New Window): the review editor accepts and rejects in the files.
    const reviews: string[] = [];
    const keyed = setup({ sideChat: () => {}, openReview: (t: string) => reviews.push(t), openReviewWindow: (t: string) => reviews.push(t) });
    keyed.pane.side("t-side", pane.sideSource()!);
    keyed.emit({ kind: "review", thread: "t-side", review });
    keyed.pane.toggleReview();
    keyed.pane.popOutReview();
    expect(reviews).toEqual([]);
    // The thread it is beside still offers them.
    emit({ kind: "review", thread: "t-1", review });
    expect(buttons(pane.root, "Accept all")).toHaveLength(1);
  });

  it("says when it moves to another thread, so a side chat on the old one can close", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({}), info({ id: "t-2", title: "Other" })] });
    const told: (string | undefined)[] = [];
    const off = pane.onThread(t => told.push(t));
    pane.openThread("t-1");
    pane.openThread("t-1");
    emit({ kind: "threads", cwd: "/r", threads: [info({}), info({ id: "t-2", title: "Other" })] });
    pane.openThread("t-2");
    pane.newThread();
    off();
    pane.openThread("t-1");
    expect(told).toEqual(["t-1", "t-2", undefined]);
  });

  it("offers no pop-out where the host has none, as in a pane already popped out", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "review", thread: "t-1", review: { files: [{ path: "src/a.ts", added: 1, removed: 0, binary: false, hunks: [] }] } });
    expect(pane.root.querySelector(".head .pop")).toBeNull();
    expect(pane.root.querySelector(".head .float")).toBeNull();
    expect(buttons(pane.root, "New window")).toEqual([]);
  });
});

describe("agent pane header and composer", () => {
  it("says how the thread stands in words, and groups the picker by what the threads need", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [
      info({ id: "t-1", title: "Fix sum", status: "asking", needs_you: true }),
      info({ id: "t-2", title: "Add dark mode", status: "working", updated_at: "2026-10-28T11:00:00Z" }),
      info({ id: "t-3", title: "Bump Rust" }),
    ] });
    pane.openThread("t-1");
    expect(pane.root.querySelector(".head .status")?.textContent).toBe("Waiting for you");
    const groups = [...pane.root.querySelectorAll<HTMLOptGroupElement>("select.threads optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)]);
    expect(groups).toEqual([["Needs you", ["Fix sum"]], ["Working", ["Add dark mode"]], ["Threads", ["Bump Rust"]]]);
  });

  it("names its icon buttons for screen readers: view, send and stop", () => {
    const { pane, emit } = setup();
    emit({ kind: "threads", cwd: "/r", threads: [info({ status: "working", state: "working" })] });
    pane.openThread("t-1");
    expect(pane.root.querySelector(".head .view")?.getAttribute("aria-label")).toBe("View: Answers");
    const send = pane.root.querySelector<HTMLButtonElement>(".composer .send")!;
    expect([send.getAttribute("aria-label"), send.textContent]).toEqual(["Stop", "Stop"]);
    type(pane, "also log it");
    expect(send.getAttribute("aria-label")).toBe("Queue");
  });

  it("shows the composer's pickers as pills around the native selects", () => {
    const { pane, emit } = setup();
    emit({ kind: "choices", models: { default: "anthropic/claude-opus-5-5", models: [{ ref: "anthropic/claude-opus-5-5", label: "Opus 5.5", provider: "anthropic", available: true, contextWindow: 200000, effort: true }], modes: [] }, permissions: { default: "workspace", modes: [{ mode: "workspace", label: "Workspace", description: "" }] } });
    const model = pane.root.querySelector<HTMLSelectElement>('select[data-chip="model"]')!;
    expect(model.closest(".pill.model")).not.toBeNull();
    expect(model.options[0]!.textContent).toBe("Opus 5.5");
    expect(pane.root.querySelector('select[data-chip="permission"]')!.closest(".pill.permission")).not.toBeNull();
  });

  it("lists each model and effort once: cedia's default is its own row, and a label two providers share says which", () => {
    const { pane, emit } = setup();
    const haiku = { label: "Claude Haiku 5.5", available: true, contextWindow: 200000, effort: true, defaultEffort: "medium" as const, effortLevels: ["low" as const, "medium" as const, "high" as const] };
    emit({ kind: "choices", models: { default: "anthropic/claude-haiku-5-5", models: [
      { ref: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", provider: "anthropic", available: true, contextWindow: 200000, effort: false },
      { ...haiku, ref: "anthropic/claude-haiku-5-5", provider: "anthropic" },
      { ...haiku, ref: "opencode-go/claude-haiku-5-5", provider: "opencode-go" },
    ], modes: [] } });
    const model = pane.root.querySelector<HTMLSelectElement>('select[data-chip="model"]')!;
    expect([...model.options].map((o) => [o.value, o.textContent])).toEqual([
      ["anthropic/claude-opus-5-5", "Claude Opus 5.5"],
      // The chosen one is the chip's text: the model alone, its provider in the hover.
      ["", "Claude Haiku 5.5"],
      ["opencode-go/claude-haiku-5-5", "Claude Haiku 5.5 · opencode-go"],
    ]);
    expect(model.value).toBe("");
    expect(model.closest(".pill")?.getAttribute("title")).toContain("Claude Haiku 5.5 · anthropic");
    expect(modelOptions({ default: "anthropic/claude-haiku-5-5", models: [
      { ...haiku, ref: "anthropic/claude-haiku-5-5", provider: "anthropic" },
      { ...haiku, ref: "opencode-go/claude-haiku-5-5", provider: "opencode-go" },
    ], modes: [] }, "")[0]?.label).toBe("Claude Haiku 5.5 · anthropic");
    const effort = pane.root.querySelector<HTMLSelectElement>('select[data-chip="effort"]')!;
    expect([...effort.options].map((o) => [o.value, o.textContent])).toEqual([["low", "low"], ["", "medium"], ["high", "high"]]);
    expect(effort.value).toBe("");
  });

  it("shows the latest turn's edited files under it, with Undo and then Redo", () => {
    const { pane, emit, sent } = setup();
    emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: ["threads.restore-json"] } } } as Notice);
    emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-1" })] });
    pane.openThread("t-1");
    emit({ kind: "caught", thread: "t-1" } as never);
    expect(sent).toContainEqual({ op: "turn", cwd: "/r", thread: "t-1" });
    emit({ kind: "turn", thread: "t-1", files: [{ path: "src/a.ts", added: 3, removed: 1 }, { path: "README.md", added: 1, removed: 0 }] } as Notice);
    const card = () => pane.root.querySelector<HTMLElement>(".card.turn")!;
    expect(card().textContent).toContain("Edited 2 files");
    expect(card().textContent).toContain("+4");
    expect([...card().querySelectorAll(".file .m.ell")].map((n) => n.textContent)).toEqual(["src/a.ts", "README.md"]);
    buttons(card(), "Undo")[0]!.click();
    expect(sent.at(-1)).toEqual({ op: "restore", cwd: "/r", thread: "t-1" });
    expect(buttons(card(), "Undoing…")[0]!.disabled).toBe(true);
    emit({ kind: "restored", cwd: "/r", thread: "t-1", result: { action: "undo", restored: ["src/a.ts", "README.md"], skipped: [] } } as Notice);
    expect(card().textContent).toContain("Undid 2 files");
    buttons(card(), "Redo")[0]!.click();
    expect(sent.at(-1)).toEqual({ op: "restore", cwd: "/r", thread: "t-1", redo: true });
    // A turn that changed nothing draws no card.
    emit({ kind: "turn", thread: "t-1", files: [] } as Notice);
    expect(pane.root.querySelector(".card.turn")).toBeNull();
  });

  describe("edit and rewind from a message", () => {
    const runs = [{ id: "r1", prompt: "fix sum" }, { id: "r2", prompt: "add a test", permission: "workspace" }];
    const result = { kind: "result", subtype: "success", text: "done", cost_usd: 0, turns: 1, wall_ms: 1000, evidence: null };
    const open = (capabilities = ["threads.fork", "threads.restore-json"], over: Partial<ThreadInfo> = {}) => {
      const s = setup();
      s.emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities } } } as Notice);
      s.emit({ kind: "threads", cwd: "/r", threads: [info({ id: "t-1", runs, ...over } as Partial<ThreadInfo>)] });
      s.pane.openThread("t-1");
      s.emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "fix sum", images: [] }, result, { kind: "user", text: "add a test", images: [] }, result], run_cost: 0 } as Notice);
      s.emit({ kind: "caught", thread: "t-1" } as never);
      return s;
    };
    const msgs = (pane: AgentPane) => [...pane.root.querySelectorAll<HTMLElement>(".umsg")];
    const act = (pane: AgentPane, n: number, which: string) => msgs(pane)[n - 1]!.querySelector<HTMLButtonElement>(`[data-act="${which}"]`)!;

    it("offers Edit and Rewind on each message that started a run, from a cedia that forks and rewinds", () => {
      expect(msgs(open().pane).map((m) => m.dataset.run)).toEqual(["1", "2"]);
      expect(msgs(open(["threads.fork"]).pane)).toEqual([]);
      expect(msgs(open(undefined, { status: "working", state: "working" } as Partial<ThreadInfo>).pane)).toEqual([]);
    });

    it("edits a message in the composer and sends it as a fork from just before its run", () => {
      const { pane, sent } = open();
      type(pane, "half a thought");
      act(pane, 1, "edit").click();
      expect(pane.composer.value).toBe("fix sum");
      expect(pane.root.querySelector(".card.editing")?.textContent).toContain("Editing message 1");
      // Escape gives the draft back.
      pane.composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(pane.composer.value).toBe("half a thought");
      expect(pane.root.querySelector(".card.editing")).toBeNull();
      act(pane, 1, "edit").click();
      type(pane, "fix sum for negative numbers");
      enter(pane);
      expect(sent.at(-1)).toEqual({ op: "fork", cwd: "/r", thread: "t-1", run: "r1", text: "fix sum for negative numbers", permission: "workspace" });
      expect(pane.root.querySelector(".card.editing")).toBeNull();
    });

    it("rewinds after asking, says why cedia refused, and goes past it with Rewind anyway", () => {
      const { pane, sent, emit } = open();
      act(pane, 2, "rewind").click();
      const card = () => pane.root.querySelector<HTMLElement>(".card.rewind");
      expect(card()?.textContent).toContain("Rewind to before message 2?");
      buttons(card()!, "Rewind")[0]!.click();
      expect(sent.at(-1)).toEqual({ op: "rewind", cwd: "/r", thread: "t-1", n: 2 });
      emit({ kind: "rewound", cwd: "/r", thread: "t-1", n: 2, result: { error: "src/a.ts changed since the run that wrote it", force: true } } as Notice);
      expect(card()?.textContent).toContain("changed since");
      buttons(card()!, "Rewind anyway")[0]!.click();
      expect(sent.at(-1)).toEqual({ op: "rewind", cwd: "/r", thread: "t-1", n: 2, force: true });
      const before = sent.length;
      emit({ kind: "rewound", cwd: "/r", thread: "t-1", n: 2, result: { run: "r2", restored: ["src/a.ts"] } } as Notice);
      expect(card()).toBeNull();
      // Drawn again from cedia's files, with the message's words back in the composer.
      expect(sent.slice(before)).toContainEqual({ op: "open", cwd: "/r", thread: "t-1" });
      expect(pane.composer.value).toBe("add a test");
    });

    it("cancels a rewind, and leaves a refusal that cannot be forced without its button", () => {
      const { pane, sent, emit } = open();
      act(pane, 1, "rewind").click();
      buttons(pane.root.querySelector<HTMLElement>(".card.rewind")!, "Cancel")[0]!.click();
      expect(pane.root.querySelector(".card.rewind")).toBeNull();
      act(pane, 1, "rewind").click();
      buttons(pane.root.querySelector<HTMLElement>(".card.rewind")!, "Rewind")[0]!.click();
      emit({ kind: "rewound", cwd: "/r", thread: "t-1", n: 1, result: { error: "the session the run started in is gone" } } as Notice);
      expect(buttons(pane.root.querySelector<HTMLElement>(".card.rewind")!, "Rewind")[0]!.disabled).toBe(true);
      expect(sent.filter((r) => r.op === "rewind")).toHaveLength(1);
    });
  });

  it("opens Synara's model picker from the model chip: search, pick a model, pick an effort", () => {
    const { pane, emit, sent } = setup();
    emit({ kind: "choices", models: { default: "anthropic/opus", models: [{ ref: "anthropic/opus", label: "Opus 5.5", provider: "anthropic", available: true, contextWindow: 200000, effort: true, effortLevels: ["low", "high"] }, { ref: "anthropic/haiku", label: "Haiku 5.5", provider: "anthropic", available: true, contextWindow: 200000, effort: true, effortLevels: ["low", "high"] }, { ref: "openrouter/k", label: "Kimi K2", provider: "openrouter", available: true, contextWindow: 200000, effort: false }], modes: [] }, permissions: { default: "workspace", modes: [{ mode: "workspace", label: "Workspace", description: "" }] } });
    const chip = () => pane.root.querySelector<HTMLElement>(".composer .pill.model")!;
    chip().click();
    const panel = () => pane.root.querySelector<HTMLElement>(".model-picker");
    expect([...panel()!.querySelectorAll(".mp-tab")].map((g) => g.textContent)).toEqual(["All", "anthropic", "openrouter"]);
    expect([...panel()!.querySelectorAll(".mp-group")].map((g) => g.textContent)).toEqual(["anthropic", "openrouter"]);
    expect([...panel()!.querySelectorAll(".mp-dot")].map((b) => b.getAttribute("aria-label"))).toEqual(["low", "high"]);
    [...panel()!.querySelectorAll<HTMLButtonElement>(".mp-tab")][2]!.click();
    expect([...panel()!.querySelectorAll(".mp-row .mp-label")].map((r) => r.textContent)).toEqual(["Kimi K2"]);
    [...panel()!.querySelectorAll<HTMLButtonElement>(".mp-tab")][0]!.click();
    const field = panel()!.querySelector<HTMLInputElement>("input")!;
    field.value = "haiku";
    field.dispatchEvent(new Event("input"));
    expect([...panel()!.querySelectorAll(".mp-row .mp-label")].map((r) => r.textContent)).toEqual(["Haiku 5.5"]);
    panel()!.querySelector<HTMLButtonElement>(".mp-row")!.click();
    expect(panel()).toBeNull();
    expect(pane.root.querySelector<HTMLSelectElement>('select[data-chip="model"]')!.value).toBe("anthropic/haiku");
    chip().click();
    [...panel()!.querySelectorAll<HTMLButtonElement>(".mp-dot")].find((b) => b.getAttribute("aria-label") === "high")!.click();
    expect(pane.root.querySelector<HTMLSelectElement>('select[data-chip="effort"]')!.value).toBe("high");
    pane.menu("model");
    panel()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel()).toBeNull();
    type(pane, "go");
    enter(pane);
    expect(sent.at(-1)).toMatchObject({ op: "prompt", model: "anthropic/haiku", effort: "high" });
  });

  it("gives each picker pill an icon and a hover with its value, for a narrow pane that shows the icons alone", () => {
    const { pane, emit } = setup();
    emit({ kind: "choices", models: { default: "anthropic/claude-opus-5-5", models: [{ ref: "anthropic/claude-opus-5-5", label: "Opus 5.5", provider: "anthropic", available: true, contextWindow: 200000, effort: true, effortLevels: ["low", "high"] }], modes: [] }, permissions: { default: "workspace", modes: [{ mode: "workspace", label: "Workspace", description: "" }] } });
    // The model and its effort share one pill, as Synara's model picker does.
    for (const [cls, icon, title] of [["model.merged", "i-bolt", "Model (Cmd+Shift+I): Opus 5.5 · Effort (Cmd+Shift+E): effort"], ["permission", "i-shield", "Permission (Cmd+Shift+M): Workspace"]]) {
      const pill = pane.root.querySelector<HTMLElement>(`.composer .pill.${cls}`)!;
      expect(pill.querySelector(`svg.${icon}`)).not.toBeNull();
      expect(pill.title).toBe(title);
    }
  });
});

describe("agent pane while a thread streams", () => {
  const models = { default: "a/m", models: [{ ref: "a/m", label: "M", provider: "a", available: true, contextWindow: 200000, effort: false }], modes: [] };
  const permissions = { default: "workspace", modes: [{ mode: "read-only", label: "Read", description: "" }, { mode: "workspace", label: "Write", description: "" }] };
  const streaming = () => {
    const t = setup();
    t.emit({ kind: "choices", models, permissions } as Notice);
    t.emit({ kind: "threads", cwd: "/r", threads: [info({ status: "working", state: "working", pending: ["m-1"], messages: [{ id: "m-1", from: "user", text: "later", at: "" }] })] });
    t.pane.openThread("t-1");
    t.emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "fix", images: [] }, { kind: "text", text: "on", streaming: true }], run_cost: 0 });
    t.emit({ kind: "caught", thread: "t-1" });
    return t;
  };
  const controls = (root: HTMLElement) => ({
    picker: root.querySelector("select.threads"),
    permission: root.querySelector('select[data-chip="permission"]'),
    model: root.querySelector('select[data-chip="model"]'),
    queued: buttons(root, "Stop and send")[0],
  });

  it("keeps the header's, the composer's and the queue's controls in place as text streams in", () => {
    const { pane, emit } = streaming();
    const before = controls(pane.root);
    expect(Object.values(before).every(Boolean)).toBe(true);
    emit({ kind: "text", thread: "t-1", index: 1, append: " it" });
    emit({ kind: "blocks", thread: "t-1", from: 1, blocks: [{ kind: "text", text: "on it, done", streaming: true }], run_cost: 0.01 });
    expect(pane.root.querySelector(".ans")?.textContent).toBe("on it, done");
    const after = controls(pane.root);
    expect(after.picker).toBe(before.picker);
    expect(after.permission).toBe(before.permission);
    expect(after.model).toBe(before.model);
    expect(after.queued).toBe(before.queued);
  });

  it("leaves the pane as drawn for another thread's notice", () => {
    const { pane, emit } = streaming();
    const log = pane.root.querySelector(".log")!.innerHTML;
    const picker = pane.root.querySelector("select.threads");
    emit({ kind: "blocks", thread: "t-2", from: 0, blocks: [{ kind: "text", text: "elsewhere", streaming: true }], run_cost: 5 });
    emit({ kind: "text", thread: "t-2", index: 0, append: " more" });
    emit({ kind: "status", thread: "t-2", status: "done" });
    emit({ kind: "threads", cwd: "/other", threads: [] });
    expect(pane.root.querySelector(".log")!.innerHTML).toBe(log);
    expect(pane.root.querySelector("select.threads")).toBe(picker);
  });

  it("still draws what changed in the header and composer", () => {
    const { pane, emit } = streaming();
    emit({ kind: "blocks", thread: "t-1", from: 1, blocks: [{ kind: "text", text: "on", streaming: false }], run_cost: 0.25 });
    expect(pane.root.textContent).toContain("$0.25");
    emit({ kind: "status", thread: "t-1", status: "done" });
    expect(pane.composer.placeholder).not.toContain("waits");
  });
});

describe("agent pane answers", () => {
  it("draws an answer's markdown and opens its links outside the window", () => {
    const urls: string[] = [];
    const { pane, emit } = setup({ openUrl: (u) => urls.push(u) });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "text", text: "Done: see [the PR](https://github.com/o/r/pull/2).\n\n```sh\nnpm test\n```", streaming: false }], run_cost: 0 });
    const ans = pane.root.querySelector(".ans")!;
    expect(ans.querySelector("pre code")?.textContent).toBe("npm test");
    const link = ans.querySelector("a")!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(urls).toEqual(["https://github.com/o/r/pull/2"]);
  });
});

describe("agent pane cards", () => {
  it("leads the Git card with Push & open PR, then View PR once the thread has one", () => {
    const urls: string[] = [];
    const { pane, emit, last } = setup({ openUrl: (u) => urls.push(u) });
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix", base: "origin/main", ahead: 1, behind: 0, upstream: null, unpushed: 1, changed: 0 } } });
    pane.root.querySelector<HTMLButtonElement>(".chip.git")!.click();
    const main = () => pane.root.querySelector<HTMLButtonElement>(".card.git .quick-main")!;
    expect(main().textContent).toBe("Push & open PR");
    main().click();
    expect(last()).toEqual({ op: "pr_check", cwd: "/r", thread: "t-1" });
    expect(pane.root.querySelector(".card.ship")?.textContent).toContain("Checking where the PR would go");
    emit({ kind: "threads", cwd: "/r", threads: [info({ pr: { number: 3, url: "https://github.com/o/r/pull/3", state: "open", ci: "passing", conflict: false, review: null, fixing: false } })] });
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix", base: "origin/main", ahead: 1, behind: 0, upstream: "origin/fix", unpushed: 0, changed: 0 } } });
    expect(main().textContent).toBe("View PR");
    main().click();
    expect(urls).toEqual(["https://github.com/o/r/pull/3"]);
  });

  it("offers one Commit: the Git card's goes while the commit card under the turn shows", () => {
    const { pane, emit } = setup();
    emit({ kind: "welcome", daemon: "0", cedia: { Ok: { name: "cedia", version: "1", protocol: "x", capabilities: ["commit"] } } } as Notice);
    emit({ kind: "threads", cwd: "/r", threads: [info({})] });
    pane.openThread("t-1");
    emit({ kind: "git", thread: "t-1", state: { Ok: { branch: "fix", base: "origin/main", ahead: 0, behind: 0, upstream: null, unpushed: 0, changed: 1 } } });
    pane.root.querySelector<HTMLButtonElement>(".chip.git")!.click();
    expect(buttons(pane.root, "Commit")).toHaveLength(1);
    expect(pane.root.querySelector(".card.git")?.textContent).toContain("Commit");
    emit({ kind: "review", thread: "t-1", review: { files: [{ path: "a.ts", added: 1, removed: 0, binary: false, hunks: [] }] } as Review });
    expect(buttons(pane.root, "Commit")).toHaveLength(1);
    expect(pane.root.querySelector(".card.git")?.textContent).not.toContain("Commit");
    expect(pane.root.querySelector(".card.ship")?.textContent).toContain("Commit");
  });
});
