#!/usr/bin/env node
// An answer's Markdown in the agent pane (src/agent-pane/markdown.ts with agentPane.css): headings,
// lists, code, a table, a quote and links, light and dark, at 360 and 440 px. It fails on anything
// wider than the pane outside a code block or a table (which scroll on their own); with --shots <dir>
// it writes the pictures.
// Usage: node test/smoke/answer-markdown.mjs [--shots <dir>]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const chromiumBin = process.env.CEDIAN_CHROMIUM ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const args = process.argv.slice(2);
const shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1] : undefined;

export const ANSWER = `## Fixed the Safari export

The download failed because **\`revokeObjectURL\`** ran before Safari started the download. I now revoke it *after* the click, on the next frame.

### What changed

1. \`src/export/download.ts\`: revoke on the next frame
2. \`src/export/download.test.ts\`: a test that fails on the old order
   - it stubs \`URL.revokeObjectURL\`
   - and checks the call order
3. Nothing else

\`\`\`ts
const url = URL.createObjectURL(blob);
link.click();
requestAnimationFrame(() => URL.revokeObjectURL(url));
\`\`\`

| Check | Result |
| --- | ---: |
| \`npm test\` | 41 passed |
| Safari 17 | works |

> Firefox still needs a look: the timing there differs.

See [PR #128](https://github.com/o/r/pull/128) or https://webkit.org/blog/.`;

function bundle() {
  const entry = `
    import { AgentPane } from "./src/agent-pane/pane";
    import { cssVars } from "./src/theme/theme";
    import { paneTypography } from "./src/settings/desktop";
    globalThis.cedianAnswer = (appearance, text) => {
      for (const [k, v] of Object.entries({ ...cssVars(appearance), ...paneTypography({}) })) document.documentElement.style.setProperty(k, v);
      document.body.style.background = getComputedStyle(document.documentElement).getPropertyValue("--cedian-app");
      let listener = () => {};
      const wire = { request: () => {}, onAny: (l) => ((listener = l), () => {}) };
      const host = { cwd: "/r", files: async () => [], pickImages: async () => [], openReview: () => {}, openUrl: () => {} };
      const pane = new AgentPane(document, wire, host);
      document.body.replaceChildren(pane.root);
      listener({ kind: "threads", cwd: "/r", threads: [{ id: "t-1", title: "Fix Safari export", task: "fix", archived: false, messages: [], pending: [], sessions: [], state: "done", status: "done", updated_at: "2026-12-02T10:00:00Z" }] });
      pane.openThread("t-1");
      listener({ kind: "blocks", thread: "t-1", from: 0, blocks: [{ kind: "user", text: "export does nothing on Safari", images: [] }, { kind: "text", text, streaming: false }], run_cost: 0.41 });
      listener({ kind: "caught", thread: "t-1" });
      const ans = pane.root.querySelector(".ans");
      const box = ans.getBoundingClientRect();
      const wide = [...ans.querySelectorAll("*")].filter((e) => !e.closest("pre, .md-table") && e.getBoundingClientRect().right > box.right + 1).map((e) => e.tagName + " " + e.textContent.slice(0, 30));
      return { wide, blocks: ans.children.length };
    };`;
  return execFileSync(join(root, "node_modules/.bin/esbuild"), ["--bundle", "--format=iife", "--loader=ts"], { cwd: root, input: entry, encoding: "utf8" });
}

const { chromium } = await import("playwright-core").catch(() => import("playwright"));
const browser = await chromium.launch(chromiumBin ? { executablePath: chromiumBin } : {});
const css = readFileSync(join(root, "vscode/contrib/cedian/browser/media/agentPane.css"), "utf8");
const script = bundle();
const failures = [];
try {
  if (shots) mkdirSync(shots, { recursive: true });
  for (const width of [360, 440]) {
    for (const appearance of ["light", "dark"]) {
      const page = await browser.newPage({ viewport: { width, height: 1100 }, deviceScaleFactor: 2 });
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>html,body{height:100%;margin:0}${css}</style>`);
      await page.evaluate(script);
      const r = await page.evaluate(([a, t]) => globalThis.cedianAnswer(a, t), [appearance, ANSWER]);
      if (r.wide.length) failures.push({ width, appearance, wide: r.wide });
      if (shots) await page.screenshot({ path: join(shots, `answer-${width}-${appearance}.png`) });
      await page.close();
    }
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify({ ok: failures.length === 0, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
