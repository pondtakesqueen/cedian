// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { EditableSettings, Notice, Request } from "../protocol/wire";
import { mcpAddRequest, SettingsView, splitCommand } from "./settings-view";

function fake() {
  const sent: Request[] = [];
  let listener: (n: Notice) => void = () => {};
  return { sent, wire: { request: (r: Request) => sent.push(r), onAny: (l: (n: Notice) => void) => ((listener = l), () => {}) }, emit: (n: Notice) => listener(n) };
}

/** cedia's settings as `cedia settings get` prints them with nothing set, then `more`. */
function editable(more: Partial<EditableSettings> = {}): EditableSettings {
  return {
    roles: {},
    fallback: {},
    sandbox: { allowedDomains: [] },
    permissions: { allow: [], deny: [], unlock: [] },
    choices: { outputStyles: ["default", "terse"], guards: ["force-push", "deploy"] },
    defaults: { code: "opencode-go/claude-haiku-5-5", swarm: "opencode-go/beam", media: "anthropic/claude-haiku-5-5", fallback: { "opencode-go/claude-haiku-5-5": "anthropic/claude-haiku-5-5" }, planWhen: "auto", planOverlap: "on", onQuota: "fallback", privacy: "no-training", spawn: "on", handoff: "compact", lsp: "on", outputStyle: "default", sandboxMode: "auto", sandboxDomains: ["pypi.org"] },
    ...more,
  };
}

