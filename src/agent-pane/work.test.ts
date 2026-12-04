// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { Block } from "./block.js";
import { items } from "./items.js";
import { renderItems } from "./render.js";
import { foldWork, workedFor } from "./work.js";

const tool = (name: string, extra: Partial<Block & { kind: "tool" }> = {}): Block => ({
  kind: "tool", call_id: name, name, input: { command: name }, permission: null, output: "", is_error: false, exit_code: 0, started_at: null, ms: 5, state: "done", status: "completed", ...extra,
} as Block);
const session = (model = "faux/scripted"): Block => ({ kind: "session", role: "code", model });
const user = (text: string): Block => ({ kind: "user", text, images: [] });
const text = (t: string, streaming = false): Block => ({ kind: "text", text: t, streaming });
const think: Block = { kind: "thinking", text: "hmm", streaming: false, ms: 2000 };
const result = (wall_ms: number | null): Block => ({ kind: "result", subtype: "success", text: "done", cost_usd: 0.01, turns: 2, wall_ms, evidence: null });

describe("work folding", () => {
  const run = [session(), user("fix it"), think, tool("bash"), text("looking"), tool("read"), text("Fixed."), result(73_000)];

  it("folds a finished run's work into one line above its answer", () => {
    const list = items(foldWork(run, "answers"));
    expect(list.map((i) => i.k)).toEqual(["user", "work", "answer", "receipt"]);
    const work = list[1] as Extract<(typeof list)[number], { k: "work" }>;
    expect(work.items.map((i) => i.k)).toEqual(["think", "tools", "answer", "tools"]);
    expect(work.ms).toBe(73_000);
  });

  it("leaves a running run, a run with no answer, and All tools as they were", () => {
    expect(items(foldWork(run.slice(0, 6), "all")).some((i) => i.k === "work")).toBe(false);
    expect(items(foldWork(run, "all")).some((i) => i.k === "work")).toBe(false);
    expect(items(foldWork(run.slice(0, 6), "answers")).some((i) => i.k === "work")).toBe(false);
    const failed = [user("go"), tool("bash", { is_error: true, status: "failed" } as never), result(1000)];
    expect(items(foldWork(failed, "answers")).map((i) => i.k)).toEqual(["user", "tools", "receipt"]);
  });

  it("draws the line closed, with its time", () => {
    const root = renderItems(document, items(foldWork(run, "answers")));
    const work = root.querySelector("details.work") as HTMLDetailsElement;
    expect(work.open).toBe(false);
    expect(work.querySelector("summary")?.textContent).toBe("Worked for 1m 13s");
    expect(work.querySelectorAll(".wbody > *")).toHaveLength(4);
  });

  it("says the time as Synara's line does", () => {
    expect(workedFor(null)).toBe("Worked");
    expect(workedFor(400)).toBe("Worked for 1s");
    expect(workedFor(12_000)).toBe("Worked for 12s");
    expect(workedFor(73_000)).toBe("Worked for 1m 13s");
  });
});

describe("session dividers", () => {
  it("say nothing for a new run on the same session, and mark a handoff or a new model", () => {
    const blocks = [session(), user("a"), text("A"), result(1), session(), user("b"), text("B"), result(1)];
    expect(items(blocks).some((i) => i.k === "divider")).toBe(false);
    const swapped = [session(), user("a"), text("A"), result(1), session("other/model"), user("b")];
    expect(items(swapped).filter((i) => i.k === "divider")).toEqual([{ k: "divider", text: "code · other/model" }]);
    const handoff = [session(), user("a"), text("A"), session(), text("B")];
    expect(items(handoff).filter((i) => i.k === "divider")).toHaveLength(1);
  });
});
