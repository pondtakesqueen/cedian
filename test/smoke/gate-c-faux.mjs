#!/usr/bin/env node
// Phase C's three threads with no model and no network: cedia's faux model plays the coordinator
// and the three threads from a script, so the gate reruns for free after every change.
// - gate-c.mjs --faux imports `offline` and drives the built app on it.
// - Run alone, it drives the daemon on its own (no window), which works on Linux too:
//   node test/smoke/gate-c-faux.mjs <cedian-daemon> [cedia]
// Each step is kept for the run whose first message holds its `when` (cedia's faux.ts), so the
// coordinator and the three threads, each a cedia process of its own, take only their own steps.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What the person asks the coordinator; the coordinator's steps answer this text. */
export const ASK = "Open three threads now";

/** The three threads: title, which repo, the brief, and the command its run makes. */
export const TASKS = [
  { title: "App one", repo: "app", task: "append the line `one` to README.md and commit it", run: "printf 'one\\n' >> README.md && git commit -qam one" },
  { title: "Lib two", repo: "lib", task: "append the line `two` to README.md and commit it", run: "printf 'two\\n' >> README.md && git commit -qam two" },
  { title: "Lib three", repo: "lib", task: "create NOTES.md containing the line `three` and commit it", run: "printf 'three\\n' > NOTES.md && git add NOTES.md && git commit -qm three" },
];

/** The faux script: the coordinator opens the three, each thread runs its command and says so. */
export function steps(roots, holdMs = 3000) {
  const brief = (i) => `GATE-${i}: ${TASKS[i].task}`;
  return [
    { when: ASK, blocks: TASKS.map((t, i) => ({ type: "tool_use", id: `open${i}`, name: "open_thread", input: { title: t.title, root: roots[t.repo], task: brief(i) } })) },
    { when: ASK, blocks: [{ type: "text", text: `Opened ${TASKS.map((t) => t.title).join(", ")}.` }] },
    // Each command waits a moment first, so the three are seen working at the same time.
    ...TASKS.flatMap((t, i) => [
      { when: `GATE-${i}:`, blocks: [{ type: "tool_use", id: `bash${i}`, name: "bash", input: { command: `sleep ${holdMs / 1000}; ${t.run}` } }] },
      { when: `GATE-${i}:`, blocks: [{ type: "text", text: "Done." }] },
    ]),
  ];
}

/**
 * A cedia home of its own with the script, and the environment that points cedia and the daemon
 * at it: the person's settings, threads and keys are not touched, and nothing reaches a model.
 */
export function offline(base, roots) {
  const home = join(base, "cedia");
  const state = join(base, "daemon");
  mkdirSync(home, { recursive: true });
  mkdirSync(state, { recursive: true });
  // The threads run in cedia's default mode, which asks before a command: the script's are allowed.
  writeFileSync(join(home, "settings.json"), JSON.stringify({ permissions: { allow: ["bash"] } }));
  const script = join(base, "faux.json");
  writeFileSync(script, JSON.stringify(steps(roots)));
  return { CEDIA_HOME: home, CEDIAN_STATE_DIR: state, CEDIA_FAUX_SCRIPT: script };
}

/** The faux model's ref, as the model chip lists it once CEDIA_FAUX_SCRIPT is set. */
export const FAUX_MODEL = "faux/scripted";

export function repo(base, name) {
  const dir = join(base, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=gate", "-c", "user.email=gate@cedian.invalid", "commit", "-q", "-m", "init");
  return dir;
}

/** cedia's project key for a root (`project_slug`). */
export const slug = (root) => root.replace(/^\//, "").replace(/[^A-Za-z0-9._-]+/g, "-") || "root";

/** Where a thread's worktree came from, and what its branch committed past main. */
export function inspect(cwd, roots) {
  const common = execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const repoOf = Object.entries(roots).find(([, root]) => common.startsWith(root))?.[0] ?? "?";
  const committed = execFileSync("git", ["-C", cwd, "log", "--name-only", "--format=", "main..HEAD"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  return { repo: repoOf, committed };
}

async function daemonOnly(daemonBin, cediaBin) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "cedian-gate-c-faux-")));
  const roots = { app: repo(base, "app"), lib: repo(base, "lib") };
  const env = { ...process.env, ...offline(base, roots), ...(cediaBin ? { CEDIAN_CEDIA_BIN: cediaBin } : {}) };
  const daemon = spawn(daemonBin, [], { env, stdio: ["ignore", "ignore", "inherit"] });
  const socket = join(env.CEDIAN_STATE_DIR, "daemon.sock");
  const problems = [];
  let threads = [];
  let together = 0;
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
    const started = Date.now();
    await new Promise((resolve, reject) => {
      const s = connect(socket);
      const timer = setTimeout(() => (s.destroy(), reject(new Error("the three threads did not finish in 60 s"))), 60_000);
      let buffer = "";
      s.on("error", reject);
      s.on("data", (chunk) => {
        buffer += chunk;
        let at;
        while ((at = buffer.indexOf("\n")) >= 0) {
          const notice = JSON.parse(buffer.slice(0, at));
          buffer = buffer.slice(at + 1);
          if (notice.kind === "error") return clearTimeout(timer), s.destroy(), reject(new Error(notice.message));
          if (notice.kind !== "threads") continue;
          const opened = notice.threads.filter((t) => TASKS.some((x) => x.title === t.title));
          together = Math.max(together, opened.filter((t) => t.status === "working").length);
          if (opened.length === 3 && opened.every((t) => !["queued", "working"].includes(t.status))) {
            threads = opened;
            clearTimeout(timer);
            s.destroy();
            resolve();
          }
        }
      });
      const send = (request) => s.write(JSON.stringify(request) + "\n");
      s.on("connect", () => {
        send({ op: "threads", cwd: roots.app });
        send({ op: "set_desktop", key: "roots", value: { [slug(roots.app)]: [roots.app, roots.lib] } });
        send({ op: "prompt", cwd: roots.app, text: `${ASK}, in ${roots.app} and ${roots.lib}.`, thread: null, profile: "coordinator", model: "faux" });
      });
    });
    const summary = threads.map((t) => ({ title: t.title, status: t.status, cwd: t.cwd, ...inspect(t.cwd, roots) }));
    for (const t of summary) console.log(`gate: ${t.title}: ${t.status} in ${t.repo}; committed ${t.committed.join(" ") || "nothing"}`);
    if (summary.some((t) => t.status !== "done")) problems.push("not every thread finished");
    for (const [i, t] of TASKS.entries()) if (summary.find((s) => s.title === t.title)?.repo !== t.repo) problems.push(`thread ${i + 1} did not run in ${t.repo}`);
    if (summary.some((t) => t.committed.length === 0)) problems.push("a thread committed nothing");
    if (together < 3) problems.push(`at most ${together} threads worked at once`);
    console.log(`gate: ${together} at once, ${Date.now() - started} ms`);
  } finally {
    daemon.kill();
  }
  if (problems.length) {
    console.log(`gate failed: ${problems.join("; ")}`);
    process.exit(1);
  }
  console.log("gate ok");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [daemonBin, cediaBin] = process.argv.slice(2);
  if (!daemonBin) {
    console.error("usage: node test/smoke/gate-c-faux.mjs <cedian-daemon> [cedia]");
    process.exit(2);
  }
  await daemonOnly(daemonBin, cediaBin);
}
