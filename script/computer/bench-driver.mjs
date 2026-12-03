#!/usr/bin/env node
// Times the computer-use driver's own calls, with no model in the loop: the floor any agent built on
// it pays per step. Spawns `cua-driver serve --embedded --socket` the way Synara does (telemetry and
// update checks off), then runs read calls and a Calculator task (C, 1 2 3 × 4 5 =, read the display).
// macOS checks Accessibility and Screen Recording against the app responsible for the process
// tree, so start this through LaunchServices as Cedian itself (Electron in node mode) to measure
// with Cedian's grants; from a terminal it gets the terminal's:
//   open -W -n --env ELECTRON_RUN_AS_NODE=1 --stderr /dev/stderr -a /Applications/Cedian.app \
//     --args "$PWD/script/computer/bench-driver.mjs" <driver> --synara --json /tmp/bench.json
// Usage: script/computer/bench-driver.mjs <cua-driver binary> [--runs N] [--synara] [--json out.json]
//   --synara  passes Synara's flags and observation budgets (the patched driver only).
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const binary = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a) && !a.endsWith(".json"));
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
if (!binary) {
  console.error("usage: bench-driver.mjs <cua-driver> [--runs N] [--synara] [--json out.json]");
  process.exit(2);
}
const runs = Number(value("--runs", "5"));
const synara = flag("--synara");
const dir = mkdtempSync(join(tmpdir(), "cedian-cua-bench-"));
const socket = join(dir, "driver.sock");

const child = spawn(
  binary,
  ["serve", "--embedded", "--socket", socket, ...(synara ? ["--compact-cursor", "--idle-hide-ms", "1000"] : [])],
  {
    stdio: ["pipe", "ignore", "pipe"],
    env: {
      ...process.env,
      CUA_DRIVER_EMBEDDED: "1",
      CUA_DRIVER_PERMISSION_MODE: "standard",
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
      CUA_DRIVER_RS_UPDATE_CHECK: "0",
      CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
      CUA_DRIVER_EMBEDDED_HOST_PID: String(process.pid),
      CUA_DRIVER_RS_HOME: join(dir, "state"),
      ...(synara ? { SYNARA_CUA_FOREGROUND_OBSERVATION_MS: "100", SYNARA_CUA_BACKGROUND_OBSERVATION_MS: "350" } : {}),
    },
  },
);
const stderr = [];
child.stderr.on("data", (d) => stderr.push(String(d)));

