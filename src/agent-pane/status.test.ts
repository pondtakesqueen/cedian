import { describe, expect, it } from "vitest";
import { shownStatus } from "./status.js";

const text = (streaming: boolean) => ({ kind: "text" as const, text: "partial", streaming });

describe("the status a thread's header shows", () => {
  it("stays Working while the answer is still coming in, even once the run has ended", () => {
    // The run ended at once on a fast model, but the window has drawn only part of its answer.
    expect(shownStatus("done", [text(true)])).toBe("working");
    const thinking = { kind: "thinking" as const, text: "…", streaming: true };
    expect(shownStatus("done", [thinking])).toBe("working");
  });

  it("shows the run's own status once the last block has all arrived", () => {
    expect(shownStatus("done", [text(false)])).toBe("done");
    expect(shownStatus("failed", [text(false)])).toBe("failed");
    expect(shownStatus("done", [])).toBe("done");
  });

  it("never covers a status that needs the person, or one a person chose", () => {
    expect(shownStatus("asking", [text(true)])).toBe("asking");
    expect(shownStatus("stopped", [text(true)])).toBe("stopped");
    expect(shownStatus("failed", [text(true)])).toBe("failed");
    expect(shownStatus(undefined, [text(true)])).toBeUndefined();
  });
});
