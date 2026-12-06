// A finished run's work as one line, after Synara's "Worked for 1m 13s ›" (reimplemented, no code
// copied): the thinking, the tool calls and the in-between answers of a run that ended fold into
// a line above its final answer, and a click opens them. A run still going shows its work as the
// view mode has it, so what the agent does now stays in sight.
import type { Block } from "./block.js";
import { visibleBlocks, type ViewMode } from "./view-modes.js";

/** A finished run's work, folded: `blocks` are drawn inside the line when it opens. */
export interface WorkBlock {
  kind: "work";
  blocks: Block[];
  /** How long the run took, from its result; null when cedia did not say. */
  ms: number | null;
}

/**
 * The blocks the pane draws in `mode`: each finished run's work folded into a `WorkBlock`, the
 * run still going filtered as the mode has it. "All tools" folds nothing.
 */
export function foldWork(blocks: Block[], mode: ViewMode, reveal?: Block): (Block | WorkBlock)[] {
  if (mode === "all") return blocks;
  const out: (Block | WorkBlock)[] = [];
  let run: Block[] = [];
  for (const block of blocks) {
    run.push(block);
    if (block.kind === "result") {
      out.push(...(reveal && run.includes(reveal) ? visibleBlocks(run, mode) : foldRun(run, mode)));
      run = [];
    }
  }
  if (run.length) out.push(...visibleBlocks(run, mode));
  return out;
}

/** One finished run (it ends with its result): its work between the person's message and the final answer, folded. */
function foldRun(run: Block[], mode: ViewMode): (Block | WorkBlock)[] {
  const result = run[run.length - 1]!;
  const end = findLast(run, (b) => b.kind === "text");
  // No final answer (a failure, a stop): the work is what there is to read; leave it as the mode has it.
  if (end < 0) return visibleBlocks(run, mode);
  // The work starts after the last message of the person's (or a new session) before the answer.
  const start = findLast(run.slice(0, end), (b) => b.kind === "user" || b.kind === "session") + 1;
  const work = run.slice(start, end);
  if (!work.some((b) => b.kind === "tool" || b.kind === "thinking")) return visibleBlocks(run, mode);
  return [...run.slice(0, start), { kind: "work", blocks: work, ms: result.kind === "result" ? result.wall_ms : null }, ...run.slice(end)];
}

function findLast<T>(list: T[], test: (item: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i]!)) return i;
  return -1;
}

/** "Worked for 12s", "Worked for 1m 13s"; "Worked" when the run's time is not known. */
export function workedFor(ms: number | null): string {
  if (ms === null) return "Worked";
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `Worked for ${s}s` : `Worked for ${Math.floor(s / 60)}m ${s % 60}s`;
}
