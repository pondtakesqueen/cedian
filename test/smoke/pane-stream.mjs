// A long streamed answer through the real daemon into the real agent pane, on cedia's faux model,
// in Chromium with no app and no network:
//
//   node test/smoke/pane-stream.mjs <cedian-daemon> <cedia>
//
// The page's pane talks to the daemon through this script (a socket the page cannot open itself),
// sends one prompt as a person would, and waits for the ~14k-character answer to be drawn whole.
// Prints how long it took and how many characters a second were drawn. Fails when it is not drawn
// within 30 s: faux has no model time, so a slow or stalled stream is the daemon, its pacing
// (spec §3.9) or the pane. CEDIAN_CHROMIUM can point to an installed Chromium executable.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";
import { offline, repo, FAUX_MODEL } from "./gate-c-faux.mjs";

const [daemonBin, cediaBin] = process.argv.slice(2);
if (!daemonBin || !cediaBin) {
  console.error("usage: node test/smoke/pane-stream.mjs <cedian-daemon> <cedia>");
  process.exit(2);
}
const END = "STREAM-END";
const parts = [];
for (let i = 1; i <= 24; i++) {
  parts.push(`## Section ${i}: what changed in module ${i}`);
  parts.push(`The change in module ${i} keeps the daemon as the source of truth and lets the window draw only what it is sent. `.repeat(4));
  parts.push("```ts\n" + `export function module${i}(input: string): string {\n  return input.trim();\n}\n` + "```");
}
parts.push(`Done. ${END}`);
const step = { blocks: [{ type: "thinking", text: "Writing it section by section." }, { type: "text", text: parts.join("\n\n") }] };

// Under /tmp: the daemon's socket path must stay under 104 bytes, and macOS's tmpdir() is long.
const base = realpathSync(mkdtempSync(join("/tmp", "cedian-pstream-")));
const root = repo(base, "app");
const env = { ...process.env, ...offline(base, { app: root }), CEDIAN_CEDIA_BIN: cediaBin };
writeFileSync(env.CEDIA_FAUX_SCRIPT, JSON.stringify(Array.from({ length: 8 }, () => step)));
mkdirSync(env.CEDIAN_STATE_DIR, { recursive: true });

const bundle = buildSync({
  stdin: {
    resolveDir: fileURLToPath(new URL("../..", import.meta.url)),
    contents: `
      import { AgentPane } from "./src/agent-pane/pane";
      const listeners = new Set();
      const wire = {
        request(r) { globalThis.toDaemon(JSON.stringify(r)); },
        onAny(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      };
      globalThis.fromDaemon = (lines) => { for (const line of lines) { const n = JSON.parse(line); for (const l of listeners) l(n); } };
      globalThis.openPane = (cwd) => {
        const host = { cwd, files: async () => [], pickImages: async () => [], openReview() {}, openUrl() {} };
        const pane = new AgentPane(document, wire, host);
        document.querySelector("main").append(pane.root);
        globalThis.pane ??= pane;
      };
    `,
  },
  bundle: true,
  write: false,
}).outputFiles[0].text;
const css = readFileSync(new URL("../../vscode/contrib/cedian/browser/media/agentPane.css", import.meta.url), "utf8");

const daemon = spawn(daemonBin, [], { env, stdio: ["ignore", "ignore", "ignore"] });
const socket = join(env.CEDIAN_STATE_DIR, "daemon.sock");
const browser = await chromium.launch({ executablePath: process.env.CEDIAN_CHROMIUM });
let failed = true;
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
  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  await page.setContent(`<style>html,body,main{height:100%;margin:0}main{display:flex;flex-direction:column}${css}</style><main></main>`);
  const s = connect(socket);
  await new Promise((r) => s.on("connect", r));
  // What went each way, to tell a daemon that stopped sending from a pane that stopped drawing.
  const seen = { acks: 0, kinds: {}, appended: 0, blocksText: 0, last: [] };
  await page.exposeFunction("toDaemon", (line) => {
    if (line.includes('"op":"ack"')) seen.acks++;
    s.write(line + "\n");
  });
  await page.evaluate(bundle);
  // Notices go to the page in the order they came, a batch at a time.
  let buffer = "";
  let queue = [];
  let pumping = Promise.resolve();
  s.on("data", (chunk) => {
    buffer += chunk;
    const at = buffer.lastIndexOf("\n");
    if (at < 0) return;
    const lines = buffer.slice(0, at).split("\n").filter(Boolean);
    for (const line of lines) {
      const n = JSON.parse(line);
      if (n.kind !== "text" && n.kind !== "blocks" && n.kind !== "status" && n.kind !== "caught") continue;
      seen.kinds[n.kind] = (seen.kinds[n.kind] ?? 0) + 1;
      if (n.kind === "text") seen.appended += n.append.length;
      if (n.kind === "blocks") seen.blocksText = Math.max(seen.blocksText, ...n.blocks.filter((b) => b.kind === "text").map((b) => b.text.length), 0);
      seen.last.push(n.kind === "text" ? `text#${n.index}+${n.append.length}` : n.kind === "blocks" ? `blocks@${n.from}x${n.blocks.length}` : n.kind === "status" ? `status:${n.status}` : n.kind);
      if (seen.last.length > 12) seen.last.shift();
    }
    queue.push(...lines);
    buffer = buffer.slice(at + 1);
    pumping = pumping.then(async () => {
      const lines = queue;
      queue = [];
      if (lines.length) await page.evaluate((l) => globalThis.fromDaemon(l), lines).catch(() => {});
    });
  });
  await page.evaluate((cwd) => globalThis.openPane(cwd), root);
  for (let i = 1; i < Number(process.env.PANES ?? 1); i++) await page.evaluate((cwd) => globalThis.openPane(cwd), root);
  await page.locator('select[data-chip="model"]').first().selectOption(FAUX_MODEL, { timeout: 20_000 });
  const composer = page.locator(".composer textarea").first();
  await composer.fill("Summarise the change module by module.");
  const sentAt = Date.now();
  await composer.press("Enter");
  const firstText = await page.waitForFunction(() => /Section 1:/.test(document.querySelector(".log")?.textContent ?? ""), null, { timeout: 20_000 }).then(() => Date.now() - sentAt, () => -1);
  const ended = await page.waitForFunction((end) => (document.querySelector(".log")?.textContent ?? "").includes(end), END, { timeout: 30_000 }).then(() => true, () => false);
  const endMs = Date.now() - sentAt;
  const drawn = await page.evaluate(() => document.querySelector(".log .ans:last-of-type, .log")?.textContent.length ?? 0);
  const shown = await page.evaluate(() => globalThis.pane.state?.view?.blocks?.map((b) => `${b.kind}${b.streaming ? "*" : ""}:${b.text?.length ?? ""}`));
  if (!ended) console.log(JSON.stringify({ seen, shown }));
  console.log(JSON.stringify({ ended, firstTextMs: firstText, endMs, drawnChars: drawn, charsPerSecond: Math.round((drawn / Math.max(1, endMs - Math.max(0, firstText))) * 1000) }));
  failed = !ended;
  s.destroy();
} finally {
  await browser.close();
  daemon.kill();
}
process.exit(failed ? 1 : 0);
