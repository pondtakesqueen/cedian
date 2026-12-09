// The editor features end to end in the built app, on cedia's faux model (no model, no network):
// tab completion, inline edit (Cmd+K: the diff opens, Accept edits the buffer and closes the
// tab), an agent's edit and its review, a line comment sent with Send all, and /code-review sent
// with one Enter. Prints each step with its time, writes <theme>-walk.json and screenshots to
// <out dir>, and exits 1 when a step fails.
// Usage: node test/smoke/editor-walk.mjs <Cedian.app> <out dir> [dark|light]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { offline, FAUX_MODEL } = await import("./gate-c-faux.mjs");
const [app, out, theme = "dark"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const base = realpathSync(mkdtempSync("/tmp/cedian-editor-walk-"));
const repo = join(base, "stats");
mkdirSync(repo);
writeFileSync(join(repo, "stats.js"), `// Small helpers over arrays of numbers.

/** The average of \`xs\`, 0 for an empty array. */
export function average(xs) {
  if (xs.length === 0) return 0;
  let sum = 0;
  for (let i = 1; i < xs.length; i++) sum += xs[i];
  return sum / xs.length;
}

/** The largest of \`xs\`. */
export function largest(xs) {
  return Math.max(...xs);
}
`);
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
git("init", "-q", "-b", "main");
git("add", ".");
git("-c", "user.name=walk", "-c", "user.email=walk@cedian.invalid", "commit", "-q", "-m", "init");

const env = offline(base, { stats: repo });
writeFileSync(join(env.CEDIA_HOME, "settings.json"), JSON.stringify({ permissions: { allow: ["bash"] }, desktop: { theme } }));
const fix = "perl -0pi -e 's/let i = 1;/let i = 0; \\/\\/ walk-fixed/' stats.js";
const steps = [
  // /code-review: its prompt carries the diff, which carries the marker.
  ...Array(3).fill({ when: "walk-fixed", blocks: [{ type: "text", text: "The loop now starts at 0.\n\nFINDING: stats.js:7 the loop index is fine now, but `average` still divides by length for a sparse array\nVERDICT: changes" }] }),
  ...Array(3).fill({ when: "WALK-EDIT", blocks: [{ type: "text", text: "<replacement>export function largest(xs) {\n  return xs.length ? Math.max(...xs) : undefined;\n}</replacement>" }] }),
  ...Array(30).fill({ when: "export function sum", blocks: [{ type: "text", text: "<completion>xs.reduce((a, b) => a + b, 0);</completion>" }] }),
  { when: "WALK-FIX", blocks: [{ type: "tool_use", id: "fix1", name: "bash", input: { command: fix } }] },
  ...Array(8).fill({ when: "WALK-FIX", blocks: [{ type: "text", text: "Fixed: the loop in average() now starts at 0. WALK-DONE" }] }),
];
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(steps));
Object.assign(process.env, env, { CEDIA_MODEL: FAUX_MODEL });
const { launch } = await import("./app.mjs");
const { electronApp, window } = await launch(app, {}, { folder: repo });
const report = { theme, steps: {}, notes: [] };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (name) => window.screenshot({ path: join(out, `${theme}-${name}.png`) }).catch(() => {});
const timed = async (name, fn) => {
  const t = Date.now();
  try {
    const detail = await fn();
    report.steps[name] = { ok: true, ms: Date.now() - t, ...(detail ?? {}) };
  } catch (e) {
    report.steps[name] = { ok: false, ms: Date.now() - t, error: String(e).slice(0, 300) };
    await shot(`${name}-fail`);
  }
  console.log(name, JSON.stringify(report.steps[name]));
};

