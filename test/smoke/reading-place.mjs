#!/usr/bin/env node
// Measures opening and returning to an old paragraph in a long thread in real Chromium.
// Usage: CEDIAN_CHROMIUM=<chrome> node test/smoke/reading-place.mjs [source checkout]
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../..", import.meta.url)));
const script = await build({
  stdin: {
    resolveDir: root,
    contents: `
      import { AgentPane } from "./src/agent-pane/pane.ts";
      import { cssVars } from "./src/theme/theme.ts";
      window.measureReadingPlace = async () => {
        for (const [key, value] of Object.entries(cssVars("light"))) {
          document.documentElement.style.setProperty(key, value);
        }
        let emit;
        const wire = { request() {}, onAny(fn) { emit = fn; return () => {}; } };
        const pane = new AgentPane(document, wire, { cwd: "/r", files: async () => [], pickImages: async () => [], openReview() {}, openUrl() {} });
        document.body.append(pane.root);
        const prompt = (text) => ({ kind: "user", text, images: [] });
        const history = Array.from({ length: 230 }, (_, i) => prompt("Question " + i));
        const paragraphs = Array.from({ length: 40 }, (_, i) =>
          "Paragraph " + i + ": " + "ข้อความที่กำลังอ่านและอาจขึ้นบรรทัดใหม่เมื่อหน้าต่างแคบลง ".repeat(3));
        history.splice(16, 0, { kind: "text", text: paragraphs.join("\\n\\n"), streaming: false });
        const log = pane.root.querySelector(".log");
        const paragraph = () => [...log.querySelectorAll(".ans p")].find((node) => node.textContent.startsWith("Paragraph 22:"));
        const offset = () => paragraph()?.getBoundingClientRect().top - log.getBoundingClientRect().top;
        const paint = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const load = async (thread, blocks) => {
          const start = performance.now();
          pane.openThread(thread);
          emit({ kind: "blocks", thread, from: 0, blocks, run_cost: 0 });
          emit({ kind: "caught", thread });
          await paint();
          return performance.now() - start;
        };
        const openMs = await load("history", history);
        log.querySelector(".earlier").click();
        paragraph().scrollIntoView({ block: "start" });
        log.scrollTop += 8;
        await paint();
        const before = offset();
        await load("other", [prompt("Other thread")]);
        const returnMs = await load("history", [prompt("An older message arrived"), ...history]);
        const after = offset();
        pane.dispose();
        return { openMs, returnMs, before, after, displacement: Math.abs(after - before), restored: Number.isFinite(after) };
      };
    `,
  },
  bundle: true,
  write: false,
});

const css = readFileSync(resolve(root, "vscode/contrib/cedian/browser/media/agentPane.css"), "utf8");
const browser = await chromium.launch({ executablePath: process.env.CEDIAN_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 700 } });
  await page.setContent(`<style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column}${css}</style>`);
  await page.addScriptTag({ content: script.outputFiles[0].text });
  const result = await page.evaluate(() => window.measureReadingPlace());
  console.log(JSON.stringify(result, null, 2));
  if (!result.restored || result.displacement > 2) process.exitCode = 1;
} finally {
  await browser.close();
}
