// Parking a hidden project's workbench (vscode/contrib/cedian/common/park.ts). How long it has
// been hidden is the main process's check (patch 0033, parkProjectTab).
import { describe, expect, it } from "vitest";
import { canPark, PARK_AFTER_MS } from "../vscode/contrib/cedian/common/park";

const idle = { dirty: false, terminals: 0, debugging: false };

describe("parking a hidden project", () => {
  it("offers a workbench with nothing to lose", () => {
    expect(canPark(idle)).toBe(true);
  });
  it("keeps one with an unsaved file, a terminal or a debug session", () => {
    expect(canPark({ ...idle, dirty: true })).toBe(false);
    expect(canPark({ ...idle, terminals: 1 })).toBe(false);
    expect(canPark({ ...idle, debugging: true })).toBe(false);
  });
  it("waits ten minutes behind another tab", () => {
    expect(PARK_AFTER_MS).toBe(10 * 60_000);
  });
});
