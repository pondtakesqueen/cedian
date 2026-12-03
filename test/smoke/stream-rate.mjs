// How fast a long streamed answer gets from cedia through the daemon, on cedia's faux model, with
// no window and no network:
//
//   node test/smoke/stream-rate.mjs <cedian-daemon> <cedia> [--no-ack]
//
// Sends one prompt whose faux answer is ~20k characters and acks each of the thread's notices at
// once, as a window that draws every frame would. Prints the time to the first text, the time to
// the answer's end and the characters per second between them. Fails when the end does not come
// within 30 s: faux streams with no model time, so all of that time is cedia, the daemon and the
// pacing between them (spec §3.9).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { offline, repo, FAUX_MODEL } from "./gate-c-faux.mjs";

const [daemonBin, cediaBin, flag] = process.argv.slice(2);
if (!daemonBin || !cediaBin) {
  console.error("usage: node test/smoke/stream-rate.mjs <cedian-daemon> <cedia> [--no-ack]");
  process.exit(2);
}
const ack = flag !== "--no-ack";
const END = "STREAM-END";
const parts = [];
for (let i = 1; i <= 24; i++) {
  parts.push(`## Section ${i}: what changed in module ${i}`);
  parts.push(`The change in module ${i} keeps the daemon as the source of truth and lets the window draw only what it is sent. `.repeat(4));
  parts.push("```ts\n" + `export function module${i}(input: string): string {\n  return input.trim();\n}\n` + "```");
}
parts.push(`Done. ${END}`);
const answer = parts.join("\n\n");

// Under /tmp: the daemon's socket path must stay under 104 bytes, and macOS's tmpdir() is long.
const base = realpathSync(mkdtempSync(join("/tmp", "cedian-stream-")));
const root = repo(base, "app");
const env = { ...process.env, ...offline(base, { app: root }), CEDIAN_CEDIA_BIN: cediaBin };
// Every request gets the answer: cedia's side calls (a title) take a step each too.
const step = { blocks: [{ type: "thinking", text: "Writing it section by section." }, { type: "text", text: answer }] };
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(Array.from({ length: 8 }, () => step)));
mkdirSync(env.CEDIAN_STATE_DIR, { recursive: true });
const daemon = spawn(daemonBin, [], { env, stdio: ["ignore", "ignore", "inherit"] });
const socket = join(env.CEDIAN_STATE_DIR, "daemon.sock");
let failed = false;
try {
  for (let tries = 0; ; tries++) {
    try {
      await new Promise((resolve, reject) => connect(socket).on("connect", function () { this.destroy(); resolve(); }).on("error", reject));
      break;
    } catch (error) {
      if (tries > 100) throw error;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  const s = connect(socket);
  await new Promise((r) => s.on("connect", r));
  const send = (request) => s.write(JSON.stringify(request) + "\n");
  let buffer = "";
  let thread;
  let text = "";
  let notices = 0;
  let first;
  const sentAt = performance.now();
  const done = new Promise((resolve) => {
    s.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const n = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        if (n.kind === "opened" || (n.kind === "blocks" && !thread)) thread ??= n.thread;
        if (n.thread !== thread || (n.kind !== "text" && n.kind !== "blocks")) continue;
        notices++;
        if (n.kind === "text") text += n.append;
        else for (const b of n.blocks) if (b.kind === "text" && typeof b.text === "string") text = b.text;
        if (text && first === undefined) first = performance.now() - sentAt;
        if (ack) { const delay = Number(process.env.ACK_DELAY ?? 0); if (delay) setTimeout(() => send({ op: "ack", thread }), delay); else send({ op: "ack", thread }); }
        if (text.includes(END)) resolve(true);
      }
    });
  });
  send({ op: "prompt", cwd: root, text: "Summarise the change module by module.", model: FAUX_MODEL });
  const ended = await Promise.race([done, new Promise((r) => setTimeout(() => r(false), 30_000))]);
  const total = performance.now() - sentAt;
  const rate = Math.round((text.length / Math.max(1, total - (first ?? 0))) * 1000);
  console.log(JSON.stringify({ ack, ended, firstTextMs: Math.round(first ?? -1), endMs: Math.round(total), chars: text.length, of: answer.length, charsPerSecond: rate, notices }));
  failed = !ended;
  s.destroy();
} finally {
  daemon.kill();
}
process.exit(failed ? 1 : 0);
