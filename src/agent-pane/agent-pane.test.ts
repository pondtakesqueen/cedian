// @vitest-environment happy-dom
// The agent pane replays cedia's recorded fixtures: the blocks the daemon's fold makes of each
// (recorded by `daemon/crates/cedian_agent/tests/replay.rs` at the cedia pin), applied as
// `Notice::Blocks`, grouped and drawn.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isBlock, type Block } from "./block";
import { items, shownText } from "./items";
import { duration, itemLabel, ItemsView, renderItems, verdictLine } from "./render";
import { applyBlocks, applyText, emptyView } from "./view";

// node:path, not URL: happy-dom puts its own URL in the test's globals.
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../daemon/crates/cedian_agent/tests/replay");
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith(".blocks.json"))
  .map((f) => f.slice(0, -".blocks.json".length))
  .sort();

function load(name: string): Record<string, Block[]> {
  return JSON.parse(readFileSync(join(dir, `${name}.blocks.json`), "utf8"));
}

/** The rendered pane as lines of text, one per drawn element that holds text. */
function outline(root: HTMLElement): string {
  const lines: string[] = [];
  for (const node of root.querySelectorAll('.col [role="group"]')) {
    const leaves = [node, ...node.querySelectorAll("*")].filter((e) => e.children.length === 0);
    const texts = leaves.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    lines.push(`[${node.className}] ${texts.join(" | ")}`);
  }
  return lines.join("\n");
}

