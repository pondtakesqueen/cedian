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
