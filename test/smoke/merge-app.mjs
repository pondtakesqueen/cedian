#!/usr/bin/env node
// Merge a PR from inside the built app, end to end against a real GitHub repository, with cedia's
// faux model playing the thread (no model spend): a worktree thread commits one line, the receipt's
// Open PR pushes and opens the PR through the person's `gh`, and the PR block's Merge merges it.
// Then it checks GitHub says MERGED and the daemon archived the thread.
// It pushes a branch and opens and merges a PR in <owner/repo>: use a scratch repository.
// Usage: node test/smoke/merge-app.mjs <Cedian.app> <owner/repo> --shots <dir>
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { offline, FAUX_MODEL } from "./gate-c-faux.mjs";

const args = process.argv.slice(2);
const [app, slug] = args;
const shots = args[args.indexOf("--shots") + 1];
if (!app || !slug || !args.includes("--shots")) {
  console.error("usage: node test/smoke/merge-app.mjs <Cedian.app> <owner/repo> --shots <dir>");
  process.exit(2);
}
mkdirSync(shots, { recursive: true });
const TAG = `merge-audit-${Date.now().toString(36)}`;
const ASK = `MERGE-${TAG}`;

const base = realpathSync(mkdtempSync(join("/tmp", "cedian-merge-")));
const repoDir = join(base, "repo");
execFileSync("gh", ["repo", "clone", slug, repoDir, "--", "-q"], { stdio: "inherit" });
const env = offline(base, { app: repoDir });
writeFileSync(join(env.CEDIA_HOME, "settings.json"), JSON.stringify({ permissions: { allow: ["bash"] }, desktop: { theme: "dark" } }));
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify([
  { when: ASK, blocks: [{ type: "tool_use", id: "b1", name: "bash", input: { command: `printf '${TAG}\\n' >> AUDIT.md && git add AUDIT.md && git commit -qm 'Add ${TAG}'` } }] },
  { when: ASK, blocks: [{ type: "text", text: "Committed. MERGE-DONE" }] },
  // Anything else cedia asks (a title, a PR draft): one plain answer each.
  ...Array(8).fill({ blocks: [{ type: "text", text: `Add ${TAG}` }] }),
]));
Object.assign(process.env, env);
const { launch } = await import("./app.mjs");

const report = { app, slug, tag: TAG, at: new Date().toISOString(), checks: [], errors: [], timings: {} };
const check = (name, ok, detail) => report.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
const { electronApp, window } = await launch(app, {}, { folder: repoDir });
window.on("pageerror", (e) => report.errors.push(String(e).slice(0, 300)));
const shot = (name) => window.screenshot({ path: join(shots, `merge-${name}.png`), scale: "css" }).catch(() => {});
const logHas = (text, timeout = 60_000) => window.waitForFunction((t) => (document.querySelector(".cedian-agent-pane.live")?.textContent ?? "").includes(t), text, { timeout }).then(() => true, () => false);

let prNumber;
try {
  const pane = window.locator(".cedian-agent-pane.live").first();
  await pane.waitFor({ state: "visible", timeout: 60_000 });
  await pane.locator(".conn").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => {});
  await pause(1500);
  await pane.locator('select[data-chip="model"]').selectOption(FAUX_MODEL, { timeout: 30_000 });
  // A worktree of its own, as a thread that will open a PR runs.
  await pane.getByText("New worktree").click().catch((e) => report.errors.push(`worktree box: ${e}`));
  await pane.locator(".composer textarea").fill(`${ASK}: add a line to AUDIT.md and commit it.`);
  await pane.locator(".composer textarea").press("Enter");
  check("thread ran and committed", await logHas("MERGE-DONE"));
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

  // The PR block: wait for its Merge button (the daemon reads the PR through gh).
  const merge = window.getByRole("button", { name: "Merge", exact: true }).first();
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
      const shown = await window.waitForFunction(() => /Merged/.test(document.body.textContent ?? ""), null, { timeout: 60_000 }).then(() => true, () => false);
      check("the app shows it merged", shown);
      await pause(5000);
      await shot("06-merged");
      if (prNumber) {
        const branch = execFileSync("gh", ["pr", "view", prNumber, "-R", slug, "--json", "headRefName", "-q", ".headRefName"], { encoding: "utf8" }).trim();
        const left = execFileSync("git", ["ls-remote", "--heads", "origin", branch], { cwd: repoDir, encoding: "utf8" }).trim();
        check("merge deleted the branch", left === "", { branch, left });
      }
      // The daemon archives a thread whose PR merged.
      const archived = await window.waitForFunction((ask) => {
        const t = document.querySelector(".cedian-agent-pane.live")?.textContent ?? "";
        return /Archived|archived/.test(t) || ![...document.querySelectorAll(".cedian-threads, .threads-view, [class*=thread-list]")].some((n) => n.textContent.includes(ask));
      }, ASK, { timeout: 60_000 }).then(() => true, () => false);
      check("merged thread is archived", archived);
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
}