function request(body, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const s = createConnection(socket);
    const chunks = [];
    const timer = setTimeout(() => { s.destroy(); reject(new Error(`timeout: ${body.name}`)); }, timeoutMs);
    s.once("connect", () => s.write(JSON.stringify(body) + "\n"));
    s.on("data", (c) => {
      const end = c.indexOf(10);
      chunks.push(end < 0 ? c : c.subarray(0, end));
      if (end >= 0) {
        clearTimeout(timer);
        s.destroy();
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (e) { reject(e); }
      }
    });
    s.once("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

const timings = {};
// The patched driver admits native input only for the host's current epoch (0 until an interrupt).
const MUTATIONS = new Set(["launch_app", "click", "press_key", "type_text", "hotkey"]);
async function call(name, callArgs = {}, label = name) {
  const t0 = performance.now();
  const epoch = synara && MUTATIONS.has(name) ? { expected_input_epoch: 0 } : {};
  const reply = await request({ method: "call", name, ...epoch, args: { session: "cedian-bench", ...callArgs } });
  const ms = performance.now() - t0;
  (timings[label] ??= []).push(ms);
  if (reply.ok === false || reply.error) throw new Error(`${name}: ${JSON.stringify(reply.error ?? reply).slice(0, 400)}`);
  return reply.result ?? reply;
}
const structured = (r) => r.structuredContent ?? r.structured_content ?? r;

async function waitForSocket() {
  for (let i = 0; i < 200; i++) {
    if (existsSync(socket)) return;
    if (child.exitCode !== null) throw new Error(`driver exited ${child.exitCode}: ${stderr.join("").slice(-800)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("driver socket never appeared");
}

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const median = s[Math.floor(s.length / 2)];
  return { n: s.length, median: +median.toFixed(1), min: +s[0].toFixed(1), max: +s.at(-1).toFixed(1) };
};

let exit = 0;
try {
  const spawnT0 = performance.now();
  await waitForSocket();
  timings.spawn_to_socket = [performance.now() - spawnT0];
  const perms = structured(await call("check_permissions", {}, "check_permissions(first)"));
  console.error("permissions:", JSON.stringify(perms).slice(0, 300));

  for (let run = 0; run < runs; run++) {
    await call("check_permissions");
    await call("list_apps");
    await call("list_windows", {}, "list_windows(all)");
    await call("get_screen_size");
  }
  const report = {
    binary,
    flavor: synara ? "synara" : "stock",
    runs,
    accessibility: perms.accessibility,
    screen_recording: perms.screen_recording,
    timings: {},
  };
  const finish = () => {
    report.timings = Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, stats(v)]));
    console.log(JSON.stringify(report, null, 2));
    const out = value("--json");
    if (out) writeFileSync(out, JSON.stringify(report, null, 2));
  };
  if (!perms.accessibility) {
    report.skipped = "Calculator task: the app that started this has no Accessibility grant";
    finish();
    throw null;
  }

  const launched = structured(await call("launch_app", { bundle_id: "com.apple.calculator" }));
  const pid = launched.pid ?? launched.process_identifier;
  if (!pid) throw new Error(`launch_app gave no pid: ${JSON.stringify(launched).slice(0, 300)}`);
  await new Promise((r) => setTimeout(r, 800));

  let windowId;
  let display;
  for (let run = 0; run < runs; run++) {
    const wins = structured(await call("list_windows", { pid }, "list_windows(pid)"));
    windowId = (wins.windows ?? wins).find((w) => w.pid === pid)?.window_id;
    if (!windowId) throw new Error(`no Calculator window: ${JSON.stringify(wins).slice(0, 300)}`);
    const state = structured(await call("get_window_state", { pid, window_id: windowId }));
    const elements = state.elements ?? [];
    const snapshot = state.snapshot_id;
    const byLabel = (label) => elements.find((e) => (e.label ?? "").toLowerCase() === label.toLowerCase() && /button/i.test(e.role ?? ""));
    const keys = ["All Clear", "1", "2", "3", "Multiply", "4", "5", "Equals"];
    const clickT0 = performance.now();
    for (const k of keys) {
      const el = byLabel(k) ?? (k === "All Clear" ? byLabel("Clear") : undefined);
      if (!el) throw new Error(`Calculator button "${k}" not found among ${elements.length} elements`);
      await call("click", { pid, window_id: windowId, element_index: el.element_index, ...(snapshot ? { snapshot_id: snapshot } : {}) });
    }
    (timings["8 clicks (total)"] ??= []).push(performance.now() - clickT0);
    const after = structured(await call("get_window_state", { pid, window_id: windowId }, "get_window_state(readback)"));
    display = (after.elements ?? []).filter((e) => /static ?text/i.test(e.role ?? "")).map((e) => e.value ?? e.label).filter(Boolean).join(" | ");
    await call("press_key", { pid, key: "escape" });
  }
  await call("get_window_state", { pid, window_id: windowId, capture_mode: "vision" }, "screenshot").catch((e) => console.error("screenshot:", e.message));

  report.calculator_display = display;
  report.calculator_ok = /5[,.]?535/.test(display ?? "");
  finish();
} catch (error) {
  // null: the Calculator task was skipped on purpose, after the read timings were reported.
  if (error !== null) {
    console.error(String(error?.stack ?? error));
    console.error("driver stderr tail:", stderr.join("").slice(-1500));
    exit = 1;
  }
} finally {
  child.stdin.end();
  child.kill();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(exit);
