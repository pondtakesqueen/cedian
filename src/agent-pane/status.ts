// How a thread stands, in the words every list and pill uses, and the orders lists keep.
import type { Status, ThreadInfo } from "../protocol/wire.js";

const LABEL: Record<Status, string> = {
  queued: "Queued",
  working: "Working",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
  asking: "Waiting for you",
};

/** A status in words; a status this window does not know yet shows as it is. */
export const statusLabel = (status: Status): string => LABEL[status] ?? status;

/**
 * The status the open thread's header shows: Working while its last block is still streaming in,
 * even when the run already ended. A fast model can end its run before the window has drawn its
 * answer (the daemon paces text to what the window draws, spec §3.9, while the status goes at
 * once), and "Done" over an answer still being written reads as a stall (audit 2026-12-03).
 * Synara's turns do the same: live beats completed. A status that needs the person, or one a
 * person chose (stopped), shows as it is.
 */
export function shownStatus(status: Status | undefined, blocks: readonly { kind: string; streaming?: boolean }[]): Status | undefined {
  // Only after a run that ended well: a failed or interrupted one may never close its last block.
  if (status !== "done") return status;
  const last = blocks.at(-1);
  return (last?.kind === "text" || last?.kind === "thinking") && last.streaming ? "working" : status;
}

/** True while a thread has a run going or waiting to start. */
export const isBusy = (status: Status | undefined): boolean => status === "working" || status === "queued";

/** Sorts threads newest first, by when each last changed. */
export const newestFirst = (a: ThreadInfo, b: ThreadInfo): number => b.updated_at.localeCompare(a.updated_at);
