// When the compact workbench sizes its panes (vscode/contrib/cedian/common/compactLayout.ts).
import { describe, expect, it } from "vitest";
import {
  COMPACT_WINDOW_WIDTH, diffWidthBesideChat, explorerGivesDiff, INITIAL_COMPACT_STATE,
  MIN_CHAT_BESIDE_DIFF, nextCompactStep, PREFERRED_DIFF_WIDTH, type CompactSituation, type CompactState,
} from "../vscode/contrib/cedian/common/compactLayout";

/** The situations a run of layouts sized, in order. */
function run(layouts: [number, CompactSituation | undefined][]): (CompactSituation | undefined)[] {
  let state: CompactState = INITIAL_COMPACT_STATE;
  return layouts.map(([width, situation]) => {
    const step = nextCompactStep(state, width, situation);
    state = step.state;
    return step.adjust;
  });
}

describe("compact layout", () => {
  it("sizes the chat once when the window narrows into the compact range", () => {
    expect(run([[1440, "chat"], [1000, "chat"]])).toEqual([undefined, "chat"]);
  });
  it("keeps a dragged divider through later width changes inside the range (audit 2026-12-09)", () => {
    expect(run([[1000, "chat"], [1004, "chat"], [996, "chat"], [800, "chat"]])).toEqual(["chat", undefined, undefined, undefined]);
  });
  it("sizes afresh after the window was wide again", () => {
    expect(run([[1000, "chat"], [1440, "chat"], [980, "chat"]])).toEqual(["chat", undefined, "chat"]);
  });
  it("treats the compact boundary as compact", () => {
    expect(run([[COMPACT_WINDOW_WIDTH, "chat"], [COMPACT_WINDOW_WIDTH + 1, "chat"]])).toEqual(["chat", undefined]);
  });
  it("sizes a diff opened beside the chat, and the chat again when it closes", () => {
    expect(run([[1000, "chat"], [1000, "chat-diff"], [1004, "chat-diff"], [1000, "chat"]])).toEqual(["chat", "chat-diff", undefined, "chat"]);
  });
  it("does not resize when Explorer is hidden and shown again", () => {
    expect(run([[1000, "chat"], [1000, undefined], [1000, "chat"]])).toEqual(["chat", undefined, undefined]);
  });
  it("ignores a layout with no size yet", () => {
    expect(run([[0, "chat"], [1000, "chat"]])).toEqual([undefined, "chat"]);
  });
});

describe("a diff beside the chat", () => {
  it("takes from Explorer what the editor part needs for chat and diff, down to Explorer's minimum", () => {
    const both = MIN_CHAT_BESIDE_DIFF + PREFERRED_DIFF_WIDTH;
    // The runner's 980 px window: editor 500, Explorer 256 gives all it has above 170.
    expect(explorerGivesDiff(500, 256, 170)).toBe(86);
    expect(explorerGivesDiff(both - 40, 262, 170)).toBe(40);
    expect(explorerGivesDiff(both + 10, 262, 170)).toBe(0);
    expect(explorerGivesDiff(400, 160, 170)).toBe(0);
  });
  it("leaves the chat its minimum and never shrinks the diff", () => {
    expect(diffWidthBesideChat(900, 300)).toBe(PREFERRED_DIFF_WIDTH);
    expect(diffWidthBesideChat(520, 214)).toBe(520 - MIN_CHAT_BESIDE_DIFF);
    expect(diffWidthBesideChat(450, 214)).toBe(214);
  });
});
