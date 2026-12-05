// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { CURTAIN, curtainDown, finishLift, LIFTING, PRIMARY_REVEALED, lift, lower, revealPrimary } from "./curtain.js";
import { moving } from "./motion.js";

describe("curtain", () => {
  it("stops the blocks moving while it is down", () => {
    const wb = document.createElement("div");
    wb.classList.add("monaco-enable-motion");
    expect(moving(wb)).toBe(true);
    lower(wb);
    expect(curtainDown(wb)).toBe(true);
    expect(moving(wb)).toBe(false);
    lift(wb, false);
    expect(moving(wb)).toBe(true);
  });

  it("reveals the primary area once and covers it again on shutdown", () => {
    const wb = document.createElement("div");
    const runs: (() => void)[] = [];
    expect(revealPrimary(wb)).toBe(false);
    lower(wb);
    expect(revealPrimary(wb)).toBe(true);
    expect(revealPrimary(wb)).toBe(false);
    expect(curtainDown(wb)).toBe(true);
    expect(lift(wb, true, (run) => runs.push(run))).toBe(true);
    expect(wb.classList.contains(PRIMARY_REVEALED)).toBe(true);
    lower(wb);
    expect(wb.classList.contains(PRIMARY_REVEALED)).toBe(false);
    runs.forEach((run) => run());
    expect(curtainDown(wb)).toBe(true);
  });

  it("lifts once, fading only when asked, and the fade clears itself", () => {
    const wb = document.createElement("div");
    const runs: (() => void)[] = [];
    lower(wb);
    expect(lift(wb, true, (run) => runs.push(run))).toBe(true);
    expect(wb.classList.contains(CURTAIN)).toBe(false);
    expect(wb.classList.contains(LIFTING)).toBe(true);
    runs.forEach((r) => r());
    expect(wb.classList.contains(LIFTING)).toBe(false);
    expect(lift(wb, true, (run) => runs.push(run))).toBe(false);
    lower(wb);
    expect(lift(wb, false)).toBe(true);
    expect(wb.classList.contains(LIFTING)).toBe(false);
  });

  it("finishes a fade during a handoff without lifting a still-covered workbench", () => {
    const wb = document.createElement("div");
    const timers: (() => void)[] = [];
    lower(wb);
    revealPrimary(wb);
    finishLift(wb);
    expect(curtainDown(wb)).toBe(true);
    expect(wb.classList.contains(PRIMARY_REVEALED)).toBe(true);
    lift(wb, true, run => timers.push(run));
    expect(wb.classList.contains(LIFTING)).toBe(true);
    finishLift(wb);
    expect(wb.classList.contains(LIFTING)).toBe(false);
    expect(wb.classList.contains(PRIMARY_REVEALED)).toBe(false);
    lower(wb);
    revealPrimary(wb);
    timers.forEach(run => run());
    expect(wb.classList.contains(PRIMARY_REVEALED)).toBe(true);
  });
});
