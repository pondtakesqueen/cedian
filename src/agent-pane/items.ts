// Blocks grouped into what the agent pane draws (the prototype's conversation column): a run
// of tool calls is one line, a handoff is a divider, a receipt sums up its checks.
import type { ResultSubtype } from "../protocol/cedia.js";
import type { Block, ToolCall } from "./block.js";

export interface ToolRow {
  name: string;
  /** What the call acted on: its command, path or pattern. */
  detail: string;
  failed: boolean;
  /** Still running, or asked for and not started. */
  running: boolean;
  /** How long it ran, once done. */
  ms: number | null;
  /** A command's exit code, when it had one. */
  exitCode: number | null;
}

export interface Check {
  command: string;
  exitCode: number;
}

export type Item =
  | { k: "divider"; text: string }
  | { k: "user"; text: string; images: number; run?: RunMark }
  | { k: "think"; text: string; seconds: number | null; streaming: boolean }
  | { k: "answer"; text: string; streaming: boolean }
  | { k: "tools"; calls: ToolRow[]; running: boolean; failure: string | null; approve?: string }
  | {
      k: "receipt";
      subtype: ResultSubtype;
      verified: boolean;
      unverified: number;
      verdict: string;
      turns: number;
      seconds: number | null;
      costUsd: number;
      checks: Check[];
      /** Files the run changed; null when cedia sent no evidence, as a run that changed and checked nothing. */
      changed: number | null;
    };

/**
 * The run a message of the person's started: its id (what edit and resend forks from), its
 * number from 1 (what rewind goes back to, as `cedia threads show` counts them) and the prompt
 * the thread recorded for it.
 */
export interface RunMark {
  id: string;
  n: number;
  /** The message's words to edit: the recorded prompt, or the message's when the record was cut. */
  text: string;
}

/** cedia keeps a run's prompt to this many characters (`core/run/thread.ts`). */
const PROMPT_KEPT = 500;

/**
 * Marks each message of the person's that started one of the thread's `runs` with that run, so
 * it can be edited and resent, or rewound to. A run starts at the thread's start or after a
 * receipt, and its message holds the prompt the thread recorded (cut at 500 characters, and
 * maybe after a lead cedia put first). Messages sent into a working run, and a handoff's
 * carried task, start no run and stay unmarked. A message that matches nothing leaves the runs
 * where they were, so one odd message costs its own buttons only.
 */
export function withRuns(list: Item[], runs: readonly { id: string; prompt: string }[]): Item[] {
  if (runs.length === 0) return list;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  let next = 0;
  let open = true;
  return list.map((item) => {
    if (item.k === "receipt") {
      open = true;
      return item;
    }
    if (item.k !== "user" || !open || next >= runs.length) return item;
    const run = runs[next]!;
    const prompt = norm(run.prompt);
    if (!prompt || !norm(item.text).includes(prompt)) return item;
    open = false;
    next++;
    return { ...item, run: { id: run.id, n: next, text: run.prompt.length < PROMPT_KEPT ? run.prompt : item.text } };
  });
}

export function items(blocks: Block[]): Item[] {
  const out: Item[] = [];
  let sessions = 0;
  for (const block of blocks) {
    switch (block.kind) {
      case "session":
        // The first session is the thread itself; a later one is a handoff or another role.
        if (sessions++ > 0 || block.role !== "code") {
          out.push({ k: "divider", text: `${block.role} · ${block.model}` });
        }
        break;
      case "user":
        out.push({ k: "user", text: shownText(block.text), images: block.images.length });
        break;
      case "thinking":
        out.push({
          k: "think",
          text: block.text,
          seconds: block.ms === null ? null : Math.max(1, Math.round(block.ms / 1000)),
          streaming: block.streaming,
        });
        break;
      case "text":
        out.push({ k: "answer", text: block.text, streaming: block.streaming });
        break;
      case "tool": {
        const last = out[out.length - 1];
        const group =
          last?.k === "tools" ? last : { k: "tools" as const, calls: [], running: false, failure: null };
        if (group !== last) out.push(group);
        const failed = toolFailed(block);
        group.calls.push({ name: block.name, detail: detail(block), failed, running: block.state !== "done", ms: block.ms, exitCode: block.exit_code });
        group.running ||= block.state !== "done";
        if (failed && group.failure === null) group.failure = failure(block);
        const app = failed ? unapprovedApp(block) : undefined;
        if (app && group.approve === undefined) group.approve = app;
        break;
      }
      case "result": {
        const evidence = block.evidence;
        const unverified = (evidence?.unverified.length ?? 0) + (evidence?.flags?.length ?? 0);
        const before = out[out.length - 1];
        out.push({
          k: "receipt",
          subtype: block.subtype,
          // As `cedian_agent::Block::verified`: a success whose evidence leaves nothing open.
          verified: block.subtype === "success" && evidence !== null && unverified === 0,
          unverified,
          // The verdict is the answer's first line; with that answer just above, it is said already.
          verdict: before?.k === "answer" && firstLine(before.text) === firstLine(block.text) ? "" : block.text,
          turns: block.turns,
          seconds: block.wall_ms === null ? null : Math.round(block.wall_ms / 1000),
          costUsd: block.cost_usd,
          checks: (evidence?.checks ?? []).map((c) => ({ command: c.command, exitCode: c.exitCode })),
          changed: evidence ? evidence.changed.length : null,
        });
        break;
      }
    }
  }
  return out;
}

/** As `cedian_agent::ToolCall::failed`: it ran and failed, was refused, or never finished. */
export function toolFailed(call: ToolCall): boolean {
  return (
    call.is_error ||
    (call.state === "done" && call.status !== "completed") ||
    call.permission?.allowed === false
  );
}

function detail(call: ToolCall): string {
  for (const key of ["command", "path", "pattern", "url", "question", "task"]) {
    const value = call.input[key];
    if (typeof value === "string") return value.split("\n")[0];
  }
  return "";
}

/**
 * The app a computer call was refused for, when the owner can approve it: cedia's refusal names
 * the allow rule, `computer(<app>)` (core/tools/computer.ts in cedia). Apps it never drives say
 * "never driven" and name no rule.
 */
export function unapprovedApp(call: ToolCall): string | undefined {
  if (call.name !== "computer") return undefined;
  return /is not approved for computer use[\s\S]*allow computer\(([^()\n]+)\)/.exec(call.output ?? "")?.[1]?.trim() || undefined;
}

function failure(call: ToolCall): string {
  if (call.permission?.allowed === false) {
    return `denied by ${call.permission.rule}${call.permission.reason ? `: ${call.permission.reason}` : ""}`;
  }
  const output = call.output ?? (call.state === "done" ? call.status : "");
  return output.split("\n").slice(-6).join("\n");
}

/**
 * The person's message as they wrote it: cedia adds a `<plan-pending>` note for the model while a
 * plan is being written, which is not theirs to see or to have read out.
 */
export function shownText(text: string): string {
  return text.replace(/\s*<plan-pending\b[^>]*>[\s\S]*?<\/plan-pending>\s*/g, "\n").trim();
}

/** A text's first line that says something, as the receipt's verdict shows it. */
const firstLine = (text: string): string => text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
