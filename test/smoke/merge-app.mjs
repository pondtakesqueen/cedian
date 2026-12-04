#!/usr/bin/env node
// Merge a PR from inside the built app, end to end against a real GitHub repository, with cedia's
// faux model playing the thread (no model spend): a worktree thread commits one line, the receipt's
// Open PR pushes and opens the PR through the person's `gh`, and the PR block's Merge merges it.
// Then it checks GitHub says MERGED and checks the requested archive outcome.
// It pushes a branch and opens and merges a PR in <owner/repo>: use a scratch repository.
// Usage: node test/smoke/merge-app.mjs <Cedian.app> <owner/repo> --shots <dir> [--archive on|off|dirty]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { offline, slug as projectSlug, FAUX_MODEL } from "./gate-c-faux.mjs";

const args = process.argv.slice(2);
const [app, slug] = args;
const opt = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const shots = opt("--shots");
const archiveMode = args.includes("--archive") ? opt("--archive") : "on";
if (!app || !slug || !shots || !["on", "off", "dirty"].includes(archiveMode)) {
  console.error("usage: node test/smoke/merge-app.mjs <Cedian.app> <owner/repo> --shots <dir> [--archive on|off|dirty]");
  process.exit(2);
}
mkdirSync(shots, { recursive: true });
const TAG = `merge-audit-${Date.now().toString(36)}`;
const ASK = `MERGE-${TAG}`;
const prompt = `${ASK}: add a line to AUDIT.md and commit it.`;

const base = realpathSync(mkdtempSync(join("/tmp", "cedian-merge-")));
const repoDir = join(base, "repo");
execFileSync("gh", ["repo", "clone", slug, repoDir, "--", "-q"], { stdio: "inherit" });
const env = offline(base, { app: repoDir });
writeFileSync(join(env.CEDIA_HOME, "settings.json"), JSON.stringify({ permissions: { allow: ["bash"] }, desktop: { theme: "dark", ...(archiveMode !== "off" ? { autoArchivePr: true } : {}) } }));
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify([
  { when: ASK, blocks: [{ type: "tool_use", id: "b1", name: "bash", input: { command: `printf '${TAG}\\n' >> AUDIT.md && git add AUDIT.md && git commit -qm 'Add ${TAG}'` } }] },
  { when: ASK, blocks: [{ type: "text", text: "Committed. MERGE-DONE" }] },
  // Anything else cedia asks (a title, a PR draft): one plain answer each.
  ...Array(8).fill({ blocks: [{ type: "text", text: `Add ${TAG}` }] }),
]));
Object.assign(process.env, env);
const { launch } = await import("./app.mjs");

const report = { app, slug, archiveMode, tag: TAG, at: new Date().toISOString(), checks: [], errors: [], timings: {} };
const check = (name, ok, detail) => report.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
const { electronApp, window } = await launch(app, {}, { folder: repoDir });
window.on("pageerror", (e) => report.errors.push(String(e).slice(0, 300)));
const shot = (name) => window.screenshot({ path: join(shots, `merge-${name}.png`), scale: "css" }).catch(() => {});
const logHas = (text, timeout = 60_000) => window.waitForFunction((t) => (document.querySelector(".cedian-agent-pane.live")?.textContent ?? "").includes(t), text, { timeout }).then(() => true, () => false);

const threadsDir = join(env.CEDIA_HOME, "projects", projectSlug(repoDir), "threads");
const threadEvents = (file) => {
  const lines = readFileSync(join(threadsDir, file), "utf8").split("\n");
  // The daemon may be reading while cedia appends the final line.
  lines.pop();
  return lines.filter(Boolean).map((line) => JSON.parse(line));
};

