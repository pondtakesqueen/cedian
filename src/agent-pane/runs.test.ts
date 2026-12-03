// Which of the person's messages started a run, for Edit and Rewind (items.ts `withRuns`).
import { describe, expect, it } from "vitest";
import { withRuns, type Item } from "./items";

const user = (text: string): Item => ({ k: "user", text, images: 0 });
const answer = (text: string): Item => ({ k: "answer", text, streaming: false });
const receipt: Item = { k: "receipt", subtype: "success", verified: true, unverified: 0, verdict: "", turns: 1, seconds: 1, costUsd: 0, checks: [], changed: null };
const marks = (list: Item[]) => list.flatMap((i) => (i.k === "user" ? [i.run ? `${i.run.n}:${i.run.id}` : "-"] : []));

describe("withRuns", () => {
  it("marks each run's first message, in order, by its number from 1", () => {
    const list = [user("fix sum"), answer("done"), receipt, user("now add a test"), answer("ok"), receipt];
    expect(marks(withRuns(list, [{ id: "r1", prompt: "fix sum" }, { id: "r2", prompt: "now add a test" }]))).toEqual(["1:r1", "2:r2"]);
  });

  it("leaves a message sent into a working run unmarked", () => {
    const list = [user("fix sum"), answer("on it"), user("also the docs"), answer("done"), receipt, user("thanks, ship it")];
    expect(marks(withRuns(list, [{ id: "r1", prompt: "fix sum" }, { id: "r2", prompt: "thanks, ship it" }]))).toEqual(["1:r1", "-", "2:r2"]);
  });

  it("finds a prompt behind a lead cedia put first, and in other spacing", () => {
    const list = [user("Context: the repo is a CLI.\n\nfix   the\nsum")];
    expect(marks(withRuns(list, [{ id: "r1", prompt: "fix the sum" }]))).toEqual(["1:r1"]);
  });

  it("edits the whole message when the thread kept only the start of its prompt", () => {
    const long = "x".repeat(600);
    const [item] = withRuns([user(long)], [{ id: "r1", prompt: long.slice(0, 500) }]);
    expect(item!.k === "user" && item!.run?.text).toBe(long);
    const [short] = withRuns([user("fix sum")], [{ id: "r1", prompt: "fix sum" }]);
    expect(short!.k === "user" && short!.run?.text).toBe("fix sum");
  });

  it("marks nothing when the thread has no runs, or a message matches none", () => {
    const list = [user("fix sum"), receipt];
    expect(withRuns(list, [])).toBe(list);
    expect(marks(withRuns(list, [{ id: "r1", prompt: "something else" }]))).toEqual(["-"]);
    expect(marks(withRuns(list, [{ id: "r1", prompt: "  " }]))).toEqual(["-"]);
  });
});
