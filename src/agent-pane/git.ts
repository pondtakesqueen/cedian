// The git pane in the thread (spec §11 Phase D, as the prototype draws it): a branch chip in the
// composer and, from it, the Git card: the branch against its base and upstream, and Pull and
// Push. The daemon reads and runs git (`Request::Git`, `Request::GitAction`); VS Code's Source
// Control, which follows the open thread, stays for everything else.
import type { GitAction, GitState } from "../protocol/wire.js";

/** `fix-login → origin/main · ahead 2 · behind 1`, or just the branch when there is no base. */
export function branchLine(s: GitState): string {
  const branch = s.branch ?? "detached HEAD";
  if (!s.base) return branch;
  const apart = [s.ahead ? `ahead ${s.ahead}` : "", s.behind ? `behind ${s.behind}` : ""].filter(Boolean);
  return `${branch} → ${s.base}${apart.length ? ` · ${apart.join(" · ")}` : " · up to date"}`;
}

/** What is not committed or not pushed yet, if anything. */
export function pendingLine(s: GitState): string {
  const parts = [
    s.changed ? `${s.changed} uncommitted ${s.changed === 1 ? "file" : "files"}` : "",
    s.branch && s.unpushed ? `${s.unpushed} not pushed` : "",
    s.upstream && s.unpulled ? `${s.unpulled} to pull from ${s.upstream}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/** The menu's actions that would do something now. */
export function gitActions(s: GitState): GitAction[] {
  const out: GitAction[] = [];
  if (s.behind > 0 || (s.upstream && s.branch)) out.push("pull");
  if (s.branch && s.base && (s.unpushed > 0 || !s.upstream)) out.push("push");
  return out;
}

export const ACTION_LABEL: Record<GitAction, string> = { pull: "Pull", push: "Push" };
export const ACTION_BUSY: Record<GitAction, string> = { pull: "Pulling…", push: "Pushing…" };

/**
 * The Git card's one button, as Synara's git control has it (github.com/Emanuele-web04/synara,
 * MIT; the idea, not its code): the next step the branch needs, so the card leads with one thing
 * to do and keeps the rest in its menu. A step that cannot run now says why instead.
 */
export type QuickAction =
  | { kind: "pull" | "push" | "commit" | "pr" | "view_pr"; label: string }
  | { kind: "hint"; label: string; hint: string };

export interface QuickContext {
  /** A Pull or Push already under way. */
  busy?: GitAction;
  /** Commit is offered here: cedia can commit, the thread is at rest, and no other Commit shows. */
  canCommit: boolean;
  /** cedia can push and open a PR. */
  canPr: boolean;
  /** The thread's PR is open. */
  hasPr: boolean;
}

export function quickAction(s: GitState, c: QuickContext): QuickAction {
  if (c.busy) return { kind: "hint", label: ACTION_BUSY[c.busy], hint: "A git action is under way." };
  if (s.rebasing) return { kind: "hint", label: "Finish rebase", hint: "A rebase stopped part way. Finish or abort it in Source Control." };
  if (!s.branch) return { kind: "hint", label: "No branch", hint: "Check out a branch before committing or pushing." };
  const unpulled = s.upstream ? (s.unpulled ?? 0) : 0;
  if (unpulled > 0 && s.unpushed > 0)
    return { kind: "hint", label: "Sync branch", hint: `The branch and ${s.upstream} have both moved. Rebase or merge in Source Control first.` };
  if (unpulled > 0) return { kind: "pull", label: ACTION_LABEL.pull };
  if (s.changed > 0 && c.canCommit) return { kind: "commit", label: "Commit" };
  const toPush = s.unpushed > 0 || (!s.upstream && s.ahead > 0);
  if (toPush && s.base) {
    if (!c.hasPr && c.canPr) return { kind: "pr", label: "Push & open PR" };
    return { kind: "push", label: ACTION_LABEL.push };
  }
  if (c.hasPr) return { kind: "view_pr", label: "View PR" };
  if (s.behind > 0) return { kind: "pull", label: ACTION_LABEL.pull };
  return { kind: "hint", label: "Up to date", hint: "Nothing to commit, push or pull." };
}

/** The menu under the button: every other step that would do something now. */
export function moreActions(s: GitState, c: QuickContext, primary: QuickAction): Exclude<QuickAction["kind"], "hint">[] {
  if (c.busy || s.rebasing) return [];
  const out: Exclude<QuickAction["kind"], "hint">[] = [];
  if (s.changed > 0 && c.canCommit) out.push("commit");
  out.push(...gitActions(s));
  if (c.canPr && !c.hasPr && s.branch && s.base && (s.ahead > 0 || s.unpushed > 0)) out.push("pr");
  if (c.hasPr) out.push("view_pr");
  return out.filter((kind) => kind !== primary.kind);
}

export const MORE_LABEL: Record<Exclude<QuickAction["kind"], "hint">, string> = {
  pull: "Pull",
  push: "Push",
  commit: "Commit",
  pr: "Push & open PR",
  view_pr: "View PR",
};
