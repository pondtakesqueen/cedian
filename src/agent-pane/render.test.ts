// @vitest-environment happy-dom
// The log as it streams: what the person opened stays open, and a growing answer keeps its element.
import { describe, expect, it } from "vitest";
import type { Item } from "./items";
import { ItemsView } from "./render";

const call = (name: string, running = false) => ({ name, detail: name, failed: false, running, ms: running ? null : 5, exitCode: null });

describe("the log's items as they stream", () => {
  it("keeps a Thinking the person opened open while it grows", () => {
    const view = new ItemsView(document);
    view.update([{ k: "think", text: "a", seconds: null, streaming: true }]);
    const think = view.root.querySelector("details")!;
    think.open = true;
    view.update([{ k: "think", text: "a b", seconds: null, streaming: true }]);
    const now = view.root.querySelector("details")!;
    expect(now.open).toBe(true);
    expect(now.textContent).toContain("a b");
    view.update([{ k: "think", text: "a b c", seconds: 3, streaming: false }]);
    expect(view.root.querySelector("details")!.open).toBe(true);
    expect(view.root.querySelector("summary")!.textContent).toBe("Thought for 3s");
  });

  it("keeps a run of tools the person opened open as calls come in and end", () => {
    const view = new ItemsView(document);
    view.update([{ k: "tools", calls: [call("read", true)], running: true, failure: null }]);
    view.root.querySelector("details")!.open = true;
    view.update([{ k: "tools", calls: [call("read"), call("bash", true)], running: true, failure: null }]);
    expect(view.root.querySelector("details")!.open).toBe(true);
    expect(view.root.querySelectorAll(".ti")).toHaveLength(2);
  });

  it("grows a streaming answer in its own element", () => {
    const view = new ItemsView(document);
    const answer = (text: string, streaming: boolean): Item[] => [{ k: "user", text: "hi", images: 0 }, { k: "answer", text, streaming }];
    view.update(answer("He", true));
    const first = view.root.querySelector(".ans")!;
    const user = view.root.querySelector(".ubub")!;
    view.update(answer("Hello", true));
    view.update(answer("Hello there", false));
    expect(view.root.querySelector(".ans")).toBe(first);
    expect(view.root.querySelector(".ubub")).toBe(user);
    expect(first.textContent).toBe("Hello there");
    expect(first.classList.contains("streaming")).toBe(false);
    expect(first.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("a long thread's log", () => {
  const users = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ k: "user", text: `m${i}`, images: 0 }));

  it("restores an earlier answer's paragraph in a new log with different wrapping", () => {
    const items: Item[] = [{ k: "answer", text: "First paragraph.\n\nSecond paragraph.", streaming: false }, ...users(250)];
    const source = new ItemsView(document);
    const log = document.createElement("div");
    log.append(source.update(items));
    source.earlier();
    const box = (top: number, height: number) => new DOMRect(0, top, 300, height);
    log.getBoundingClientRect = () => box(100, 300);
    source.root.querySelector(".history-batch")!.getBoundingClientRect = () => box(10, 1000);
    source.root.querySelector(".ans")!.getBoundingClientRect = () => box(10, 300);
    const [first, second] = source.root.querySelectorAll(".ans p");
    first!.getBoundingClientRect = () => box(10, 80);
    second!.getBoundingClientRect = () => box(105, 200);
    const place = source.readingPlace(log)!;
    expect(place).toMatchObject({ index: 0, childPath: [1], offset: 5 });

    const target = new ItemsView(document);
    const floatingLog = document.createElement("div");
    const index = target.showPlace(items, place);
    expect(index).toBe(0);
    floatingLog.append(target.update(items));
    floatingLog.getBoundingClientRect = () => box(200, 250);
    target.root.querySelector(".history-batch")!.getBoundingClientRect = () => box(200, 1000);
    const paragraph = target.root.querySelectorAll(".ans p")[1]!;
    paragraph.getBoundingClientRect = () => box(455, 250);
    target.restorePlace(floatingLog, place, index!);
    expect(floatingLog.scrollTop).toBe(250);
  });

  it("opens on its latest items, and draws earlier ones a step at a time, then all", () => {
    const view = new ItemsView(document);
    view.update(users(ItemsView.TAIL * 2 + 50));
    const texts = () => [...view.root.querySelectorAll(".ubub")].map((n) => n.textContent);
    expect(texts()).toHaveLength(ItemsView.TAIL);
    expect(texts().at(-1)).toBe(`m${ItemsView.TAIL * 2 + 49}`);
    expect(view.root.querySelector(".earlier")?.textContent).toBe(`Show ${ItemsView.TAIL} earlier of ${ItemsView.TAIL + 50}`);
    const last = [...view.root.querySelectorAll(".ubub")].at(-1);
    expect(view.earlier()).toBe(true);
    expect(texts()).toHaveLength(ItemsView.TAIL * 2);
    expect([...view.root.querySelectorAll(".ubub")].at(-1)).toBe(last);
    expect(view.all()).toBe(true);
    expect(texts()).toHaveLength(ItemsView.TAIL * 2 + 50);
    expect(texts()[0]).toBe("m0");
    expect(view.root.querySelector(".earlier")).toBeNull();
    expect(view.earlier()).toBe(false);
  });

  it("keeps the earlier items it drew as the thread grows", () => {
    const view = new ItemsView(document);
    view.update(users(ItemsView.TAIL + 10));
    view.earlier();
    view.update(users(ItemsView.TAIL + 11));
    expect(view.hidden).toBe(0);
    expect(view.root.querySelectorAll(".ubub")).toHaveLength(ItemsView.TAIL + 11);
  });
});

describe("a computer call refused for an unapproved app", () => {
  const tool = (over: object) => ({ kind: "tool", call_id: "c", name: "computer", input: { action: "read", app: "Notes" }, permission: null, output: null, is_error: true, exit_code: null, started_at: null, ms: 3, state: "done", status: "completed", ...over }) as never;
  it("offers Allow for the app cedia names, and nothing for an app it never drives", async () => {
    const { items, unapprovedApp } = await import("./items");
    const refused = tool({ output: "Notes is not approved for computer use in this session. The owner can approve it, or allow computer(com.apple.Notes)" });
    expect(unapprovedApp(refused)).toBe("com.apple.Notes");
    expect(unapprovedApp(tool({ output: "Terminal is never driven by an agent (secrets, terminals and system settings are off limits)" }))).toBeUndefined();
    expect(unapprovedApp(tool({ name: "bash", output: "is not approved for computer use, allow computer(x)" }))).toBeUndefined();
    const view = new ItemsView(document);
    view.update(items([refused]));
    const allow = view.root.querySelector<HTMLButtonElement>("[data-approve-app]")!;
    expect(allow.dataset.approveApp).toBe("com.apple.Notes");
    expect(allow.textContent).toBe("Allow com.apple.Notes for computer use");
  });
});
