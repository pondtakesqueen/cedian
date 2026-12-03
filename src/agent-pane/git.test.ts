import { describe, expect, it } from "vitest";
import { branchLine, gitActions, moreActions, pendingLine, quickAction } from "./git";

const state = { branch: "fix-login", base: "origin/main", ahead: 2, behind: 1, upstream: null, unpushed: 2, changed: 1 };

describe("git pane", () => {
  it("says where the branch stands against its base and upstream", () => {
    expect(branchLine(state)).toBe("fix-login → origin/main · ahead 2 · behind 1");
    expect(branchLine({ ...state, ahead: 0, behind: 0 })).toBe("fix-login → origin/main · up to date");
    expect(branchLine({ ...state, base: null })).toBe("fix-login");
    expect(branchLine({ ...state, branch: null })).toBe("detached HEAD → origin/main · ahead 2 · behind 1");
    expect(pendingLine(state)).toBe("1 uncommitted file · 2 not pushed");
    expect(pendingLine({ ...state, changed: 0, unpushed: 0 })).toBe("");
    expect(pendingLine({ ...state, changed: 0, unpushed: 0, upstream: "origin/fix-login", unpulled: 1 })).toBe("1 to pull from origin/fix-login");
  });

  it("offers Pull when the base moved and Push when the branch has commits to send", () => {
    expect(gitActions(state)).toEqual(["pull", "push"]);
    expect(gitActions({ ...state, behind: 0 })).toEqual(["push"]);
    expect(gitActions({ ...state, behind: 0, upstream: "origin/fix-login", unpushed: 0 })).toEqual(["pull"]);
    // On the base itself there is nothing to push to a PR from.
    expect(gitActions({ ...state, branch: "main", base: null, behind: 0, ahead: 0, unpushed: 0 })).toEqual([]);
  });
});

describe("the Git card's one button (after Synara's)", () => {
  const ctx = { canCommit: true, canPr: true, hasPr: false };
  const clean = { branch: "fix", base: "origin/main", ahead: 0, behind: 0, upstream: "origin/fix", unpushed: 0, unpulled: 0, changed: 0 };

  it("leads with the next step the branch needs", () => {
    expect(quickAction({ ...clean, changed: 2 }, ctx)).toEqual({ kind: "commit", label: "Commit" });
    expect(quickAction({ ...clean, ahead: 1, unpushed: 1 }, ctx)).toEqual({ kind: "pr", label: "Push & open PR" });
    expect(quickAction({ ...clean, ahead: 1, unpushed: 1 }, { ...ctx, hasPr: true })).toEqual({ kind: "push", label: "Push" });
    expect(quickAction({ ...clean, ahead: 1, upstream: null, unpushed: 1 }, { ...ctx, canPr: false })).toEqual({ kind: "push", label: "Push" });
    expect(quickAction(clean, { ...ctx, hasPr: true })).toEqual({ kind: "view_pr", label: "View PR" });
    expect(quickAction({ ...clean, unpulled: 3, changed: 2 }, ctx)).toEqual({ kind: "pull", label: "Pull" });
    expect(quickAction({ ...clean, behind: 2 }, ctx)).toEqual({ kind: "pull", label: "Pull" });
    expect(quickAction(clean, ctx).kind).toBe("hint");
  });

  it("says why when the step cannot run now", () => {
    expect(quickAction({ ...clean, unpulled: 1, unpushed: 1, ahead: 1 }, ctx)).toMatchObject({ kind: "hint", label: "Sync branch" });
    expect(quickAction({ ...clean, rebasing: true, changed: 1 }, ctx)).toMatchObject({ kind: "hint", label: "Finish rebase" });
    expect(quickAction({ ...clean, branch: null, changed: 1 }, ctx)).toMatchObject({ kind: "hint", label: "No branch" });
    expect(quickAction({ ...clean, changed: 1 }, { ...ctx, busy: "push" })).toMatchObject({ kind: "hint", label: "Pushing…" });
    // Commit not offered here (the commit card shows it): the next step after it.
    expect(quickAction({ ...clean, changed: 1, ahead: 1, unpushed: 1 }, { ...ctx, canCommit: false })).toEqual({ kind: "pr", label: "Push & open PR" });
  });

  it("keeps every other step in the menu, never the button's own", () => {
    const s = { ...state, upstream: null };
    const primary = quickAction(s, ctx);
    expect(primary.kind).toBe("commit");
    expect(moreActions(s, ctx, primary)).toEqual(["pull", "push", "pr"]);
    expect(moreActions({ ...s, rebasing: true }, ctx, primary)).toEqual([]);
  });
});
