// Launches a built VS Code-based app (Cedian.app or stock VS Code) through Playwright's
// Electron driver, in a fresh user-data dir with a throwaway folder open, so every launch is
// a first launch.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { _electron as electron } from "playwright-core";

/** The executable inside a macOS .app bundle, or the path itself when it is one already. */
export function executable(app) {
  if (!app.endsWith(".app")) return app;
  // The bundle names its binary: stock VS Code's is "Code", Cedian's is "Cedian".
  const plist = readFileSync(`${app}/Contents/Info.plist`, "utf8");
  const name = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  if (!name) throw new Error(`${app}/Contents/Info.plist names no CFBundleExecutable`);
  return `${app}/Contents/MacOS/${name}`;
}

/**
 * A daemon state dir of this run's own, unless the script chose one: the app then starts its own
 * daemon there instead of finding the person's. A test build that found the person's daemon
 * stopped it and pointed their LaunchAgent at itself (daemonChannel.ts handOver), and the
 * person's daemon went on running from the test build's folder.
 */
process.env.CEDIAN_STATE_DIR ??= mkdtempSync(join(tmpdir(), "cedian-smoke-state-"));
const ownState = process.env.CEDIAN_STATE_DIR;
/** Stops the daemon serving `state` (the one an app of this run started), if one is. */
export function stopDaemon(state) {
  try {
    const pids = execFileSync("lsof", ["-t", join(state, "daemon.sock")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").filter(Boolean);
    for (const pid of pids) if (Number(pid) !== process.pid) process.kill(Number(pid), "SIGTERM");
  } catch {
    // No daemon was started, or it has gone.
  }
}
// The daemon this run's app started outlives the app: stopped with the run.
process.on("exit", () => process.env.CEDIAN_STATE_DIR === ownState && stopDaemon(ownState));

/** `opts.restore` reopens the windows recorded in `opts.user`, without an explicit folder. */
export async function launch(app, settings = {}, opts = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "cedian-smoke-"));
  const user = opts.user ?? join(scratch, "user");
  const folder = opts.folder ?? join(scratch, "folder");
  mkdirSync(join(user, "User"), { recursive: true });
  if (!opts.folder) {
    mkdirSync(folder);
    writeFileSync(join(folder, "README.md"), "# smoke\n");
  }
  writeFileSync(
    join(user, "User", "settings.json"),
    JSON.stringify({
      "security.workspace.trust.enabled": false,
      "workbench.startupEditor": "none",
      "update.mode": "none",
      "extensions.autoCheckUpdates": false,
      "telemetry.telemetryLevel": "off",
      ...settings,
    }),
  );
  const startedAt = performance.now();
  // Chromium can report a hosted workbench WebContentsView as an `other` CDP target.
  process.env.PW_CHROMIUM_ATTACH_TO_OTHER ??= "1";
  const electronApp = await electron.launch({
    executablePath: executable(app),
    args: [
      `--user-data-dir=${user}`,
      `--extensions-dir=${join(scratch, "extensions")}`,
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      "--disable-updates",
      // Each ad hoc build signs differently, so the real keychain would ask for "Cedian Safe
      // Storage" on every launch and block the main thread behind the prompt. Kept before the
      // folder: VS Code's argument parser would take a bare argument after it as its value.
      "--use-mock-keychain",
      ...(opts.restore ? [] : ["--new-window", folder]),
    ],
    timeout: 60_000,
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const window = electronApp.context().pages().find((page) => /\/workbench(?:-dev)?\.html(?:[?#]|$)/.test(page.url()));
    if (window) {
      // With a daemon of its own the app's close waited on it and never returned (2026-12-03, on
      // the Mac): after 5 s the daemon is stopped, after 15 s the app's process.
      const close = electronApp.close.bind(electronApp);
      const state = process.env.CEDIAN_STATE_DIR;
      electronApp.close = async () => {
        const closing = close();
        const settled = (ms) => Promise.race([closing.then(() => true, () => true), pause(ms).then(() => false)]);
        if (await settled(5_000)) return closing;
        stopDaemon(state);
        if (await settled(10_000)) return closing;
        electronApp.process().kill("SIGKILL");
        await settled(5_000);
      };
      return { electronApp, window, startedAt, folder, user };
    }
    await pause(25);
  }
  await electronApp.close();
  throw new Error("Timed out waiting for the workbench page");
}

/** RSS in MB of `pid` and every process under it. */
export function treeRssMb(pid) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [p, pp] of rows) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  const rss = new Map(rows.map(([p, , r]) => [p, r]));
  let total = 0;
  const stack = [pid];
  while (stack.length) {
    const p = stack.pop();
    total += rss.get(p) ?? 0;
    stack.push(...(kids.get(p) ?? []));
  }
  return Math.round(total / 1024);
}