try {
  const pane = window.locator(".cedian-agent-pane.live").first();
  await pane.waitFor({ state: "visible", timeout: 60_000 });
  await pane.locator(".conn").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => {});
  await pause(1500);
  await pane.locator('select[data-chip="model"]').selectOption(FAUX_MODEL, { timeout: 30_000 }).catch((e) => report.notes.push(`model chip: ${e}`));

  // 1. Tab completion.
  await timed("1-open-file", async () => {
    await window.keyboard.press("Meta+p");
    await window.keyboard.type("stats.js");
    await pause(400);
    await window.keyboard.press("Enter");
    await window.locator(".monaco-editor .view-lines").filter({ hasText: "largest" }).first().waitFor({ timeout: 10_000 });
  });
  await timed("2-completion", async () => {
    await window.keyboard.press("Meta+ArrowDown");
    await window.keyboard.type("\nexport function sum(xs) {\n  return ");
    const t = Date.now();
    await window.locator(".ghost-text-decoration, .ghost-text").first().waitFor({ timeout: 15_000 });
    const shownMs = Date.now() - t;
    await shot("2-ghost");
    await window.keyboard.press("Tab");
    await pause(300);
    const text = await window.locator(".monaco-editor .view-lines").first().innerText();
    if (!text.includes("xs.reduce")) throw new Error("Tab did not take the completion");
    return { shownMs };
  });

  // 2. Inline edit on largest().
  await timed("3-inline-edit", async () => {
    const editor = window.locator(".monaco-editor .view-lines").first();
    await editor.getByText("return Math.max(...xs);").click();
    await window.keyboard.press("ArrowUp");
    await window.keyboard.press("Meta+ArrowLeft");
    await window.keyboard.press("Meta+ArrowLeft");
    await window.keyboard.press("Shift+ArrowDown");
    await window.keyboard.press("Shift+ArrowDown");
    await window.keyboard.press("Shift+ArrowDown");
    await window.keyboard.press("Meta+k");
    const input = window.locator(".quick-input-widget input").first();
    await input.waitFor({ timeout: 5_000 });
    await shot("3a-ask");
    await input.fill("WALK-EDIT return undefined for an empty array");
    const t = Date.now();
    await window.keyboard.press("Enter");
    const accept = window.locator(".notifications-toasts").getByRole("button", { name: "Accept" });
    await accept.waitFor({ timeout: 30_000 });
    const answerMs = Date.now() - t;
    await shot("3b-diff");
    await accept.click();
    await pause(800);
    const tabs = await window.locator(".tab").allInnerTexts();
    if (tabs.some((t) => t.includes("inline edit"))) throw new Error("the (inline edit) tab stayed after Accept");
    const text = (await window.locator(".monaco-editor .view-lines").first().innerText()).replace(/\s+/g, " ");
    if (!text.includes("xs.length ? Math.max")) throw new Error("Accept did not edit the buffer");
    await window.keyboard.press("Meta+s");
    return { answerMs };
  });
  // Put the file back, so the agent's change is the only one in the review.
  git("checkout", "--", "stats.js");
  await pause(800);

  // 3. An agent edit, its review, and a line comment.
  await timed("4-agent-edit", async () => {
    await pane.locator(".composer textarea").fill("WALK-FIX: average() skips the first element; fix it.");
    await pane.locator(".composer textarea").press("Enter");
    await window.waitForFunction(() => (document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? "").includes("WALK-DONE"), null, { timeout: 60_000 });
    await pane.locator(".card.review").waitFor({ timeout: 20_000 });
    await shot("4-done");
  });
  await timed("5-open-review", async () => {
    await pane.locator(".card.review").getByRole("button", { name: "Review changes" }).click();
    await window.locator(".monaco-diff-editor").first().waitFor({ timeout: 10_000 });
    await pause(800);
    await shot("5-review");
  });
  await timed("6-line-comment", async () => {
    const diff = window.locator(".monaco-diff-editor .editor.modified").first();
    const line = diff.locator(".view-line").filter({ hasText: "walk-fixed" }).first();
    const box = await line.boundingBox();
    if (!box) throw new Error("no changed line in the diff");
    // The + shows beside a line on hover, in the glyph margin.
    await window.mouse.move(box.x + 40, box.y + box.height / 2);
    await pause(300);
    const plus = diff.locator(".cedian-comment-glyph, .codicon-add, [class*='comment']").first();
    const plusShown = await plus.isVisible().catch(() => false);
    if (plusShown) await plus.click();
    else await window.mouse.click(box.x - 30, box.y + box.height / 2);
    const input = window.locator(".cedian-comment-box textarea").first();
    await input.waitFor({ timeout: 5_000 });
    await input.fill("Add a test for an empty array too.");
    await input.press("Enter");
    await window.locator(".cedian-line-note").first().waitFor({ timeout: 5_000 });
    await shot("6-comment");
    return { plusShown };
  });
  await timed("7-send-comments", async () => {
    // Enter adds a comment and closes the box; the pane's card sends them.
    await pane.getByRole("button", { name: "Send all" }).click();
    await window.waitForFunction(() => ((document.querySelector(".cedian-agent-pane.live .log")?.textContent ?? "").match(/WALK-DONE/g) ?? []).length >= 2, null, { timeout: 60_000 });
    await shot("7-sent");
  });
  await timed("8-code-review", async () => {
    await pane.locator(".composer textarea").fill("/code-review");
    await pane.locator(".composer textarea").press("Enter");
    const card = pane.locator(".code-review");
    await card.waitFor({ timeout: 60_000 });
    await window.waitForFunction(() => /finding|no findings|approve|changes/i.test(document.querySelector(".cedian-agent-pane.live .code-review")?.textContent ?? ""), null, { timeout: 60_000 });
    await shot("8-code-review");
    return { card: (await card.innerText()).slice(0, 400) };
  });
} catch (e) {
  report.error = String(e).slice(0, 400);
  await shot("error");
}
writeFileSync(join(out, `${theme}-walk.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await electronApp.close().catch(() => {});
process.exit(report.error || Object.values(report.steps).some((s) => !s.ok) ? 1 : 0);
