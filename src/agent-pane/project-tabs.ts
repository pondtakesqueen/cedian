// The project tabs in the title bar (the prototype's .ptab row): the projects the person keeps open,
// `desktop.projects` in their order, each with how many of its threads need the person and how many
// are at work, so a project that wants something shows from any other. A folder opened in a window
// joins the list; a tab's × takes it off. VS Code's recently opened list is not used: it held every
// folder any build or test had opened, which is not the person's projects.
import type { Desktop } from "../settings/desktop.js";
import type { ThreadInfo } from "../protocol/wire.js";
import { COORDINATOR, coordinatorThread } from "./project-chat.js";
import { groupOf } from "./thread-list.js";

export interface ProjectTab {
  /** The project's folder, which the daemon keys its threads by. */
  root: string;
  name: string;
  /** The project this window shows. */
  on: boolean;
  needs: number;
  working: number;
}

/** The last part of a folder's path, either separator. */
export function projectName(root: string): string {
  const parts = root.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? root;
}

/** How many of a project's own threads need the person and how many are at work. */
export function counts(threads: readonly ThreadInfo[]): { needs: number; working: number } {
  const coordinator = coordinatorThread([...threads])?.id;
  let needs = 0;
  let working = 0;
  for (const t of threads) {
    // The rows the Threads list shows (threadSections): no project chat, sub-thread or archived one.
    if (t.archived || t.parent || t.id === coordinator || t.profile === COORDINATOR) continue;
    const g = groupOf(t);
    if (g === "needs") needs++;
    else if (g === "working") working++;
  }
  return { needs, working };
}

/** A folder in the system's temporary space (a test run's, an unzipped download): never a project. */
export function isScratch(root: string): boolean {
  return /^(\/private)?\/(var\/folders|tmp)\//.test(root) || /[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i.test(root);
}

const trimSlash = (path: string) => path.replace(/[\\/]+$/, "") || path.slice(0, 1);

/** `desktop.projects`: the folders the person keeps as tabs, in their order, each once. */
export function projectsOf(desktop: Desktop): string[] {
  const listed = Array.isArray(desktop.projects) ? desktop.projects : [];
  const roots = listed.filter((r): r is string => typeof r === "string" && r.trim() !== "").map((r) => trimSlash(r.trim()));
  return [...new Set(roots)];
}

/** The list with `root` at its end, or `undefined` when it is there already or is a temporary folder. */
export function withProject(projects: readonly string[], root: string): string[] | undefined {
  const r = trimSlash(root);
  return projects.includes(r) || isScratch(r) ? undefined : [...projects, r];
}

/** The list without `root`. */
export function withoutProject(projects: readonly string[], root: string): string[] {
  const normalized = trimSlash(root);
  return projects.filter((r) => r !== normalized);
}

/**
 * The tabs: the person's projects in their order, with this window's project among them (first,
 * while it is not listed yet). A project whose threads the daemon has not sent yet counts none.
 */
export function projectTabs(current: string | undefined, projects: readonly string[], threads: ReadonlyMap<string, readonly ThreadInfo[]>): ProjectTab[] {
  const roots = current && !projects.includes(current) ? [current, ...projects] : projects;
  return roots.map((root) => ({ root, name: projectName(root), on: root === current, ...counts(threads.get(root) ?? []) }));
}

/** The picker uses the current project, native recent folders, then the saved tab order. */
export function projectPickerOrder(tabs: readonly ProjectTab[], recentRoots: readonly string[]): ProjectTab[] {
  const remaining = new Map(tabs.map(tab => [tab.root, tab]));
  const order: ProjectTab[] = [];
  for (const root of [...tabs.filter(tab => tab.on).map(tab => tab.root), ...recentRoots]) {
    const tab = remaining.get(root);
    if (!tab) continue;
    order.push(tab);
    remaining.delete(root);
  }
  return [...order, ...remaining.values()];
}

/** The tab to show when this window's own tab closes: the one after it, else the one before, else none. */
export function nextAfterClose(tabs: readonly ProjectTab[], root: string): string | undefined {
  const at = tabs.findIndex((t) => t.root === root);
  if (at < 0) return undefined;
  return (tabs[at + 1] ?? tabs[at - 1])?.root;
}

/**
 * The tabs as this workbench last drew them, read back by a newly opened workbench so that its
 * title bar shows the tabs from the first frame, before the daemon
 * answers. This window's own is marked; one it doesn't list goes first. Undefined when the text is
 * not such a list.
 */
export function tabsFromCache(text: string | undefined, current: string | undefined): ProjectTab[] | undefined {
  if (!text) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  const tabs: ProjectTab[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const root = (item as { root?: unknown } | null)?.root;
    if (typeof root !== "string" || !root || seen.has(root)) continue;
    seen.add(root);
    const { needs, working } = item as { needs?: unknown; working?: unknown };
    tabs.push({ root, name: projectName(root), on: root === current, needs: count(needs), working: count(working) });
  }
  if (current && !seen.has(current)) tabs.unshift({ root: current, name: projectName(current), on: true, needs: 0, working: 0 });
  return tabs;
}

/** What tabsFromCache reads: each tab's folder and counts. */
export const cacheText = (tabs: readonly ProjectTab[]): string => JSON.stringify(tabs.map(({ root, needs, working }) => ({ root, needs, working })));
