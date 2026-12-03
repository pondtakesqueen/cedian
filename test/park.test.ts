// Parking a hidden project's workbench (vscode/contrib/cedian/common/park.ts).
import { describe, expect, it } from "vitest";
import { shouldPark } from "../vscode/contrib/cedian/common/park";

const idle = { dirty: false, terminals: 0, debugging: false };

describe("parking a hidden project", () => {
  it("may park one with nothing to lose", () => {
    expect(shouldPark(idle)).toBe(true);
  });
  it("keeps one with an unsaved file, a terminal or a debug session", () => {
    expect(shouldPark({ ...idle, dirty: true })).toBe(false);
    expect(shouldPark({ ...idle, terminals: 1 })).toBe(false);
    expect(shouldPark({ ...idle, debugging: true })).toBe(false);
  });
});
