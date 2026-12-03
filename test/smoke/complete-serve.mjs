// Tab completion through the daemon on cedia's faux model, no window and no network:
//
//   node test/smoke/complete-serve.mjs <cedian-daemon> <cedia>
//
// Asks the daemon's `complete` five times in a row as a window does after each pause, then twice
// at once (the first gone stale), and checks that every answer arrives, that the stale one gets
// none, and that one `cedia complete --serve` answered them all when cedia has `complete.serve`.
// Prints the time from each ask to its answer: with no model time, what is left is cedia's start
// (a process per ask) or nothing (one process for all).
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { offline, repo } from "./gate-c-faux.mjs";

const [daemonBin, cediaBin] = process.argv.slice(2);
if (!daemonBin || !cediaBin) {
  console.error("usage: node test/smoke/complete-serve.mjs <cedian-daemon> <cedia>");
  process.exit(2);
}
// Under /tmp: the daemon's socket path must stay under 104 bytes, and macOS's tmpdir() is long.
const base = realpathSync(mkdtempSync(join("/tmp", "cedian-complete-serve-")));
const root = repo(base, "app");
writeFileSync(join(root, "math.js"), "function add(a, b) {\n  return \n}\n");
const env = { ...process.env, ...offline(base, { app: root }), CEDIAN_CEDIA_BIN: cediaBin };
// Every ask answers the faux script's one step.
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify([{ blocks: [{ type: "text", text: "<completion>a + b;</completion>" }] }]));
mkdirSync(env.CEDIAN_STATE_DIR, { recursive: true });
const daemon = spawn(daemonBin, [], { env, stdio: ["ignore", "ignore", "inherit"] });
const socket = join(env.CEDIAN_STATE_DIR, "daemon.sock");
const problems = [];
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
  const waiting = new Map();
  let capabilities = [];
  let buffer = "";
  s.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const notice = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (notice.kind === "welcome" && notice.cedia.Ok) capabilities = notice.cedia.Ok.capabilities;
      if (notice.kind === "completion") waiting.get(notice.id)?.(notice.completion);
    }
  });
  await new Promise((r) => s.on("connect", r));
  const ask = (id, timeout = 10_000) => new Promise((resolve) => {
    const started = performance.now();
    const timer = setTimeout(() => (waiting.delete(id), resolve(undefined)), timeout);
    waiting.set(id, (completion) => (clearTimeout(timer), waiting.delete(id), resolve({ completion, ms: performance.now() - started })));
    s.write(JSON.stringify({ op: "complete", id, cwd: root, file: "math.js", at: { line: 2, column: 10 }, text: "function add(a, b) {\n  return \n}\n", model: "faux" }) + "\n");
  });
  await new Promise((r) => setTimeout(r, 300));
  const served = capabilities.includes("complete.serve");
  const times = [];
  for (let i = 0; i < 5; i++) {
    const r = await ask(`a${i}`);
    if (!r) problems.push(`ask a${i} got no answer`);
    else if ("error" in r.completion) problems.push(`ask a${i}: ${r.completion.error}`);
    else if (r.completion.text !== "a + b;") problems.push(`ask a${i} answered ${JSON.stringify(r.completion.text)}`);
    else times.push(Math.round(r.ms));
  }
  const [stale, fresh] = await Promise.all([ask("stale", 2_000), ask("fresh")]);
  if (stale) problems.push("the stale ask was answered");
  if (!fresh || "error" in fresh.completion) problems.push("the fresh ask got no completion");
  const procs = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n").filter((l) => l.includes("complete --serve") && l.includes(root));
  if (served && procs.length !== 1) problems.push(`${procs.length} cedia complete --serve processes, not one`);
  console.log(`complete: ${served ? "one cedia complete --serve" : "a cedia complete per ask"}; ask to answer ${times.join(", ")} ms`);
  s.destroy();
} finally {
  daemon.kill();
}
if (problems.length) {
  console.log(`complete failed: ${problems.join("; ")}`);
  process.exit(1);
}
console.log("complete ok");