describe("agent pane", () => {
  it("keeps the earlier items' elements while the streaming tail changes", () => {
    const view = new ItemsView(document);
    const history = Array.from({ length: 130 }, (_, i) => ({ k: "answer" as const, text: `Earlier ${i}`, streaming: false }));
    const live = { k: "answer" as const, text: "Live", streaming: true };
    const root = view.update([...history, live]);
    const first = root.querySelector(".ans");
    expect(root.querySelector(".streaming")?.textContent).toBe("Live");
    view.update([...history, { ...live, text: "Live more" }]);
    expect(root.querySelector(".streaming")?.textContent).toBe("Live more");
    expect(root.querySelector(".ans")).toBe(first);
    expect(first?.textContent).toBe("Earlier 0");
  });

  it("has cedia's fixtures", () => {
    expect(fixtures).toEqual(["ask", "denied-call", "edit-and-check", "handoff", "subthread"]);
  });

  for (const name of fixtures) {
    describe(name, () => {
      const view = load(name);

      it("reads every block the daemon sends", () => {
        for (const block of Object.values(view).flat()) expect(isBlock(block), JSON.stringify(block)).toBe(true);
      });

      it("rebuilds the same view from notices sent one block at a time", () => {
        const own = view[""];
        let state = emptyView("t-00000001");
        own.forEach((block, i) => {
          state = applyBlocks(state, { kind: "blocks", thread: "t-00000001", from: i, blocks: [block], run_cost: 0 });
        });
        // A later notice replaces from its index on, as a streamed text block is replaced.
        state = applyBlocks(state, { kind: "blocks", thread: "t-00000001", from: 1, blocks: own.slice(1), run_cost: 0 });
        expect(state.blocks).toEqual(own);
        for (const [sub, blocks] of Object.entries(view).filter(([k]) => k !== "")) {
          state = applyBlocks(state, { kind: "blocks", thread: "t-00000001", sub, from: 0, blocks, run_cost: 0 });
          expect(state.subthreads.get(sub)).toEqual(blocks);
        }
        expect(state.blocks).toEqual(own);
      });

      it("draws", () => {
        const drawn = Object.entries(view)
          .map(([sub, blocks]) => `${sub || "thread"}:\n${outline(renderItems(document, items(blocks)))}`)
          .join("\n");
        expect(drawn).toMatchSnapshot();
      });
    });
  }

  it("an append grows the streaming text or thinking block it names, a sub-thread's too", () => {
    let view = applyBlocks(emptyView("t-1"), { kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "thinking", text: "hm", streaming: true, ms: null }, { kind: "text", text: "on", streaming: true }], run_cost: 0 });
    view = applyBlocks(view, { kind: "blocks", thread: "t-1", sub: "t-2", from: 0, blocks: [{ kind: "text", text: "a", streaming: true }], run_cost: 0 });
    view = applyText(view, { kind: "text", thread: "t-1", index: 0, append: "m" });
    view = applyText(view, { kind: "text", thread: "t-1", index: 1, append: " it" });
    view = applyText(view, { kind: "text", thread: "t-1", sub: "t-2", index: 0, append: "b" });
    view = applyText(view, { kind: "text", thread: "t-9", index: 1, append: "x" });
    expect(view.blocks.map((b) => (b as { text: string }).text)).toEqual(["hmm", "on it"]);
    expect(view.subthreads.get("t-2")).toEqual([{ kind: "text", text: "ab", streaming: true }]);
  });

  it("folds all pairs of short stream chunks without changing other writers or earlier snapshots", () => {
    const answer: Block = { kind: "text", text: "start", streaming: true };
    const view = applyBlocks(emptyView("t"), { kind: "blocks", thread: "t", from: 0, blocks: [answer], run_cost: 0 });
    const start = applyBlocks(view, { kind: "blocks", thread: "t", sub: "child", from: 0, blocks: [answer], run_cost: 0 });
    for (const sub of [undefined, "child"]) {
      for (const a of ["", "x", "\n", "🙂"]) {
        for (const b of ["", "x", "\n", "🙂"]) {
          const append = (base: typeof start, text: string) => applyText(base, { kind: "text", thread: "t", sub, index: 0, append: text });
          const first = append(start, a);
          const second = append(first, b);
          const block = (value: typeof start) => (sub ? value.subthreads.get(sub) : value.blocks)?.[0];
          expect(block(first)).toEqual({ ...answer, text: answer.text + a });
          expect(block(second)).toEqual({ ...answer, text: answer.text + a + b });
          expect(block(start)).toBe(answer);
          expect(sub ? second.blocks : second.subthreads).toBe(sub ? start.blocks : start.subthreads);
        }
      }
    }
    for (const sub of [undefined, "child", "missing"]) {
      for (const index of [-1, 1, 5]) {
        expect(applyText(start, { kind: "text", thread: "t", sub, index, append: "bad" })).toBe(start);
      }
    }
  });

  it("marks a checked success verified and a denial failed", () => {
    const checked = items(load("edit-and-check")[""]);
    expect(checked.find((i) => i.k === "receipt")).toMatchObject({ verified: true, checks: [{ exitCode: 0 }] });
    const denied = items(load("denied-call")[""]).find((i) => i.k === "tools");
    expect(denied).toMatchObject({ failure: expect.stringContaining("denied by deny-list:deploy") });
  });

  it("shows the person's message without the plan note cedia adds for the model", () => {
    expect(shownText('fix the bug\n\n<plan-pending by="claude-code:opus@medium">\nA plan is being written now.\n</plan-pending>')).toBe("fix the bug");
    expect(shownText("a <b> stays")).toBe("a <b> stays");
  });


  it("says how a run of tools went: running, failed with its exit code, or how long it took", () => {
    const row = (over: object) => ({ name: "bash", detail: "npm test", failed: false, running: false, ms: 1200, exitCode: 0, ...over });
    const draw = (calls: object[], running = false, failure: string | null = null) => renderItems(document, [{ k: "tools", calls: calls as never, running, failure }]);
    expect(draw([row({}), row({ ms: 40 })]).querySelector(".tline .side")?.textContent).toBe("1.2s");
    const failed = draw([row({ failed: true, exitCode: 1 })], false, "1 test failed");
    expect(failed.querySelector(".tline .side")?.textContent).toBe("1 failed");
    expect(failed.querySelector(".ti.bad .k")?.textContent).toBe("exit 1");
    expect(failed.querySelector("details.tools.fail")?.hasAttribute("open")).toBe(true);
    expect(draw([row({ running: true, ms: null })], true).querySelector(".tline .side")?.textContent).toBe("running");
    expect([duration(40), duration(1200), duration(12_400), duration(125_000)]).toEqual(["40ms", "1.2s", "12s", "2m 5s"]);
  });

  it("labels each item for a screen reader: who said it, or what it is and how it went", () => {
    const root = renderItems(document, [
      { k: "user", text: "fix it", images: 1 },
      { k: "answer", text: "On it", streaming: true },
      { k: "tools", calls: [{ name: "bash", detail: "bun test", failed: true }, { name: "read", detail: "a.ts", failed: false }] as never, running: false, failure: "exit 1" },
    ]);
    const groups = [...root.querySelectorAll('[role="group"]')];
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["You, with 1 image", "cedia is answering", "2 tool calls, 1 failed"]);
    expect(groups[1]!.getAttribute("aria-busy")).toBe("true");
    expect(itemLabel({ k: "receipt", subtype: "success", verified: false, unverified: 2, verdict: "", turns: 1, seconds: null, costUsd: 0, checks: [], changed: 1 })).toBe("Run ended: unverified 2");
  });

  it("the receipt's verdict is one line of the final answer, not all of it", () => {
    expect(verdictLine("\n## Done\n\n- **Bug fix:** sums every element")).toBe("Done");
    expect(verdictLine("`average()` now sums every element.\n\n- more")).toBe("`average()` now sums every element.");
    expect(verdictLine("")).toBe("");
    const receipt = { k: "receipt" as const, subtype: "success", verified: false, unverified: 1, verdict: "First line.\n\nThe rest of a long answer.", turns: 6, seconds: 34, costUsd: 0.01, checks: [] };
    const drawn = renderItems(document, [receipt as never]);
    expect(drawn.querySelector(".verdict")?.textContent).toBe("First line.");
  });

  it("a run that changed nothing says so, not unverified, and its receipt does not repeat the answer above it", () => {
    const said = "Hi. I'm cedia, the coding agent for this repo.\n\nWhat would you like to work on?";
    const drawn = items([
      { kind: "user", text: "say hi", images: [] },
      { kind: "text", text: said, streaming: false },
      { kind: "result", subtype: "success", text: said, cost_usd: 0, turns: 1, wall_ms: 1000, evidence: null },
    ] as never);
    const receipt = drawn.find((i) => i.k === "receipt")!;
    expect(receipt).toMatchObject({ verified: false, verdict: "" });
    expect(itemLabel(receipt)).toBe("Run ended: no changes");
    const root = renderItems(document, drawn);
    const summary = root.querySelector<HTMLDetailsElement>("details.receipt");
    expect(summary?.querySelector("summary")?.textContent).toBe("No changes");
    expect(summary?.open).toBe(false);
    expect(root.querySelector(".receipt .verdict")).toBeNull();
    expect(root.querySelector(".receipt .stats")?.textContent).toBe("1 turn · 1s · $0.00");
  });

  it("a run that failed says why in a sentence, offers one thing to do, and keeps the provider's words short", () => {
    const raw = '{"type":"error","error":{"type":"permission_error","message":"Your subscription has ended. Renew at https://example.invalid/wrk_1."}}';
    const drawn = items([
      { kind: "user", text: "fix it", images: [] },
      { kind: "result", subtype: "error_during_execution", text: raw, cost_usd: 0, turns: 1, wall_ms: 900, evidence: null, failure: { cause: "api_error", code: "quota", status: 403 } },
    ] as never);
    const receipt = drawn.find((i) => i.k === "receipt")!;
    expect(itemLabel(receipt)).toBe("Run failed: Out of quota");
    const root = renderItems(document, drawn);
    expect(root.querySelector(".receipt.failed .ubadge")?.textContent).toBe("Out of quota");
    expect(root.querySelector<HTMLElement>("[data-fail-act]")?.dataset.failAct).toBe("pick-model");
    expect(root.querySelector(".fail-detail .m")?.textContent).toBe("Your subscription has ended.");
    expect(root.textContent).not.toContain("wrk_1");
  });

  it("explains an unverified badge on hover", () => {
    const receipt = { k: "receipt" as const, subtype: "success", verified: false, unverified: 2, verdict: "Fixed it.", turns: 3, seconds: 4, costUsd: 0.01, checks: [], changed: 2 };
    const badge = renderItems(document, [receipt as never]).querySelector<HTMLElement>(".ubadge")!;
    expect(badge.textContent).toBe("unverified 2");
    expect(badge.title).toContain("no check");
  });

  it("puts text in as text", () => {
    const root = renderItems(document, [{ k: "answer", text: "<img src=x onerror=alert(1)>", streaming: false }]);
    expect(root.querySelector("img")).toBeNull();
  });
});