describe("settings window", () => {
  it("asks for settings and the MCP list, and writes one key per change", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    expect(f.sent).toEqual([{ op: "settings" }, { op: "mcp_list" }, { op: "cedia_settings" }]);
    f.emit({ kind: "settings", desktop: { theme: "light" }, path: "/h/.cedia/settings.json" });
    const theme = view.root.querySelector("select")!;
    expect(theme.value).toBe("light");
    theme.value = "dark";
    theme.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "theme", value: "dark" });
    expect(view.root.textContent).toContain("/h/.cedia/settings.json");
  });

  it("opts in to PR auto-archive through desktop settings", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("agent");
    const row = [...view.root.querySelectorAll("label")].find((label) => label.textContent?.includes("Auto-archive after PR merge or close"));
    const toggle = row?.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(toggle?.checked).toBe(false);
    toggle!.checked = true;
    toggle!.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "autoArchivePr", value: true });
  });

  it("shows System for a theme that is not set, as the window follows the Mac then", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    f.emit({ kind: "settings", desktop: {}, path: "/h/.cedia/settings.json" });
    expect(view.root.querySelector("select")!.value).toBe("system");
  });

  it("adds a root only when it is a git repository, and never removes the primary", async () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { primary: "/r/main", isGitRepo: async (p) => p === "/r/lib" });
    view.show("roots");
    const input = view.root.querySelector("input")!;
    input.value = "/r/notes";
    const add = [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Add root")!;
    add.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(view.root.textContent).toContain("is not a git repository");
    (view.root.querySelector("input") as HTMLInputElement).value = "/r/lib";
    [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Add root")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "roots", value: { "r-main": ["/r/main", "/r/lib"] } });
    f.emit({ kind: "settings", desktop: { roots: { "r-main": ["/r/main", "/r/lib"] } }, path: "" });
    const items = [...view.root.querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toContain("Primary");
    expect(items[0]).not.toContain("Remove");
    expect(items[1]).toContain("Remove");
    // A thread working in /r/lib keeps it listed, and says why.
    expect(f.sent).toContainEqual({ op: "threads", cwd: "/r/main" });
    f.emit({ kind: "threads", cwd: "/r/main", threads: [{ id: "t-1", title: "Tidy the lib", archived: false, root: "/r/lib" } as never] });
    const before = f.sent.length;
    [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Remove")!.click();
    expect(f.sent).toHaveLength(before);
    expect(view.root.textContent).toContain("A thread is using this root: Tidy the lib. Archive it first");
  });

  it("lists the project's browser sites, adds one by its host and removes one (spec §6.3)", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { primary: "/r/main", isGitRepo: async () => true });
    view.show("browser");
    f.emit({ kind: "settings", desktop: { browser_sites: { "r-main": ["github.com"], "r-else": ["x.com"] } }, path: "" });
    const items = [...view.root.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual(["localhostAlways", "github.comRemove"]);
    (view.root.querySelector("input") as HTMLInputElement).value = "https://Docs.Example.com/a";
    [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Add site")!.click();
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "browser_sites", value: { "r-main": ["github.com", "docs.example.com"], "r-else": ["x.com"] } });
    [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Remove")!.click();
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "browser_sites", value: { "r-main": [], "r-else": ["x.com"] } });
    (view.root.querySelector("input") as HTMLInputElement).value = "not a site";
    const before = f.sent.length;
    [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Add site")!.click();
    expect(f.sent).toHaveLength(before);
    expect(view.root.textContent).toContain("Not a web address: not a site");
  });

  it("lists MCP servers with checks", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("mcp");
    f.emit({ kind: "mcp", list: { servers: [{ name: "gh", command: "npx", args: ["gh-mcp"], env: ["GH_TOKEN"] }] } });
    [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Check")!.click();
    expect(f.sent.at(-1)).toEqual({ op: "mcp_check", name: "gh" });
    f.emit({ kind: "mcp_checked", check: { name: "gh", ok: true, tools: [{ name: "a" }, { name: "b" }] as never } });
    expect(view.root.textContent).toContain("Connected · 2 tools");
    expect(view.root.textContent).toContain("GH_TOKEN");
  });

  it("builds mcp_add from the form", () => {
    expect(splitCommand(`npx -y "my server" a\\ b ''`)).toEqual(["npx", "-y", "my server", "a b", ""]);
    expect(mcpAddRequest("gh", "npx gh-mcp --x", "GH_TOKEN=abc", true)).toEqual({ op: "mcp_add", name: "gh", server: { target: { kind: "command", command: "npx", args: ["gh-mcp", "--x"] }, pairs: [["GH_TOKEN", "abc"]], read_only: true } });
    expect(mcpAddRequest("web", "https://x/mcp", "", false)).toMatchObject({ server: { target: { kind: "url", url: "https://x/mcp" } } });
    expect(mcpAddRequest("bad name", "x", "", false)).toHaveProperty("error");
    expect(mcpAddRequest("a", "x", "nokey", false)).toHaveProperty("error");
  });
  it("turns creator mode on and off in desktop.creator, shown with the models (spec §3.10)", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("models");
    f.emit({ kind: "settings", desktop: {}, path: "" });
    const box = () => [...view.root.querySelectorAll("label")].find((l) => l.textContent?.startsWith("Creator mode"))!.querySelector("input") as HTMLInputElement;
    expect(box().checked).toBe(false);
    expect(view.root.textContent).toContain("cedia may write and install plugins");
    box().checked = true;
    box().dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "creator", value: { enabled: true } });
    f.emit({ kind: "settings", desktop: { creator: { enabled: true } }, path: "" });
    expect(box().checked).toBe(true);
  });

  it("turns computer use on and keeps the apps the agent may drive in desktop.computer", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("computer");
    f.emit({ kind: "settings", desktop: {}, path: "" });
    const box = () => [...view.root.querySelectorAll("label")].find((l) => l.textContent?.startsWith("Computer use"))!.querySelector("input") as HTMLInputElement;
    expect(box().checked).toBe(false);
    box().checked = true;
    box().dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "computer", value: { enabled: true } });
    f.emit({ kind: "settings", desktop: { computer: { enabled: true } }, path: "" });
    const input = view.root.querySelector('input[placeholder="Notes or com.apple.Notes"]') as HTMLInputElement;
    const add = () => [...view.root.querySelectorAll("button")].find((b) => b.textContent === "Add app")!;
    input.value = "Notes(x)";
    add().click();
    expect(view.root.textContent).toContain("cannot contain parentheses");
    input.value = " Notes ";
    add().click();
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "computer", value: { enabled: true, apps: ["Notes"] } });
    f.emit({ kind: "settings", desktop: { computer: { enabled: true, apps: ["Notes", "Maps"] } }, path: "" });
    const remove = [...view.root.querySelectorAll("li")].find((li) => li.textContent?.startsWith("Notes"))!.querySelector("button")!;
    remove.click();
    expect(f.sent.at(-1)).toEqual({ op: "set_desktop", key: "computer", value: { enabled: true, apps: ["Maps"] } });
  });

  it("edits cedia's model settings through set_cedia, and shows cedia's refusal", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("models");
    const models = { default: "opencode-go/claude-haiku-5-5", models: [{ ref: "opencode-go/claude-haiku-5-5", label: "Haiku", provider: "opencode-go", available: true, contextWindow: 200000, effort: true }] };
    f.emit({ kind: "choices", models } as never);
    f.emit({ kind: "cedia_settings", settings: editable({ roles: { plan: "opus@high" } }) });
    const row = (label: string) => [...view.root.querySelectorAll("label")].find((l) => l.querySelector(".label")?.textContent === label)!;
    const plan = row("Plan").querySelector("input")!;
    expect(plan.value).toBe("opus@high");
    expect(row("Review").querySelector("input")!.placeholder).toBe("Default: off");
    expect(row("Fallback").querySelector("input")!.placeholder).toBe("Default: anthropic/claude-haiku-5-5");
    plan.value = "claude-code:opus@medium";
    plan.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "roles.plan", value: "claude-code:opus@medium" });
    plan.value = " ";
    plan.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "roles.plan" });
    const max = row("Highest effort").querySelector("select")!;
    max.value = "high";
    max.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "maxEffort", value: "high" });
    const overlap = row("Read while planning").querySelector("input")!;
    expect(overlap.checked).toBe(true);
    overlap.checked = false;
    overlap.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "planOverlap", value: "off" });
    f.emit({ kind: "cedia_settings", settings: editable(), refused: 'roles.plan: unknown model "x"' });
    expect(view.root.textContent).toContain('roles.plan: unknown model "x"');
  });

  it("says so when this cedia cannot edit its model settings", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("models");
    f.emit({ kind: "cedia_settings", refused: "this cedia does not edit its model settings yet" });
    expect(view.root.textContent).toContain("does not edit its model settings yet");
    expect(view.root.textContent).not.toContain("Roles");
  });

  it("edits cedia's agent and safety settings, a list one entry a line", () => {
    const f = fake();
    const view = new SettingsView(document, f.wire, { isGitRepo: async () => true });
    view.show("agent");
    f.emit({ kind: "cedia_settings", settings: editable({ lsp: "custom", jobs: "on", context: "I review in Thai" }) });
    const row = (label: string) => [...view.root.querySelectorAll(".row")].find((l) => l.querySelector(".label")?.textContent === label)!;
    expect(row("About you").querySelector("textarea")!.value).toBe("I review in Thai");
    expect(row("Language servers").textContent).toContain("Custom servers");
    const jobs = row("Background jobs").querySelector("input")!;
    expect(jobs.checked).toBe(true);
    jobs.checked = false;
    jobs.dispatchEvent(new Event("change"));
    // Off is the default, so turning it off unsets the key.
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "jobs" });
    const spawn = row("Sub-threads").querySelector("select")!;
    spawn.value = "worktree";
    spawn.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "spawn", value: "worktree" });

    view.show("safety");
    const allow = row("Allow").querySelector("textarea")!;
    allow.value = "bash(git status*)\nedit";
    allow.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "permissions.allow", value: "bash(git status*)\nedit" });
    expect(row("Network allowed to").textContent).toContain("Always allowed: pypi.org");
    const guards = [...row("Unlocked guards").querySelectorAll("label")];
    // Guards read as what they stop; the id stays in the hover.
    expect(guards.map((l) => l.textContent)).toEqual(["Force push", "Deploy or publish"]);
    expect(guards[1]!.title).toContain("deploy");
    const deploy = guards.find((l) => l.textContent === "Deploy or publish")!.querySelector("input")!;
    deploy.checked = true;
    deploy.dispatchEvent(new Event("change"));
    expect(f.sent.at(-1)).toEqual({ op: "set_cedia", key: "permissions.unlock", value: "deploy" });
    f.emit({ kind: "cedia_settings", settings: editable(), refused: 'permissions.deny: "rm -rf /" is not a rule' });
    expect(view.root.textContent).toContain('"rm -rf /" is not a rule');
  });
});
