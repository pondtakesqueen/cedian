// Parking a hidden project's workbench (vscode/contrib/cedian/common/park.ts).
import { describe, expect, it } from "vitest";
import { PARK_AFTER_MS, shouldPark } from "../vscode/contrib/cedian/common/park";

const idle = { hiddenSince: 0, now: PARK_AFTER_MS, dirty: false, terminals: 0, debugging: false };

describe("parking a hidden project", () => {
  it("parks one hidden for the whole wait with nothing to lose", () => {
    expect(shouldPark(idle)).toBe(true);
  });
  it("keeps a shown project, and one hidden for less than the wait", () => {
    expect(shouldPark({ ...idle, hiddenSince: undefined })).toBe(false);
    expect(shouldPark({ ...idle, now: PARK_AFTER_MS - 1 })).toBe(false);
  });
  it("keeps one with an unsaved file, a terminal or a debug session", () => {
    expect(shouldPark({ ...idle, dirty: true })).toBe(false);
    expect(shouldPark({ ...idle, terminals: 1 })).toBe(false);
    expect(shouldPark({ ...idle, debugging: true })).toBe(false);
  });
});