let prNumber;
try {
  const pane = window.locator(".cedian-agent-pane.live").first();
  await pane.waitFor({ state: "visible", timeout: 60_000 });
  await pane.locator(".conn").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => {});
  await pause(1500);
  await pane.locator('select[data-chip="model"]').selectOption(FAUX_MODEL, { timeout: 30_000 });
  // A worktree of its own, as a thread that will open a PR runs.
  const worktree = pane.locator(".chip.check input[type=checkbox]");
  if (!(await worktree.isChecked())) await pane.locator(".chip.check").click();
  if (!(await worktree.isChecked())) throw new Error("The smoke needs a new worktree");
  await pane.locator(".composer textarea").fill(prompt);
  await pane.locator(".composer textarea").press("Enter");
  if (!(await logHas("MERGE-DONE"))) throw new Error("The test thread did not finish");
  const matching = readdirSync(threadsDir).filter((file) =>
    file.endsWith(".jsonl") && threadEvents(file).some((event) => event.kind === "open" && event.task === prompt));
  if (matching.length !== 1) throw new Error(`Expected one test thread, found ${matching.length}`);
  const [threadFile] = matching;
  report.threadId = threadFile.slice(0, -".jsonl".length);
  const archived = () => threadEvents(threadFile).findLast((event) => event.kind === "archived")?.archived === true;
  if (archived()) throw new Error("The test thread was archived before its PR merged");
  const cwd = threadEvents(threadFile).find((event) => event.kind === "run" && event.prompt === prompt)?.cwd;
  if (!cwd || cwd === repoDir || execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim() !== join(repoDir, ".git")) {
    throw new Error("The test thread did not run in its own worktree");
  }
  check("test thread ran in a worktree", true, report.threadId);
  await pause(2000);
  await shot("01-done");

  // The agent's own `git commit` in a worktree is refused by cedia's sandbox on macOS (the
  // worktree's git dir is in the main repository's .git): commit from the receipt, as a person does.
  report.agentCommitted = execFileSync("git", ["-C", repoDir, "log", "--all", "--oneline", "--grep", TAG], { encoding: "utf8" }).trim() !== "";
  if (!report.agentCommitted) {
    const commit = pane.locator(".card.ship").getByRole("button", { name: "Commit", exact: true });
    await commit.click({ timeout: 20_000 });
    const draft = pane.locator(".card.ship textarea.msg");
    const drafted = await draft.waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false);
    check("Commit drafts a message", drafted, await draft.inputValue().catch(() => ""));
    await shot("01b-commit-draft");
    await pane.locator(".card.ship").getByRole("button", { name: "Commit", exact: true }).click();
    const committed = await window.waitForFunction(() => /✓ [0-9a-f]{7}/.test(document.querySelector(".cedian-agent-pane.live .card.ship")?.textContent ?? ""), null, { timeout: 60_000 }).then(() => true, () => false);
    check("receipt commits", committed, await pane.locator(".card.ship").textContent().catch(() => ""));
  }
  const openPr = pane.getByRole("button", { name: "Open PR", exact: true });
  const hasOpen = await openPr.waitFor({ state: "visible", timeout: 20_000 }).then(() => true, () => false);
  check("receipt offers Open PR", hasOpen);
  if (hasOpen) {
    await openPr.click();
    const openIt = pane.getByRole("button", { name: "Open it", exact: true });
    const plan = await openIt.waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
    check("Open PR says where it goes", plan, await pane.locator(".card.ship").textContent().catch(() => ""));
    await shot("02-pr-plan");
    if (plan) {
      const t0 = Date.now();
      await openIt.click();
      const opened = await window.waitForFunction(() => /PR: https|Opened a PR/.test(document.querySelector(".cedian-agent-pane.live .card.ship")?.textContent ?? ""), null, { timeout: 90_000 }).then(() => true, () => false);
      report.timings.openPrMs = Date.now() - t0;
      const shipText = await pane.locator(".card.ship").textContent().catch(() => "");
      check("Open it pushes and opens the PR", opened, shipText);
      prNumber = shipText.match(/pull\/(\d+)/)?.[1];
      await shot("03-pr-opened");
    }
  }

  // Resolve the exact PR, even if cedia only reported the branch name in its receipt.
  if (!prNumber) {
    const branch = execFileSync("git", ["branch", "--show-current"], { cwd, encoding: "utf8" }).trim();
    if (!branch) throw new Error("The test worktree has no branch");
    prNumber = execFileSync("gh", ["pr", "view", branch, "-R", slug, "--json", "number", "-q", ".number"], { encoding: "utf8" }).trim();
  }
  const prBlock = pane.getByRole("group", { name: `Pull request #${prNumber}`, exact: true });
  const merge = prBlock.getByRole("button", { name: "Merge", exact: true });
  const t1 = Date.now();
  const hasMerge = await merge.waitFor({ state: "visible", timeout: 90_000 }).then(() => true, () => false);
  report.timings.prBlockMs = Date.now() - t1;
  check("PR block shows Merge", hasMerge);
  if (hasMerge) {
    // GitHub works out mergeability after the PR opens: give it a moment to clear.
    const enabled = await window.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "Merge" && !b.disabled), null, { timeout: 60_000 }).then(() => true, () => false);
    const title = await merge.getAttribute("title");
    check("Merge is enabled", enabled, title);
    await shot("04-pr-block");
    if (enabled) {
      const reviewActions = pane.locator(".card.review, .card.turn").getByRole("button", { name: /^(Undo|Redo|Accept all|Accept|Reject)$/ });
      const hadReviewActions = await reviewActions.count() > 0;
      const uncommitted = join(cwd, `keep-${TAG}.txt`);
      if (archiveMode === "dirty") writeFileSync(uncommitted, TAG);
      const t2 = Date.now();
      await merge.click();
      // A merge may ask to confirm first.
      await pause(800);
      const confirm = window.getByRole("button", { name: /^(Merge|Confirm|Yes)/ }).filter({ hasNotText: "when ready" });
      report.afterClick = await window.locator(".pr-merge").first().textContent().catch(() => "");
      await shot("05-after-merge-click");
      let state = "";
      for (let i = 0; i < 30 && state !== "MERGED"; i++) {
        await pause(2000);
        state = prNumber ? execFileSync("gh", ["pr", "view", prNumber, "-R", slug, "--json", "state", "-q", ".state"], { encoding: "utf8" }).trim() : "";
      }
      report.timings.mergeMs = Date.now() - t2;
      check("GitHub says MERGED", state === "MERGED", { prNumber, state, confirmButtons: await confirm.count() });
      const shown = await prBlock.getByText("Merged", { exact: true }).waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false);
      check("the app shows it merged", shown);
      await pause(5000);
      await shot("06-merged");
      if (archiveMode !== "dirty" && hadReviewActions) check("merged review has no mutation actions", await reviewActions.count() === 0);
      if (prNumber) {
        const branch = execFileSync("gh", ["pr", "view", prNumber, "-R", slug, "--json", "headRefName", "-q", ".headRefName"], { encoding: "utf8" }).trim();
        const left = execFileSync("git", ["ls-remote", "--heads", "origin", branch], { cwd: repoDir, encoding: "utf8" }).trim();
        check("merge deleted the branch", left === "", { branch, left });
      }
      if (archiveMode === "on") {
        for (let i = 0; i < 60 && !archived(); i++) await pause(1000);
        check("the test thread has a persisted archived event", archived(), report.threadId);
      } else {
        check("the test thread is still open after merge", !archived(), report.threadId);
        if (archiveMode === "dirty") check("uncommitted file still holds its original contents", readFileSync(uncommitted, "utf8") === TAG);
      }
      await shot("07-archived");
    }
  }
} catch (e) {
  report.errors.push(String(e?.stack ?? e).slice(0, 800));
  await shot("zz-failure");
} finally {
  report.prNumber = prNumber;
  report.failed = report.checks.filter((c) => !c.ok).map((c) => c.name);
  writeFileSync(join(shots, "merge-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await electronApp.close().catch(() => {});
  if (report.failed.length || report.errors.length) process.exitCode = 1;
}
