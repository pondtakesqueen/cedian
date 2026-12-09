# CEDIAN — Detailed Specification (VS Code fork + cedia agent)

**Version:** 0.1 (draft)
**Date:** 2026-10-28 (owner decisions Q1–Q12 + review applied; §11 is the roadmap)
**Base:** VS Code (latest stable, MIT license) fork
**Agent:** cedia (unchanged, multi-provider)
**Product name:** Cedian
**License:** Proprietary (Cedian-specific) + MIT notice for VS Code portions (see §9)

**Target platform:** macOS 26 (Tahoe) only for v1 (personal, single-owner, local-first).

## 1. Vision

Cedian is an **agentic IDE** built on a VS Code fork, with cedia as the AI agent. It combines:
- VS Code's full IDE (editor, terminal, debugger, git, LSP, extensions, settings)
- cedia's agent (multi-provider, multi-model, tools, permissions, sandbox)
- Tern's block-based UI (CSS drag/zoom/park/PiP)
- Claude Desktop's browser pane (Chromium, CDP, element selection, safety)
- Multi-repo workspace (coordinator, threads, shared memory)

**Not competing with Cursor** — built for owner's own use, with complete tools.

**Single-owner, local-first**: no multi-user/team features, cloud sessions, cloud environments, GitHub App, connectors (cloud), or mobile app. MCP and connectors are configured locally via cedia. (See §12 for full gap list.)

## 2. Architecture

```
┌─────────────────────────────────────────────────────┐
│  VS Code fork (Electron + TypeScript)               │
│  ┌─────────────────────────────────────────────┐    │
│  │  VS Code core (editor, terminal, debugger,   │    │
│  │  git, search, settings, keybindings,         │    │
│  │  extensions, browser webview, LSP)           │    │
│  └─────────────────────────────────────────────┘    │
│  ┌─────────────────────────────────────────────┐    │
│  │  Cedian agent integration (NEW)              │    │
│  │  - Chat panel (agent conversation)           │    │
│  │  - Composer (prompt box + attachments)       │    │
│  │  - Agent mode (multi-file edits)             │    │
│  │  - Rules (AGENTS.md / .cedian/rules)         │    │
│  │  - @mentions, MCP integration               │    │
│  │  - Multi-repo workspace (roots, coordinator) │    │
│  └─────────────────────────────────────────────┘    │
│  ┌─────────────────────────────────────────────┐    │
│  │  Cedian daemon (Rust, separate process)      │    │
│  │  - worktree, git, browser CDP bridge,         │    │
│  │  - settings, snapshots, indexing,            │    │
│  │  - Roots UI, multi-repo workspace            │    │
│  └─────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────┘
         │ Unix socket / Electron IPC
         ▼
┌─────────────────────────────────────────────┐
│  cedia (agent, unchanged)                   │
│  - multi-provider, multi-model               │
│  - tools, permissions, sandbox              │
│  - threads, memory, schedules               │
└─────────────────────────────────────────────┘
```

### Principles (from ARCHITECTURE.md, adapted)

1. **Daemon owns all state** — window is viewer, holds nothing daemon can't rebuild
2. **cedia is the only agent** — no agent loop in Cedian
3. **`~/.cedia/settings.json`** is the only settings file — Cedian reads/writes `desktop` key
4. **cedia's thread/session files are append-only** — Cedian only reads and indexes
5. **One crate per area** (Rust) — daemon stays Rust, UI is TypeScript
6. **No `unwrap()` outside tests** — propagate errors with `?` or log
7. **A decision that changes ARCHITECTURE.md updates it in the same change**

### What changes from original architecture

- **UI framework**: GPUI → Electron (VS Code fork)
- **Blocks**: native GPUI → Tern-style blocks (drag/zoom/park/PiP) via VS Code workbench fork (TS/CSS, native DOM)
- **Editor**: Zed's editor → the fork's own VS Code editor (built in, not a separate Monaco)
- **Terminal**: Zed's terminal → VS Code's xterm.js (built-in)
- **Browser**: screencast → VS Code's native browser view (a WebContentsView Electron draws in the block; decided 2026-11-05, replacing the daemon's headless Chromium and its screencast), with Cedian's tools on it and the daemon's CDP bridge for the agent (§6.3)
- **Thai text**: ICU4X → browser native (Chromium ICU line breaking + CSS font fallback; no ICU4X/Intl.Segmenter needed)
- **Theme**: Zed tokens → VS Code theme + Cedian tokens
- **Cross-platform**: macOS only → macOS 26 (Tahoe) only for v1 (Windows/Linux later)

### What stays the same

- **Daemon** (Rust) — unchanged, owns all state
- **cedia** (agent) — unchanged, multi-provider
- **Protocol** — cedia's schema is source of truth
- **Settings** — `~/.cedia/settings.json`, `desktop` key
- **Multi-repo workspace** — roots, coordinator, threads
- **Block concept** — CSS-based instead of GPUI

## 3. Features (from Claude Desktop, Cursor, Tern)

### 3.1 From Claude Desktop Code tab

| Feature | Cedian implementation |
|---------|----------------------|
| Chat panel (agent conversation) | VS Code sidebar panel, cedia drives |
| Composer (prompt box + attachments) | VS Code input box, image/file attach |
| Permission modes (Manual/Accept edits/Plan/Auto/Bypass) | cedia's four modes only (auto/read-only/plan/workspace); no ask-per-edit (decided 2026-10-28) |
| Diff view (file-by-file review) | VS Code diff editor + cedia's shadow git diffs; a line in the diff opens the file at that line |
| Git actions (pull, push, branch, commit, PR) | VS Code source control for pull/push/branch; `cedia commit` / `cedia pr` from the receipt card |
| Empty states | Every block has one: what it will show and one action to start (Phase B) |
| PR monitoring (Auto-fix, Merge when ready) | Daemon + gh CLI |
| Browser pane (element selection, safety) | VS Code's native browser view + CDP through the daemon's bridge (agent drives) |
| Terminal (integrated, xterm.js) | VS Code terminal |
| File editor (open/edit/save) | VS Code editor (of the fork) |
| View modes (Normal/Thinking/Verbose) | Agent pane view modes |
| Side chat (`Cmd+;` / `/btw`) | Side chat panel |
| Keyboard shortcuts | VS Code keybindings + Cedian additions |
| Context usage ring | Agent header context meter |
| Notifications (OS + badges) | VS Code notifications + badge counts |
| Computer use | macOS 26 Accessibility / Cua Spaces (future) |
| SSH/WSL sessions | Future (protocol ready) |
| Auto-archive after PR merge | Daemon (cedia threads archive) |
| Suggested tasks | Agent pane (coordinator cards) |

### 3.2 From Cursor

| Feature | Cedian implementation |
|---------|----------------------|
| Chat panel + Composer | VS Code sidebar panel |
| Agent mode (multi-file edits) | cedia agent mode |
| Inline edit (Cmd+K) | VS Code inline edit + cedia |
| Rules (.cursorrules → AGENTS.md) | cedia project instructions |
| @mentions (files, folders, tasks) | Composer @-mention |
| MCP servers | Settings (cedia mcp) |
| Background agents | Daemon (thread runs) |
| Code review (/code-review) | Daemon (cedia commit/pr) |
| Diff view (unified/split) | VS Code diff editor |
| Branch switching | Daemon (git commands) |
| Worktree (per task) | Daemon (worktree create) |
| Split view (side by side) | VS Code split editor |
| Command palette (Cmd+Shift+P/Cmd+P) | VS Code command palette + Cedian blocks |
| Find in thread (Cmd+F) | VS Code find |

### 3.3 From Tern

| Feature | Cedian implementation |
|---------|----------------------|
| Blocks (drag/zoom/park/tear-off) | CSS blocks (Tern-style) |
| PiP (floating window) | CSS PiP (floating) |
| Stash (dock to side) | CSS stash |
| Fan (deck of PiPs) | CSS fan |
| Tear-off (new window) | Electron BrowserWindow |
| Debugger (DAP) | VS Code debugger (DAP) |
| Native webview (sharp browser) | VS Code's native browser view (WebContentsView) |
| Grab Element (agent context) | CDP DOM.inspect |
| Worktree-first | Daemon (worktree per thread) |
| No flicker (resize) | native view, laid out in the resize's frame (no screencast) |
| Open files on restart | VS Code (restores tabs) |
| Themes (Ghostty/Warp) | VS Code themes + Cedian tokens |
| Markdown (Mermaid, PDF export) | VS Code markdown preview |
| Viewers (images, PDF, CSV, notebooks) | VS Code viewers |
| Terminal (find, prompt marks, links) | VS Code terminal |
| Keybindings (every shortcut by id) | VS Code keybindings + Cedian |
| Settings search (Cmd+F) | VS Code settings search |
| File tree drag-to-move | VS Code file explorer |
| Native menu bar | Electron (native menus) |

### 3.4 From PandaCode

| Feature | Cedian implementation |
|---------|----------------------|
| Native child webview (sharp) | VS Code's native browser view (WebContentsView) |
| Element selection + viewport capture | CDP DOM.inspect + captureScreenshot |
| Resource limits (no polling, lazy load) | VS Code (lazy loading) |
| No transitions (everything at once) | VS Code (instant render) |
| Ephemeral browser history | native view's browser session |
| App menus hide guest view | VS Code (native) |

### 3.5 From Claude Projects (claude.ai/code)

| Feature | Cedian implementation |
|---------|----------------------|
| Project conversation (coordinator) | Project chat block (⌘0) + coordinator profile (cedia) |
| Threads (workers) | cedia threads, one per worktree/root |
| Overview (track threads by state) | Sidebar groups (working / need attention / done / pinned) + Background tasks pane |
| Standing context (memory, instructions, repos/files) | Memory block (read; write via cedia memory add), AGENTS.md instructions, roots |
| Routing rules (coordinator decides thread vs in-place) | cedia coordinator (open_thread); cedian renders cards |
| Shared context to new threads (repos, CLAUDE.md, connectors, env) | cedia (roots as read-only roots, AGENTS.md) |
| Models/effort separate (coordinator vs threads) | desktop key (G2); defaults Opus/high threads, lower coordinator |
| Multi-repo ("one goal across many repos") | roots[] per project slug; the slug is the primary (first) root's, other roots are extra; one thread per root/worktree |
| Thread lifecycle (queued→working→done/failed/stopped/asking/interrupted) | cedia thread states (§4.1) |
| Auto-archive (done + verified + no hunks) | daemon (cedia threads archive) + sidebar count |
| Questions (asking state) | "Waiting for you" badge + question card in project chat |
| Scheduled tasks | daemon scheduled runs (cedia schedules) |
| Pull requests tracking | PR monitoring (daemon + gh CLI) |
| Library (knowledge/memory) | Memory block |

**Not replicated** (Claude Projects cloud features): cloud sessions (run while laptop closed), GitHub App, cloud environments, connectors (cloud), multi-user sharing, mobile app. (See §12 Exclude.)

### 3.6 Artifacts (from Claude Desktop; REA 2026-10-27)

Source: `https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them`
+ `https://claude.com/features/artifacts` (marketing page; scope mapping only)
(public docs only; no code copied, no proprietary internals). Method: REA
recovers trigger, inputs, processing steps, outputs, side effects, and failure
modes from the article text, then cedian re-implements that observable behavior
local-first. cedia remains the only agent: cedia decides what qualifies, the
daemon applies the rules and owns the records, the window only renders.

#### 3.6.1 Recovered behavior (Claude Desktop / web)

- **Trigger.** Claude creates an artifact when the content is (a) significant
  and self-contained, typically over 15 lines, (b) likely to be edited,
  iterated on, or reused outside the conversation, (c) standalone without the
  conversation's context, and (d) likely to be referred back to. An explicit
  ask ("ask for one in any conversation, including Claude Code") or a template
  choice (Output menu, Artifacts tab) also triggers one. Capability switch
  "Create and edit files" (Settings > Capabilities, or Organization settings on
  Team/Enterprise) must be on. Plan gating: create-in-chat on all plans;
  Docs/Slides/Design templates on all plans (Enterprise auto-on 2026-10-15,
  owners may enable earlier); Dashboards beta on Pro/Max/Team/Enterprise
  (Enterprise off until owner enables); Motion beta on Team (on) /
  Enterprise (off until owner enables).
- **Inputs.** Chat prompt + conversation context, template choice, connected-app
  data, design system (colors/fonts/components), direct edits, highlight +
  "Edit with Claude" requests, multi-file batch requests, published-artifact
  code pasted into a new chat + change description, error text via "Try fixing
  with Claude".
- **Processing.** Decide artifact vs inline (four criteria above); open in its
  own window beside the conversation (templates open on an editable canvas/page);
  edit loop: ask Claude to change it, edit directly, highlight + Edit with
  Claude, batch across several Markdown files in one pass (file list shows
  pending count, send applies the whole batch), or edit an earlier message to
  branch a different chat version with its own artifacts; view/copy/download
  (legacy) or Export (templates); build on a published artifact (Free/Pro/Max,
  legacy published from chat: Copy code → new chat + describe changes →
  refine, separate copy); fix via "Try fixing with Claude" (re-sends error,
  success not guaranteed); artifacts-that-use-Claude (artifact calls Claude on
  Anthropic infra, users sign in, usage counts against each user's plan; legacy
  toggle "AI-powered artifacts", new asks permission first time); connect apps
  (first use shows apps/tools, asks approval, per-tool off carries over,
  per-action-approval tools unavailable); store data (personal vs shared, first
  shared use shows confirmation, 20 MB per artifact text-only, personal/shared
  separate, legacy works only after publish, unpublish deletes legacy data);
  Claude Code publish (live page at private URL, updates in place, shareable;
  /design or ask-for-doc; desktop side panel, terminal link); legacy
  (pre-2026-09-16) and Cowork-live (pre-2026-08-19) keep working with no new
  creation / no in-place edit respectively.
- **Outputs.** Versioned artifact pane; saved to Artifacts tab
  (`claude.ai/artifacts`: view all, start from template, organize). Exports:
  Docs → Word/PDF/Markdown/Google Docs; Slides/Decks → PowerPoint/PDF/Google
  Slides (editable); Designs → .zip/PDF/PowerPoint/standalone HTML/other tool;
  Animations → MP4; legacy → view code/copy/download. Starts private; sharing
  per the sharing article.
- **Side effects.** Library entry; plan-limit metering per user (not builder);
  personal/shared storage persists between sessions; publish creates a
  shareable/private URL; unpublish deletes legacy stored data.
- **Failure modes.** Capability off → no artifacts; plan/template gated →
  unavailable until owner enables; legacy/Cowork cutoffs → cannot create new /
  cannot edit in place; storage fails until publish (legacy while building),
  over 20 MB, or binary/image payload; per-action-approval connector tools
  unavailable; fix may fail; untrusted published code (treat like an unknown
  file); VoiceOver gap (Chrome 150–152 and Claude Desktop don't read typing in
  slide text boxes; use Chrome 153+); mobile (iOS/Android: view in Artifacts
  tab + edit, sharing needs web/desktop). Keyboard map for Slides is in the
  article (F6 areas, Tab/Return into slide/objects, arrows, Present, thumbnails
  menu); cedian does not replicate it verbatim (see differences).

#### 3.6.2 Cedian implementation (local-first, v1)

Rules live in `daemon/crates/cedian_artifact` (pure logic; daemon owns state)
with window mirrors in `src/artifacts/` (gating/preview only):

- `kind.rs` / `kinds.ts`: `ArtifactKind` (Docs/Slides/Design/Dashboard/Motion +
  Code/Website/Image/Diagram/Tool/Document), `from_template`, `is_beta`,
  `claude_exports` (original) vs `cedian_exports` (local).
- `trigger.rs` / `policy.ts`: `Candidate { lines, explicit_request, template,
  reusable, standalone, referable, capability_enabled }`;
  `should_be_artifact = capability_enabled &&
  (explicit_request || template.is_some() || (lines > 15 && reusable &&
  standalone && referable))`; `template_allowed(kind, plan,
  enterprise_enabled)` per the plan table above. cedia sets the flags; the
  daemon applies the predicate; the window previews it.
- `artifact.rs`: `Artifact { id, title, kind, versions[], forked_from }`,
  `Version { n, content, origin: Model|DirectEdit|ClaudeEdit|Batch|Fork|Fix }`;
  `edit_direct`, `claude_edit` (selection + `cedia threads send`), `apply_batch`
  (one version), `record_fix`, `fork` (earlier-message branch; original
  untouched), `build_on` (separate copy + trust warning).
- `store.rs` / `policy.ts`: `MAX_BYTES = 20MB`, text-only, personal-only in v1;
  `needs_publish(legacy)`, `unpublish_deletes(legacy)`; legacy imports are
  read-only.
- **Render:** artifact opens as a block beside the agent pane (Electron/VS Code
  split, not a separate window); Docs → markdown preview + VS Code editor;
  Code/Website → editor + native browser view preview (
  same pane as §6.3); Slides/Design → editor + preview (canvas drag is Phase C,
  user-confirmed, not in v1); Dashboard → `copy`/`download` + native view preview
  when the content is static HTML (no live per-viewer queries in v1);
  Motion → native view preview of the HTML animation only (no timeline editor,
  no MP4 render in v1).
  Capability maps to `desktop.artifacts.enabled` (default true); cedia's
  thread/session files stay append-only and cedia's to write.
- **Repo split (AGENTS.md: cedia is the only agent):** the model-facing skill
  (when to create, kind mapping, design tokens, refresh) and the `Artifact`
  tool (temp file, connector/download declarations, publish versions) are a
  `cedia`-repo change; `cedian` holds only the record/version/store rules here
  plus pane render. No agent loop, model client, or duplicate tool in `cedian`.
- **Deferred to Phase C/D:** dashboard live-query renderer, Motion timeline
  editor + MP4 render, canvas drag for Slides/Design (Phase C, user-confirmed),
  Google Docs/Slides handoff, publish URLs + sharing,
  shared storage, connect-apps-to-artifact, artifacts-that-use-Claude, mobile.
- Tests: `cedian_artifact` (19) + `src/artifacts/artifacts.test.ts` (10)
  assert every recovered rule above (15/16-line bar, all four flags, explicit
  override, capability gate, plan table, export gaps, 20 MB text-only,
  legacy publish rule, fork/build-on isolation, fix recorded).

#### 3.6.3 Observable differences that remain (cedian v1 vs Claude)

1. No cloud run: artifacts render local files/previews; no Anthropic-infra
   execution, no private-URL live pages that update mid-session.
2. No Google handoff: Word/PDF/Markdown via VS Code; no "open in Google Docs /
   Slides as editable", no Design ".zip → other tool" push, no MP4 export.
3. Templates: Docs/Slides/Design fully local; Dashboard stored with native-view
   preview for static HTML (live per-viewer queries deferred); Motion stored
   with HTML-animation preview only (timeline editor + MP4 deferred).
4. No shared storage, publish, or sharing links: personal-only, 20 MB
   text-only kept; unpublish-delete rule applies to imported legacy only.
5. No connect-apps-to-artifact and no artifacts-that-use-Claude (would be a
   second agent surface; cedia owns tools/MCP).
6. No per-plan metering or org-owner toggles: single owner, `desktop.artifacts`
   on/off only; plan table kept in code for parity testing, not enforced.
7. Version branch via `cedia threads fork` (new thread) rather than in-place
   chat-version duplication; cedia files stay append-only.
8. Editing is VS Code editor + ask-cedia (selection + send), not an editable
   canvas in v1 (canvas drag is Phase C, user-confirmed); Slides keyboard map
   and screen-reader canvas behaviors not replicated
   (VS Code + VoiceOver baseline applies instead).
9. Legacy (pre-2026-09-16) and Cowork-live imports are read-only; no new legacy
   creation path.
10. Trust: "Copy → new chat" becomes fork-local-file + warning; no Free/Pro/Max
    published-remix network.

#### 3.6.4 Solo-dev scope (from `claude.com/features/artifacts`)

The marketing page sells three jobs. cedian v1 keeps the solo-local subset;
anything needing a second person, a cloud run, or an external SaaS stays out
(single-owner, local-first; Mac always on covers background refresh, not cloud).

- **Show your numbers (Slides / Dashboards / Motion):** Slides fully local
  (editor + preview, PDF export). Dashboards from local data only —
  spreadsheet/report/CSV in the repo or rows cedia already pulled through
  local MCP (`cedia mcp`); no Salesforce/QuickBooks cloud connectors, no live
  per-viewer queries. Motion as HTML animation preview only; no MP4 render.
- **Pitch and launch (Design / Docs / Slides / Motion):** Design/Docs/Slides
  fully local (one-pager, mockup, deck from rough notes). No Canva asset
  generation, no HubSpot staging/send, no "show everything before anything
  goes out" approval pipeline — the review is the local diff + artifact pane.
- **Keep the team aligned (Docs / Dashboards / Slides):** living doc/spec per
  project that Claude updates as the work changes; same link is the daemon
  record file (§5.4), not a share link. No co-editing, comments stay as
  selection + `cedia threads send`.
- **Edit your way — yes:** edit directly, leave a comment for Claude, or ask
  in the conversation. Canvas drag for Slides/Design stays Phase C (§3.6.3-8);
  phone editing is out (VS Code + VoiceOver baseline instead).
- **Edit with your team — no:** private by default and stays private; no
  viewers/editors roles, no in-org or public links, no audit log.
- **Export it — partial:** Markdown/PDF/standalone-HTML/PNG/copy/download via
  VS Code + its native browser view. No PowerPoint/Google Slides editable handoff,
  no .zip-to-tool push, no MP4 in v1.
- **Pass it on — no push:** no send-to-tools integration; handoff is a local
  file the owner moves. Always-on Mac covers scheduled refresh
  (`cedia schedules`) and the `localhost` live preview; it does not replace
  cloud sessions or external sharing.

### 3.7 Code-tab behaviors (from desktop-changelog + cursor-changelog REA, 2026-10-27)

Source: `https://code.claude.com/docs/en/desktop-changelog`,
`https://cursor.com/changelog` (public docs only; no code copied). cedia owns
agent behavior; cedian renders. Single-owner local-first; cloud/SSH/WSL/phone
stay deferred (§12 G13).

- **Prompt suggestions:** gray text in an empty composer; `Tab`/`Right arrow`
  accepts, typing replaces, `Enter` alone never sends it. Toggle in Settings.
  Generated by a background request (counts as plan usage).
- **Permission modes (decided 2026-10-28):** cedia's four modes only:
  `auto` (default: `workspace` with the sandbox, `read-only` without),
  `read-only`, `plan` (explore + propose, ends with `ask_user` for the
  go-ahead; never sticks) and `workspace`. Claude Desktop's Manual and Accept
  edits are not replicated: they ask per edit or command mid-run, and cedia
  never stops to ask for permission (cedia SPEC, Permission). Review is after
  the run instead: hunks against the first snapshot, plus `threads undo` /
  `rewind`. The picker lists `cedia permissions --json`; default remembered
  per folder in `desktop`.
- **Preview servers:** `.cedia/launch.json` declares dev commands
  (`.claude/launch.json` read when there is none; decided 2026-10-28); daemon
  starts/stops servers, Browser pane `Dev servers` menu lists them; `Open`
  card appears in chat. Auto-verify after edits (screenshot, DOM inspect,
  click, fill, fix) needs no per-site approval on localhost.
- **External site safety (decided 2026-10-28):** allowlist only, no
  classifier. The per-project allowlist (`desktop.browser`) starts with
  localhost alone; every external site is added by the owner, per site
  (subdomains included), revocable in Settings. A site not on it is refused by
  cedia's browser tool (its URL policy), never asked about mid-run, since cedia
  never stops to ask. Claude Desktop's "purchases, account creation and
  CAPTCHA always ask" is not replicated: nothing stops the agent on an
  allowlisted site, so the list stays short.
- **Diff comments + review card:** hover `+` opens a line comment box; `Enter`
  adds, `Cmd+Enter` submits all; cedia reads comments and returns a new diff.
  `/code-review` groups findings by file; Walk through in diff steps findings
  (Fix this one / dismiss per line); Apply fixes asks cedia to fix open ones.
- **Session details:** Context card (%, per-category), Environment card (env,
  folder/worktree, Remote switch), Changes card (diff totals, PR + CI status).
  Header ring mirrors context %.
- **File pane:** Auto save on by default (toggle in pane ⋮); disk-change
  warning → Override (write) / Discard. View-only files (`.mcp.json`,
  `.claude/settings.json`) open read-only; edit in an external app. Context
  menu: Attach as context, Open in (VS Code/Cursor/Zed), Show in
  Finder/Explorer, Copy path (absolute/relative/filename).
- **Context commands:** `/context` prints per-category usage in chat;
  `/compact` summarizes now; auto-compact at the limit, then work continues.
- **Side chat:** `Cmd+;` or `/btw`; reads main-thread context, writes nothing
  back; discarded on close and on app quit (never persisted).
- **Archive lifecycle:** auto-archive on PR merge/close (setting, default
  off); archiving with uncommitted changes asks Archive anyway / cancel
  (untracked-only changes: commit first or lose them after PR merge); worktree
  stays on disk, removed ~30 days after archive/last open; Archived tab +
  Unarchive restores.
- **Worktree settings:** `<root>/.cedian/worktrees/` default; Branch prefix
  setting prepends worktree branch names; `.worktreeinclude` copies gitignored
  files (e.g. `.env`); per-project location override in Settings. Git required.
- **Computer-use tiers (summary; detail in `COMPUTER_USE_SPEC.md`):** fixed per
  category — browsers view-only; terminals/IDEs click-only; everything else
  full control; extra warning for Finder/Terminal/System Settings; Denied-apps
  list; unhide-windows-on-finish toggle. Research preview, out of v1.
- **Decided defaults (2026-10-27; cedia-side items pending its tool):**
  gate is AND — cedia `enableArtifact` (to be added) and
  `desktop.artifacts.enabled` (default on); either off blocks creation and the
  inline error names which. Project-level `enableArtifact` never re-enables;
  cedian ignores project-level settings (single source `~/.cedia/settings.json`).
  Canvas drag (Phase C) gets its own perf gate; exempt from the 10k-block scroll
  budget until measured. The local native-view preview enforces the viewer CSP from
  Phase B (CDN allowlist, data-URI images, no external network). Scheduled
  dashboard refresh publishes a new version per refresh; daemon keeps the newest
  20, prunes older.

### 3.8 From Orca (stablyai/orca; proposed 2026-10-29, eight rows adopted the same day)

Source: `https://github.com/stablyai/orca` (MIT, © 2026 Lovecast Inc.),
its public docs under `docs/site/content/docs/`. Ideas only: no Orca code or
prompts are copied. MIT would allow reuse with the notice kept in
`THIRD_PARTY_NOTICES.md`, but the clean-room rule for this spec stays: behavior
from public docs, implemented fresh. Orca runs third-party agent CLIs in
terminals; cedian keeps cedia as the only agent, so every row below either
renders something cedia already logs, or is daemon/window work, or is marked
**(cedia)** as a change in the cedia repo.

Adopted (owner, 2026-10-29) and moved into §11: worktree setup script +
start policy, background worktree create, `.worktreeinclude` via clonefile,
Fix in this thread + keep-awake modes (B); thread card status + Mark unread,
schedule precheck, element styles + source map (C); anchored diff comments
sent as one batch (D). The other rows stay proposals.

| Orca feature | Cedian proposal | Phase |
|---|---|---|
| Worktree setup script + `wait-for-setup` start policy; archive script that runs before removal | `.cedia/launch.json` gains `worktree.setup` and `worktree.archive`; daemon runs setup in a Setup terminal after create, the thread starts after setup succeeds (or at once, per policy); a failed archive script blocks removal unless the owner accepts | B |
| Background worktree create with a progress row, cancel and Retry | Worktree creation never blocks the composer: sidebar row shows fetch/add/setup progress; failure is an inline error with Retry (§8.4 inline) | B |
| `.worktreeinclude` copies with APFS clone-copy; `sharedDirectories` links big gitignored trees (`node_modules`) | macOS 26 only, so always APFS: `.worktreeinclude` entries copy with `clonefile(2)` (free until written). Literal paths only, gitignored and existing only, budget 2 GiB / 50k entries with a warning past it | B |
| Start-from picker (base ref, another branch, a commit, a remote branch) | Delegate dialog picks the worktree's start point; stacking on a PR branch sets the PR base to that branch | B |
| Diff against a chosen base (start-from ref, any commit or branch) | Review defaults to the thread's start point; the toolbar can switch base | B |
| Commit hook failed → **Fix with AI**; conflicts → **Resolve with AI**; force push only as a separate, labeled `--force-with-lease` action | Receipt card: a failed `cedia commit` shows the hook output and a "Fix in this thread" button that sends it as the next prompt (no bypass of hooks); conflicts get "Resolve in this thread"; Push never falls back to force | B |
| Cmd-Q keeps agents running; **Quit Completely** stops them | Matches §8.5. Add an explicit `Quit and stop threads` menu item (confirm first) that stops live runs before the daemon exits | B |
| Keep awake: On / while an agent works / Off | `desktop.keepAwake`: `always` / `working` (default) / `off`; status-bar coffee toggle | B |
| Annotate AI Diff: comments follow their line across edits, stay pinned after the agent revises, Resolve collapses, unresolved ones join the next batch | Extends the Phase D line comments: anchor by hunk context not line number; after the next run each comment shows resolved/still-open; one batch per send | D |
| AI line attribution in the diff gutter, local only, human edits flip it back | Daemon derives AI-written ranges from cedia's edit/write tool events (already logged); gutter marker in the diff; never committed | D |
| Agent dashboard (Needs You / Working / Done / Idle) with last-message preview; Agents feed of completions and questions; Mark unread | Sidebar groups stay; add a last-message preview line per thread, a chronological activity feed in project chat (thread done / asking / failed), and Mark unread on any thread | C |
| Worktree card status line that the agent updates (`worktree set --comment`) | No new tool: the card shows the in-progress step of cedia's `todo` list, else the last assistant line | C |
| Parent/child workspaces: "N children" chip, Sleep/Delete with descendants | Sub-threads nest under their parent thread in the sidebar with a count chip; Archive with descendants | C |
| Fan one prompt to several agents, compare, merge the winner | "Run on N models": daemon starts N cedia threads (`--spawn worktree`, one `-m` each) from one prompt; review shows their diffs side by side; Keep one archives the rest | C |
| Jump palette (Cmd-J): recent threads ranked needs-you first, digit shortcuts frozen at open, Create row when nothing matches | ⌘K palette gains a Recent section (asking → done → working), ⌘1–⌘6 on those rows, and "New thread: <text>" as the last row | C |
| Resource Manager: worktrees with size, last activity, git state; bulk clean; Review N kept branches | Archive lifecycle gets a Clean up view; branches git refuses to drop are listed for an explicit force-delete | C |
| Automations: `--precheck <cmd>` skips a run on non-zero exit, missed-run grace, Run now bypasses precheck, run history shows `skipped_precheck` | Daemon fires schedules (cedia only says what is due), so precheck and grace live in the daemon; run history in the schedules pane | C |
| Design Mode: element HTML + computed styles + cropped screenshot + source file/line from the dev source map | Element select adds computed styles and a source-map lookup (`file:line`) to the attachment | C |
| Browser tabs scoped per worktree; viewport emulation; downloads shelf | Browser tabs belong to a thread and restore with it; viewport size per tab via CDP `Emulation.setDeviceMetricsOverride`; downloads land in the thread's worktree, listed in a shelf | C |
| Usage chip with reset windows and a warning at 80% | Status-bar chip with today's spend (from `cedia usage --json`) and quota state when a run reports one (cedia's `--fallback` / `--on-quota`) | C |
| Image diffs (side-by-side, swipe, onion skin); HTML preview beside the diff | Review of image and HTML changes opens in the artifact/browser preview | D |
| Lines-changed chip split into Source / Tests / Generated (path heuristics) | Receipt card shows the split | D |
| On-device voice dictation | Later (Thai accuracy unmeasured) | Later |

Not taken (by design): mobile companion and Remote Orca Server (§12 G13),
SSH worktrees (Later), Linear/Jira (single owner, GitHub only), public
artifact links (§3.6.3), multi-account switching and usage fetched with
another client's OAuth token (API keys only, cedia rule), resuming other
agents' transcripts (cedia is the only agent), agent hibernation (a cedia run
ends with its turn, so idle threads hold no process), `orca.yaml` as a new
file (cedian keeps `.cedia/launch.json`).

### 3.9 From the Tern SDK (stencil-hq/tern-sdk; proposed 2026-10-29, owner to decide)

Source: `https://github.com/stencil-hq/tern-sdk` (MIT, © 2026 Stencil Labs,
Inc.), read at `e173f04` (2026-10-28): the SDKs for the Tern Surface Protocol
(TSP), with which a program in a terminal pane sends Tern a tree of nodes in
framed ops and Tern draws it natively. Ideas only: no SDK code is copied. MIT
would pass `script/license-scan.py`, but there is nothing to depend on: the SDK
is for a program that talks to a TSP host, and cedian is neither (the agent
pane gets `cedian_wire` notices from the daemon). What carries over is how TSP
keeps a streaming view cheap, which is the daemon → window path today:
`cedian_agent` answers every text delta with a `Notice::Blocks` that resends
the streaming block whole, and nothing paces the notices to what the window
can draw.

| TSP idea | Cedian proposal | Phase |
|---|---|---|
| `text` op with `append` (and `splice`) for a text node: a stream sends only the new characters | `Notice::Text { thread, sub, index, append }` for the streaming text or thinking block; `Notice::Blocks` stays for new or changed blocks. A long answer costs its length on the wire, not its length squared; the pane appends to the block's text node | D |
| Credit flow control: frames numbered per surface, at most 2 unacknowledged; a render while blocked keeps only the newest view and the ack sends one frame with the difference | The window acks each blocks notice per thread; with 2 unacked the daemon holds the fold's changes and sends one merged notice on the next ack (appends joined, later blocks replacing earlier). A slow or busy window gets fewer, larger notices instead of a backlog. Measured by `test/smoke/scroll.mjs` while a fake run streams 50 deltas/s | D |
| Ops are stale once the view they name is gone (latest sync: a queued `focus` of a node never sent is dropped) | Coalescing drops a pending scroll-to or reveal of a block that a later notice replaced | D |
| `TERN_TSP_RECORD=<file>`: every message both ways as JSONL; `surface-play` replays it | `CEDIAN_WIRE_RECORD=<file>` in the daemon and window writes each `cedian_wire` request and notice as JSONL; a replay script feeds a recording to the pane, so a stutter the owner sees becomes a fixture and a timed smoke run | D |
| Blobs by content hash; a `blobs` query asks which ones the host still holds before sending | Images and video frames in threads (Phase D) go to the window once by sha256 (cedia already keeps blobs by hash in `~/.cedia/blobs`); a reopened thread sends only hashes the window's cache lacks | D |
| `settle` op ends a node's animation; `reduce-motion` is a host feature the program reads | A block that stops streaming settles (spinner and shimmer stop, elapsed freezes); with macOS Reduce Motion on, nothing animates (§13 a11y) | D |
| `typeahead`: the host keeps keys typed while the program cannot read input and sends them once it can | The composer keeps what is typed while the daemon reconnects or a thread opens, and sends nothing until the thread is ready (no lost keys after a daemon restart, §8.5) | D |
| `plain(view)`: every view has a readable text form outside Tern | Copy block / Copy thread as Markdown from the same block data the pane draws, with tool calls as one line each | D |
| `json` kind (latest sync) with `open` levels | Tool inputs and results that parse as JSON show as a fold tree, top level open | D |

Not taken (by design): `@stencil-hq/tern` as a dependency (cedian renders
`cedian_wire`, not TSP; nothing in it runs in the window or daemon); hosting
TSP in cedian's terminal so programs draw native UI there (a protocol host is
a large surface over the stock VS Code terminal; Later, if ever); keyed node
ids with `add`/`move`/`del` ops on the wire (the window's `ItemsView` already
keys drawn items, and blocks are append-mostly, so index plus append covers
it); Luau plugins (cedian has no plugin system beyond VS Code extensions,
§9). For the cedia repo, not cedian: the TUI could speak TSP when it runs
inside Tern; that is the owner's call there.

### 3.10 Creator mode (from DeepSeek Harness; proposed 2026-11-04)

DeepSeek Harness's Creator mode has its agent write plugins for the app it runs in and install them into the running app after one approval. cedian keeps its one plugin system, VS Code extensions (§9), and adds the agent side through cedia (cedia is the only agent):

- **Switch:** `desktop.creator.enabled` (default false), in Settings → Models as "Creator mode". When it is on and `cedia --version --json` lists the `creator` capability, the daemon adds `--creator on` to every run it starts. cedia then gives its writer the `plugin` tool, which installs a Claude Code-layout plugin (skills and commands) that the writer wrote in the thread's worktree, plus the `/make-plugin` procedure. The plugin's skills are usable in the same run. cedian writes only its own key; the setting is never copied into cedia's top-level `creator`.
- **Extensions cedia writes:** a local VS Code extension that cedia writes for the owner is not a Cedian-specific extension (§9). It lives with the owner's other extensions and is installed only after the owner presses **Install** on a card that shows:
  - its name;
  - what it contributes (commands, views, webviews);
  - its files.

  Installed ones carry a "made by cedia" badge and an Uninstall button. An extension host runs with the owner's full rights, outside cedia's sandbox, so nothing activates without that click. Webview-only extensions with a strict CSP are the default that cedia's skill steers to.
- **Prefer an artifact** (§3.6) when nothing needs to stay in the app: most of DeepSeek's demos (a stats page, a viewer, a poster) are Website or Dashboard artifacts.
- **Order:**
  - the switch (window side) now;
  - the daemon's `--creator on` (done with the pin to cedia 3a3e3e8, which carries the `creator` capability);
  - the extension install card and badge after Phase A, once VS Code is vendored and can install extensions.

  The cedia-side command that asks for an extension install is a change in the cedia repo.

## 4. State machines

### 4.1 Thread states (from cedia, unchanged)

```
queued → working → (done | failed | stopped | asking | interrupted)
```
- `asking`: run ended on a question; answer is next prompt
- Auto-archive: done + verified + no hunks → archived; PR-merge trigger,
  unsaved-changes guard, and ~30-day worktree retention per §3.7

### 4.2 Session states (from Claude Desktop)

```
starting → running → (completed | failed | cancelled)
```
- Remote Control: connected/disconnected
- SSH/WSL: connecting/connected/disconnected

### 4.3 Browser states

```
idle → loading → loaded → (error)
```
- Element selection: idle → inspecting → selected → attached
- Capture: idle → capturing → marked → attached

### 4.4 Block states (Tern-style)

```
closed → open → focused → (zoomed | parked | torn-off) → closed
```
- PiP: corner → dragged → flung → released → docked/stashed/expanded

### 4.5 Artifact states (daemon-owned; window renders)

```
draft → open → (edited | fixing | forked) → pinned → closed
```

- `draft`: candidate met §3.6 trigger; daemon record created, no versions yet.
- `open`: v1+ rendered beside the agent pane.
- `edited`: direct, Claude, or batch edit appended a version.
- `fixing`: "Try fixing" re-sent the error; stays until the next version lands
  (fix may fail).
- `forked`: earlier-message edit branched a separate line (`forked_from` set;
  original untouched). `build_on` is a fork plus the trust warning.
- `pinned`: kept in the Artifacts-equivalent list (daemon state, per project).
- Legacy/Cowork-live imports enter as read-only `open` and never leave it.
- Storage failures (over 20 MB, binary, shared) and capability-off keep the
  candidate in `draft` with an inline error (§8).

## 5. File formats / persistence

### 5.1 Settings

- `~/.cedia/settings.json` — single source of truth (cedia owns schema)
- `desktop` key — Cedian's keys (theme, font, keymap, layout, roots, etc.)
- VS Code settings: `settings.json` in VS Code userData (Cedian maps to cedia's desktop key)

### 5.2 Thread/session files (cedia, unchanged)

- `~/.cedia/projects/<slug>/threads/*.jsonl` — append-only
- `~/.cedia/sessions/<slug>/*.jsonl` — append-only
- `~/.cedia/snapshots/<worktree slug>/` — shadow git
- `~/.cedia/projects/<slug>/memory.jsonl` — append-only
- `~/.cedia/projects/<slug>/schedules.jsonl` — append-only

### 5.3 VS Code state

- `~/Library/Application Support/Cedian/` (macOS) — VS Code state db, settings, keybindings, extensions
- `<main worktree>/.cedian/worktrees/` — threads' worktrees (git-native, in-repo; see `daemon/crates/cedian_daemon/src/worktree.rs`); Branch prefix setting prepends branch names; `.worktreeinclude` copies gitignored files; per-project location override in Settings

### 5.4 Artifact records (daemon-owned)

- `<state dir>/artifacts/<project slug>/<artifact id>.json` — one file per
  artifact (`Artifact` in `cedian_artifact`): id, title, kind, versions,
  `forked_from`. Daemon writes atomically (temp file + rename, same as
  `desktop`-key writes); window reads via IPC (Phase B) and rebuilds
  from these files on restart. cedia's thread/session files stay append-only
  and are never written for artifacts.
- Content is text only (20 MB cap per artifact, §3.6); previews render from the
  worktree file or the stored version, never from a cloud URL.

### Composer drafts (daemon-owned)

- The daemon keeps unsent text and attachment paths in `<state dir>/composer-drafts/`,
  keyed by project folder and composer identity. Restored Agent editors retain their
  identity. Sending or clearing the composer removes its saved draft.

### 5.5 Desktop key (Cedian's)

```json
{
  "desktop": {
    "theme": "dark",
    "app_icon": "light",
    "font": { "ui": "Geist", "code": "Geist Mono" },
    "ui_font_size": 14,
    "code_font_size": 13,
    "density": "comfortable",
    "view_mode": "answers",
    "notifications": { "sound": true },
    "keymap": {},
    "layout": { /* per project */ },
    "layout_style": "tiles",
    "roots": { /* per project slug: string[] */ },
    "browser": { "keep_cookies": false },
    "editor": { "auto_save": true },
    "artifacts": { "enabled": true },
    "creator": { "enabled": false }
  }
}
```

## 6. Network protocols

### 6.1 cedia protocol (unchanged)

- `cedia --print=<text> --thread <id> --output-format stream-json --cwd <dir>` (`--print=` keeps a prompt starting with `-` from reading as a flag)
- `cedia threads --cwd <dir> send <id> -- <text>`
- `cedia threads archive|rename|delete`
- `cedia mcp list|add|remove|check`
- `cedia usage --json --since <range>`
- `cedia schedules due|fire|pause|resume`
- `cedia commit --thread <id> --json`
- `cedia pr --thread <id>`

### 6.2 Daemon IPC (Electron ↔ daemon)

- Unix socket: `daemon.sock` in Cedian's state dir (primary transport; daemon outlives window)
- Request/Notice protocol (cedian_wire) — structured agent events (user/text/thinking/tool_call/tool_result/receipt/session) sent from daemon to window
- Artifacts IPC deferred to Phase B: `Request::Artifacts` / `Notice::Artifacts`
  for the §5.4 record files (daemon owns, window renders); no wire change in v1
- Electron IPC: window-local only (renderer↔main); not used for daemon communication
- Tauri: not used

### 6.3 Browser (native view + CDP bridge; decided 2026-11-05)

- The Browser block is VS Code's own browser editor (`workbench/contrib/browserView`): a WebContentsView Electron draws in the block, laid out in the same frame as a resize. One per window: the Browser tool, Open Browser and Cmd+Shift+B reveal it, else open one. Cedian's tools sit on it (`vscode/contrib/cedian/electron-browser/`): the safety banner under the address, element select and Dev servers beside it, the console strip under the page. It replaced the daemon's headless Chromium and its screencast, which flickered and lagged on every resize (a frame round trip) and cost about ten times the CPU.
- The page lives in the window, an exception to "the daemon owns all state": the daemon keeps the project's allowlist and the runs, the window the live page. A run gets the browser only while a window holds the project's page (the same as Claude Desktop, whose agent reaches its own native view through the app).
- Agent: the daemon's CDP bridge (`cedian_daemon::native_browser`). While a window holds a native page (`Request::BrowserNative`) the project's runs get `--browser ws://127.0.0.1:<port>/devtools/page/<random id>`; each message is relayed to that window (`Notice::BrowserCdp*`, `Request::BrowserCdp`), which speaks to the page through `IBrowserViewCDPService` (`src/browser-panel/relay.ts`, page-level domains only: Page, Runtime, Log, Fetch, Input, DOM, Network, Emulation, Overlay, Accessibility). No debugging port is opened on the app.
- Element selection: Chromium's inspect mode on the page (`Overlay.setInspectMode`); the element (selector, text, HTML, styles, a picture) goes to the composer
- Screenshot via Page.captureScreenshot
- **Record preview** saves the latest visible localhost snapshot on the open thread in the daemon. Its card shows the local route, CSS viewport size, thread folder and recent console error count, with an expandable screenshot and actions to reopen the page or remove the capture. The capture records an observation and does not mark the run as verified. The snapshot stays on the desktop.
- Console: the page's console messages and errors in the strip under it (CDP `Runtime.consoleAPICalled`, `Runtime.exceptionThrown`, `Log.entryAdded`); an error or warning attaches to the composer
- Floating: the page floats over the window as a block (§3.3 PiP); while the block moves, or a menu, the palette or a notification covers it, a still picture of the page stands in for it, and the live page returns where the block rests. The live page leaves the floating block's two free resize edges and their shared corner available to the workbench
- A floating Browser block reopens at the project's saved corner and size with its last HTTP or HTTPS address. Addresses with embedded usernames or passwords are skipped. The daemon patches that project's layout fields in `desktop.layout` and preserves the other projects' layouts.
- The floating Browser captures its preview after the live page has settled. Dragging and resizing use that cached image and hide the native view immediately. Resize geometry updates at most once per animation frame and the final pointer position is saved when released.
- External sites: per-project allowlist only (localhost by default; owner adds each site); no classifier (§3.7). The person goes anywhere; the banner says whether the agent may use the page, with Allow and Remove. The agent keeps to the list through cedia's `--browser-sites` (its Fetch interception holds through the bridge)
- Dev servers from `.cedia/launch.json`, else `.claude/launch.json` (`Dev servers` menu; localhost needs no approval)
- Allowlist entries revocable in Settings

### 6.4 Remote (future)

- SSH sessions (Claude Desktop pattern)
- WSL (Windows)
- Remote Control (phone → desktop): taken now, see §6.5

### 6.5 Remote Control in a browser (decided 2026-11-04)

The agent pane in a phone's browser, so the owner can follow threads, answer their questions and send prompts while away from the Mac. The pane is plain DOM over `DaemonClient` and a line `Transport`, so the browser is one more window: no second UI and no second protocol.

- **Daemon** (`cedian_daemon/src/remote.rs`): on when `desktop.remote.port` is set. It listens on 127.0.0.1 only. `/ws` carries `cedian_wire` requests and notices, one JSON message per text frame, the same messages `daemon.sock` carries. Other paths are files of the web build (`node script/remote-web.mjs` emits the pane's own sources as ES modules with its CSS; the daemon reads `CEDIAN_REMOTE_WEB`, else the app's `Contents/Resources/remote-web`). `/config.json` lists `desktop.remote.projects`, the folders the page may show.
- **Reach**: `tailscale serve --bg <port>` keeps it inside the owner's tailnet with HTTPS. Nothing is exposed to the internet, and there is no cloud relay.
- **Auth**: a 32-byte token in the state dir's `remote-token` (0600). `cedian-daemon remote-url` prints the link, at this Mac's `*.ts.net` name when the Tailscale CLI answers (`tailscale status --json`), else at 127.0.0.1; `/?token=` sets it as an http-only, SameSite=Strict cookie. Every page and the socket need it. The socket and the push calls also need the page's own Origin (the request's Host, or the `*.ts.net` page when `tailscale serve` hands the request on): a cookie is sent to every port of 127.0.0.1, so a page on another port must not get a window.
- **Origin rules**: a Host, or a socket's Origin, that is not localhost or a `*.ts.net` name is refused (421). This blocks DNS rebinding and cross-site sockets. Pages carry a CSP of `default-src 'self'`.
- **Phone notifications** (`push.rs`, `web_push.rs`; owner chose Web Push only, 2026-11-04): the remote page is also the notification channel, with no other app. "Notify me" registers the page's service worker (`sw.js`) and subscribes with the daemon's VAPID key (state dir `vapid-key`, 0600), then posts the subscription to `POST /push/subscribe`, which needs the token cookie, this page's Origin and a JSON body, and takes only the browsers' own push services (Apple, Google, Mozilla, Microsoft). Subscriptions live in `push-subscriptions.json` (0600). Every 5 seconds the daemon checks the threads of `desktop.remote.projects`. A thread that comes to ask, fail, stop short or finish, and that no window has shown since, gets one notification on each subscribed browser: the thread's title, the project, and its question while it asks. Each is encrypted for that browser (RFC 8291 aes128gcm) and signed (RFC 8292 VAPID), so the push service cannot read it, and a tap opens the page at that thread. The first look after a start only notes what is there, so a restart repeats nothing. A 404 or 410 from the push service drops the subscription. Posting goes through `curl`; the crypto is RustCrypto (`p256`, `hkdf`, `aes-gcm`, `sha2`). iOS gives Web Push only to a page added to the Home Screen (16.4 and later); the page says so on an iPhone that has not. Desktop banners stay deferred (§9).
- **Scope**: a remote window can do what a desktop window can, since the token is the owner's. Features that need the workbench (the diff editor, terminals, the browser panel) are absent in the web build and its `PaneHost` says so.

## 7. Settings / keymap

### 7.1 Settings window (Cedian's own; VS Code settings UI disabled)

- Appearance: theme, app icon (light by default; dark or match the theme sets the Dock icon while Cedian runs), fonts, sizes, density, view mode, sound
- Bots, Models, Agent, Safety, MCP (cedia's keys, edited through schema): cedian never writes them itself. MCP goes through `cedia mcp`; the rest (roles, fallback, media, efforts, quota, planning, context, output style, sub-threads, handoff, LSP, jobs, prompt suggestions, memory, privacy, sandbox, allow/deny rules and unlocked guards) through `cedia settings set|unset` (`set_cedia`), which checks each value as a run reads it (capability `settings.edit`)
- Roots: per-project root paths (validate git repo, dedup); the primary root (first, whose slug keys the project) cannot be removed
- Worktrees: branch prefix, custom location (per project)
- Sessions: prompt-suggestion toggle, auto-archive after PR merge (default off)
- Browser: keep cookies, external sites allowlist (localhost by default; revocable)
- Editor: auto-save, format on save
- Keybindings: VS Code keybindings + Cedian additions
- Extensions: VS Code built-ins ship (git, debugger, LSP client, markdown, JSON, etc.); third-party via Open VSX. No Cedian-specific extensions; local extensions cedia writes for the owner are installed only from the creator-mode card (§3.10).
- Creator mode (shown with Models): `desktop.creator.enabled`, off by default (§3.10).
- About: dialog (Help → About) showing Cedian version, cedia rev/protocol hash, license, credits. (Version info from `cedia --version --json`.)

### 7.2 Keybindings (from Claude Desktop / VS Code)

| Shortcut | Action |
|----------|--------|
| `Cmd+0` | Project chat (the coordinator; phase C) |
| `Cmd+T` | Search threads and saved messages across open or registered projects (phase C; `Cmd+K` is the inline edit) |
| `Cmd+N` | New session |
| `Cmd+W` | Close session |
| `Ctrl+Tab` | Next/previous session |
| `Cmd+Shift+D` | Toggle diff pane |
| `Cmd+Shift+B` | Open the Browser (the native view; shows it if open) |
| `Cmd+Shift+S` | Select element in Browser |
| `Ctrl+`` ` | Toggle terminal |
| `Cmd+\` | Close focused pane |
| `Cmd+;` | Side chat |
| `Ctrl+O` | Cycle view modes |
| `Cmd+Shift+M` | Permission mode menu |
| `Cmd+Shift+I` | Model menu |
| `Cmd+Shift+E` | Effort menu |
| `Cmd+K` | Inline edit (text editor focused; decided 2026-10-28) |
| `Cmd+P` | Quick open file |
| `Cmd+F` | Find in thread |
| `Cmd+,` | Settings |
| `Cmd+.` | Stop |
| `Tab` / `→` | Accept prompt suggestion (empty composer only) |

**Conflict reconciliation (VS Code defaults vs Cedian):** Cedian wins on conflict (§9). VS Code shortcuts that Cedian overrides: `Cmd+K` only where a text editor has focus (inline edit; VS Code's Cmd+K chords keep working elsewhere, command palette on `Cmd+Shift+P`; owner 2026-10-28), `Cmd+W` (close block vs close editor — Cedian closes focused block), `Cmd+Shift+E` (VS Code explorer focus → Cedian effort menu; explorer via sidebar). VS Code shortcuts preserved where no conflict: `Cmd+P` (quick open), `Cmd+Shift+P` (command palette variants), `Cmd+F` (find). Full override table to be finalized during Phase B (keybindings.json generation).

## 8. Error behaviors

### 8.1 From Tern
- "Tern can't find your home folder."
- "This Tern's bundle names no identifier."
- "the network went away", "the connection timed out"
- "no picker is open", "the pane is already in that tab"
- "the browser block closed before its page opened"
- "journal is not UTF-8", "journal ends mid-character"

### 8.2 From Claude Desktop
- "Couldn't show the setup proposal" (version mismatch)
- "Claude hasn't responded" (restart Claude)
- Usage limit errors, credits required
- Lost contact with folder (Remote Control)
- Repository access errors (GitHub App)

### 8.3 Cedian-specific
- "cedia speaks protocol X, cedian was built on Y" (protocol mismatch)
- "this cedia does not manage MCP servers yet"
- "no thread X in this project"
- "not a git repository" (roots validation)
- "a thread is using this root" (root in use)
- "Archive anyway? This worktree has uncommitted changes" (archive guard; cancel keeps them)
- "Claude tools are off for this site" (per-site deny / admin block)

### 8.4 Display levels (VS Code fork)
- **Blocking / needs action** (protocol mismatch, not a git repo, root in use, version mismatch) → modal dialog (VS Code window.showErrorMessage, modal)
- **Transient** (network timeout, browser closed before page opened, lost contact) → VS Code notification (non-modal, auto-dismiss)
- **Inline** (stale hunk, agent error, unverified, artifact draft/fix/storage errors) → inline in block/agent pane
  - A run that ended in error (decided 2026-12-09): its receipt says what happened in one sentence from cedia's `failure` (cause and provider error code), offers at most one action (Open Models settings for auth, Open Safety settings for privacy, Choose another model for quota, rate limit, overload, context length and bad request; none where sending again is the fix), and keeps the provider's message under Details, cut to its words with any sentence holding a link dropped.
- Messages are English (§8.3); the UI is English throughout (owner, 2026-10-29). Thai text the person or the agent writes still renders and wraps natively (§9)

### 8.6 Artifact errors (recovered, local-mapped; English)

- "Artifacts are off — turn on Artifacts in Settings" (capability off;
  `desktop.artifacts.enabled` false).
- "Dashboards need Pro or a team plan" / "Motion needs Team" (plan gate;
  recorded for parity, not enforced single-owner).
- "Artifact storage is 20 MB per artifact" / "artifacts store text only"
  (quota/binary guard, `check_store`).
- "Shared storage is not available in cedian v1 (personal only)" (shared
  requested; confirmation step has no one to confirm to).
- "Legacy artifacts open read-only" (pre-2026-09-16 import; no new legacy).
- "Try fixing with Claude failed — see the error above" (fix attempt recorded
  as a `Fix` version; success not guaranteed).
- "Untrusted artifact — forked to a local copy, original untouched"
  (build-on trust warning).

### 8.5 Crash recovery (daemon)
- Daemon outlives window; quitting window never stops a thread.
- On daemon restart: reconcile live runs via `runs.json` (pid, thread, cwd, pre-run sessions); follow surviving cedia processes by tailing session logs; mark threads whose run is gone as `interrupted`.
- The desktop main process checks the daemon socket during launch and starts the daemon if none answers. Workbenches retry quickly during startup and back off to five seconds between attempts during a prolonged outage.
- Worktrees and shadow git persist on disk; review state rebuilds from cedia files.

## 9. Decisions (grilled 2026-10-26, rounds 1–5)

### Strategic
- **Pivot**: Fresh start on VS Code fork (Electron + TypeScript); reuse daemon + cedian_protocol + cedian_index + cedian_wire where possible; UI (GPUI) rewritten in TS. ARCHITECTURE.md (GPUI native) superseded.
- **Platform**: macOS 26 (Tahoe) only for v1 (Windows/Linux later); daemon uses macOS-specific APIs (caffeinate, launchd, Keychain, APFS clonefile). Assumes macOS 26+; Cua Spaces/locked-use features available only on this baseline.
- **Base**: VS Code latest stable (MIT). Pin latest stable; merge upstream rarely, only when needed (e.g. a security fix); owner decides each merge (2026-10-28). Blocks stay a layer over the workbench and CI counts upstream files Cedian patches, so a needed merge stays possible.
- **License**: Proprietary (Cursor-style) for Cedian-specific additions; VS Code portions retain MIT notice (LICENSE/NOTICE). Legal review before ship.
- **Extension system**: VS Code built-ins + Open VSX (not Microsoft Marketplace, ToS forbids non-Microsoft products). No Cedian-specific extensions. Local extensions cedia writes for the owner in creator mode (§3.10, 2026-11-04) are the owner's, installed one by one from a card; they are not a second plugin system.

### Agent / browser / tools
- **Agent integration**: Full Cursor-style (chat panel, composer, agent mode, rules, @mentions, MCP), plus inline edit (Cmd+K) and tab completion in v1 (2026-10-28), both through cedia commands (cedia is the only agent).
- **Who runs threads** (decided 2026-10-28): the cedian daemon starts queued threads and fires due schedules on a Mac where cedian runs; it holds a lock that `cedia daemon` checks and yields to, so no thread starts twice. `cedia daemon` (or cron) runs them only where cedian does not.
- **Models/effort**: coordinator (project chat) and threads may use different model+effort (Claude Projects pattern); defaults Opus/high for threads, lower for coordinator. Set per-project in desktop key.
- **Agent is the only agent**: cedia owns MCP; VS Code MCP client disabled (avoids duplicate tool surfaces; cedia permission/sandbox covers MCP tools).
- **Browser** (revised 2026-11-05): VS Code's native browser view in the window + the daemon's CDP bridge for the agent (§6.3); the daemon-owned headless Chromium and its screencast are gone. One page per window, shared by person + agent. cedia owns site policy; Cedian adds per-project allowlist (desktop.browser), localhost by default; no classifier.
- **Debugger**: Full DAP (VS Code-level).
- **Computer use**: later (macOS 26 Accessibility / Cua Spaces / Cua Driver, research preview). Core implementation must be Cedian-owned and MIT-clean; only MIT-compatible dependencies allowed.
- **Remote access**: later (protocol ready, client later).
- **SSH/WSL**: later.

### UI / blocks
- **Blocks**: Tern-style (drag/zoom/park/PiP/named layouts) implemented by forking VS Code workbench layout engine in TS; native DOM + CSS (no React). Full parity in v1 (accept timeline risk). Tern-level polish achievable via CSS transforms + rAF.
- **Block rendering tech**: native DOM + CSS (no React) — smaller bundle, full control.
- **State ownership**: daemon owns cedia state (threads, worktrees, browser, roots, block layouts, project tabs); VS Code owns editor buffers/tabs, terminal sessions, git UI, keybindings, extensions. VS Code settings UI disabled; Cedian settings window writes ~/.cedia/settings.json (desktop key); VS Code settings.json is generated read-only.
- **Module ownership** (Rust crate ↔ TS dir; decided 2026-10-26, pre-fork):

  | Area | Rust (daemon owns state/logic) | TypeScript (window renders) |
  |------|-------------------------------|------------------------------|
  | Agent runs | `cedian_daemon` (runs, worktrees, git ops) + `cedian_agent` (stream fold, Phase B) | `src/agent-pane/`, `src/composer/` |
  | Protocol | `cedian_protocol` (cedia schema types), `cedian_wire` (socket framing) | generated TS types from wire (Phase B) |
  | Index/search | `cedian_index` (threads/sessions/memory reads) | `src/agent-pane/thread-list.ts`, `src/agent-pane/project-chat.ts` (sidebar, project chat) |
  | Review | `cedian_review` (hunks vs first snapshot) | diff UI via VS Code diff editor |
  | Artifacts | `cedian_artifact` (trigger, kind, versions, 20 MB store) + daemon record files (§5.4) | `src/artifacts/` (kinds, policy gating, pane render) |
  | Layout | block trees in `desktop.layout` (daemon persists) | `src/blocks/` (drag/zoom/park/PiP) |
  | Browser | `cedian_daemon` (CDP bridge to the window's page, `native_browser`) | VS Code's native view + `src/browser-panel/` (relay, page reader, sites) |
  | Settings | `cedian_daemon` (atomic `desktop`-key writes) | `src/settings/` (settings window) |

  Rule of thumb: if the window can be killed and rebuilt from it, it lives in
  the daemon; if it is pixels and interaction, it lives in `src/`. cedia's
  thread/session files stay append-only and cedia's to write.
- **Settings mapping**: inject VS Code-required settings (font, size, theme) from cedia desktop key via ConfigurationService.
- **Theme**: VS Code color theme (JSON) generated from Warm & Lime tokens + CSS custom properties (--cedian-*) for block UI. The light theme uses white editor and chat surfaces and a solid neutral `#F7F7F7` frame and primary sidebar, with lime for accents. In dark, full lime is only for text, strokes and focus rings; a filled accent (a primary button, a badge) is `accent.fill`, the lime mixed into black at 30%, with lime text on it, after Synara (owner, 2026-12-03). The palette's and a menu's selected row take the neutral `sel`.
- **Glass (owner, 2026-11-05, the workbench mockup)**: on macOS the dark theme draws the main window's frame and primary side bar as one sheet of the system's vibrancy (`vibrancy: 'sidebar'`, patch 0018), with the frame colour at 68% over it. Editor, terminal and diff stay solid. Editor tabs have no rule and the open tab is a raised pill; Monaco's scroll shadow becomes a 12px gradient fade under the header (a layer, never a mask). The Command Palette and context menus are VS Code's frosted glass at 72%, corners 14/8 and 12/7, the selected row the accent at 16%. Off with Reduce Transparency or a high contrast theme. Scroll cost measured by `test/smoke/glass.mjs`. The Agent transcript and its scrollable content use a compact scrollbar with a transparent track. Forced colors uses the system scrollbar. The transcript and composer share a reading width, and the composer keeps a visible focus border.
- **Multi-repo workspace UI**: roots section in settings (draft ready).
- **Project tabs (owner, 2026-12-01)**: `desktop.projects` stores the project roots in their display order. The + opens a folder or adds a repo to the active project's `desktop.roots`. Tabs share a preferred width of 152 px and shrink to 112 px before the strip scrolls horizontally. The add button stays outside the scrollable area and the close affordance keeps its space when hidden. On a project switch, the destination workbench adopts the visible tab strip's horizontal offset before entering the native window. Pressing a project tab keeps its geometry fixed. Arrow keys, Home, and End move focus through the tabs. Enter or Space activates the focused tab. On macOS, the initial empty workspace and local project tabs share one native window. The startup picker lists saved projects with none selected and prepares just the first saved project when the picker is focused, visible and idle. The normal expiry for an unselected prewarm still applies. Once a project is selected, the detached picker closes if it holds only startup surfaces and has no unsaved work, terminal or debug session. Keyboard focus moved with the tab strip's navigation keys can also prepare the focused project. Each project owns one Electron workbench view and a container for its Browser blocks. Only the selected project's container is visible and can receive input. First visits can load a workbench while the previous project remains visible. A selected project lifts its curtain as soon as its layout is ready, without waiting for the startup fade. On startup the shared window uses the saved theme background while the last active local project connects its workbench. A saved layout can show its restored main Editor area, including a Chat in that area, while the rest of the workbench is still covered. New or unconfigured layouts and Editor groups with an active Browser use the full workbench reveal. The full reveal comes once the editors are restored and the window's places are set, without waiting for the side views, extensions or the agent pane, which fill in after it; a profile whose blocks were never placed waits for the Restored phase (2026-12-03). Once that workbench can receive input, the other local project workbenches restore one at a time in the background. Selecting a pending tab starts its restore immediately and gives its foreground reveal priority before starting another queued workbench. Resting the pointer on another project's tab for 120 ms, or pressing it, starts that project's workbench loading behind the visible one: a pending restore starts, and a project without a workbench gets one. The click still decides when it is shown. A workbench a hover opened closes again after 20 s without a click, so a pointer passing by leaves nothing loaded (2026-12-03). A workbench hidden behind other tabs for 10 minutes with no unsaved file, no Terminal and no debug session closes to give its memory back (parked); its tab stays, and a hover or click loads it again like a first visit. The selected project is never parked, even with the app hidden (patch 0033, `common/park.ts`, 2026-12-03). The main process keeps the hidden-since time (set when a tab goes behind another, cleared when it is shown) and decides; the workbench only offers when it has nothing to lose, because a hidden workbench's page still reports itself visible (audit 2026-12-03). Each Cedian build keeps its V8 code cache in its own folder (`CachedData/<VS Code commit>-cedian-<version>-<build date>`), and another build's folder is removed once it is a day old. Every build shares VS Code's commit, and a stale entry left by another build at the same app path made each window compile the workbench from scratch, adding about 200 ms to every first visit and launch (measured 2026-12-03). Pending workbenches keep their persisted workspace and editor backup registrations if the app quits before they load. The renderer logs click-to-ready after the focused workbench has painted without the loading curtain. Per-project workbench identity preserves unsaved editor buffers, Terminal sessions, the extension host, open thread, and chat draft across switches. Closing the shared window keeps the selected workbench visible and only reveals a background workbench if its custom dialog needs input. The host waits for every project to approve before it applies discard decisions, shuts down terminals or removes workbenches. Cancel preserves the live workbenches. An explicit Save remains saved. Closing a tab runs the normal VS Code close handlers while its workbench is visible for confirmation. An approved close selects a neighbor before disposing of that project's workbench. A veto keeps the tab and restores the previous selection. The daemon remains the source of project settings and thread state. The native smoke checks both native window count and the visible frame, retained state, first-visit and warm latency, and process-tree RSS across four projects (`test/smoke/project-switch.mjs`).
- **Projects from the agent (owner, 2026-11-19)**: a run gets cedia's `add_project` (`--desktop on`, capabilities `desktop.projects` and `threads.carry`), so the agent can ask to add a folder as a project, make it first (`git init`), and carry the chat over to it. The call writes nothing: like `ask_user` it ends the run with a question, whose `request` the thread file keeps. The thread's card lists what Allow changes, with the agent's reason, and offers Allow and Deny only; the project chat's card sends the person to the thread. Allow sends `Request::AllowProject { cwd, thread }`: the daemon reads the request again from the thread file (never from the window), checks the folder again (absolute, not `/`, home, cedia's folder or a temporary one), makes it when asked, adds it to `desktop.projects`, and then either runs `cedia threads carry` (the old thread archived, a `stopped` one in the new project with a recap; `Notice::Carried`, and the window shows that project) or answers the thread with what it did. Deny is the answer `Deny`. `cedian_daemon/src/project_request.rs`, `src/agent-pane/cards.ts`.
- **Keyboard shortcuts**: layer Cedian on top of VS Code defaults; Cedian wins on conflict; user overrides via desktop.keymap. Shortcuts match the key pressed, not the character the input source types (`keyboard.dispatch: keyCode`), so Cmd+, Cmd+. Cmd+; work with the Thai layout on (audit 2026-12-03).
- **Side chat (Cmd+;)**: floating agent block (PiP) using cedia fork; discarded on close.
- **Workbench navigation**: Cedian: Switch Project is available from the command palette and the project strip's + menu. It shows the current project first, then saved projects in native recent-folder order, and matches their names and paths. Open Folder uses the same folder dialog as the project strip. Status updates keep existing Threads buttons and repair focus if a button moves to another section. The project strip, Threads, and title actions share control spacing and a visible keyboard focus ring.
- **Primary sidebar resize**: Drag its divider toward the edge to hide the sidebar. Pull the divider back during the same drag to show it again. Release while hidden to keep it hidden through window resizes. Drag inward from the collapsed divider or press Cmd+B to restore the sidebar at its previous width, subject to available space.
- **Saved conversation search**: Cmd+T still matches the current project's thread titles, states and tasks. At two characters it also searches saved user messages and answers across registered projects on the local daemon. Message results show the thread, project path and a snippet. Picking a result switches to its project in the same native window and reveals the matching block, including an earlier answer in collapsed work. The search skips tool output, internal thinking and routing, and discarded runs. It cancels stale queries and tells the user when its scan hits a limit.
- **Reading the transcript**: When the reader scrolls away from the latest message, Jump to latest returns to the end and resumes following new output. The button sits above the composer and returns keyboard focus to the transcript when it disappears.
- **Float Thread**: the floating header holds the thread picker, status and window controls in one row. Its composer starts at one line and grows with the draft up to five lines. The floating pane opens at the same reading paragraph when a thread was scrolled up, including when its text wraps differently. A thread floated from the bottom continues following new output.
- **Compact workbench**: A single Agent editor gets a readable width when the main window narrows, giving up space in the auxiliary pane first and Threads second. The panes are sized once when a compact layout starts: the window narrows to 1040 px or less, or a diff opens beside the chat or closes (`common/compactLayout.ts`). After that the dividers own the widths, so a divider the person dragged survives later window resizes; a resize within the compact range used to undo it (audit 2026-12-09). A diff opened beside the chat takes Explorer's width down to its minimum and leaves Threads at its width; the chat keeps about 300 px (280 px at 1000 px wide, with the diff at 270 px, Explorer at 176 px). Previous/Next Change stay on a diff group of 220 px or more. Agent status keeps its text and Threads titles can wrap to two lines, with the state below the title in a narrow sidebar.
- **Review from an answer**: When a thread has file changes, the summary immediately after the conversation shows the file count and opens the native diff alongside the Agent with Review changes. Individual text files open directly and binary files are named in the summary. The latest-turn Undo and Redo stay separate. Answers with no changes retain the compact No changes disclosure.
- **Compact diff tabs**: A narrow editor group showing a diff keeps room for file tabs and their native close buttons. Previous and Next Change stay on its toolbar while the group is 220 px or wider; the other editor and layout commands share the native overflow menu until the group has enough width for the full toolbar (2026-12-09). The active tab stays visible as the toolbar changes size.
- **Workbench status and actions**: Threads use quiet completed indicators and label waiting, failed, interrupted, queued, and working states. A successful run with no changes or checks can show a single summary with expandable run details. Terminal session actions are visually grouped apart from view tabs and panel actions, using the native toolbar and its overflow menu.
- **View modes**: chip in agent block header (answers / +thinking / all tools); default from desktop.view_mode.
- **Thai text**: browser native (Chromium ICU line breaking + CSS font fallback); no ICU4X/Intl.Segmenter needed.

### Protocol / infra
- **IPC**: Unix socket (daemon.sock) primary; structured agent events from daemon to window; Electron IPC window-local only; Tauri not used.
- **Agent stream parsing**: daemon (Rust, cedian_agent) folds stream-json → structured events; window renders. Matches Claude Desktop split (main/daemon manages agent, renderer renders).
- **Update mechanism**: v1 no separate auto-update; app update via VS Code updater (signed/notarized); daemon + cedia bundled in app bundle. Auto-update daemon deferred.
- **Performance budgets** (decided 2026-10-28: measure first): Phase A measures stock VS Code 1.143.1 on the owner's Mac (cold start, keystroke, idle memory, scroll); each Cedian budget is then "no worse than stock VS Code", and scroll 10k blocks @60fps. The GPUI-era numbers (cold start ≤500ms, keystroke ≤50ms, idle ≤300MB) are history, not gates. Measured with HID events + pixel polling.
- **Migration**: none (owner-only); settings compatible by construction (~/.cedia/settings.json, desktop key).

### License / IP policy
- **Cedian-specific code**: proprietary (Cursor-style), unless explicitly marked MIT-compatible.
- **Third-party code** (decided 2026-10-28): any permissive license (MIT, BSD, Apache-2.0, ISC, Zlib and the like), as cedia does. No GPL, AGPL, LGPL-only, MPL, FSL/BSL/SSPL or proprietary code. Apache-2.0 code keeps its NOTICE. One exception (owner, 2026-10-28): VS Code's `jschardet` (LGPL-2.1+), unmodified and its own module, with its notice in THIRD_PARTY_NOTICES.md; legal review rechecks it before ship.
- **Computer-use core**: written in-house for Cedian; may use macOS public APIs only. External permissive code may be used as reference or dependency, with attribution.
- **Dependency policy**: every dependency must pass the license scan in CI (`script/license-scan.py`); permissive passes without a separate approval.
- **Attribution**: maintain `THIRD_PARTY_NOTICES.md` and preserve upstream license files.
- **No copying proprietary internals**: implement behavior from public docs/APIs, not from closed-source products.

### Accessibility / errors / roadmap
- **Accessibility**: VS Code baseline + Cedian-specific (VoiceOver labels for blocks, Thai line-height ≥1.6, focus ring 2px accent, Reduce Motion stops animation).
- **Error behaviors**: 3 levels — blocking → modal dialog; transient → VS Code notification; inline → block/agent pane. English messages (§8.3).
- **Browser safety**: cedia owns site policy + Cedian per-project allowlist; no separate classifier.
- **Roadmap**: §11 holds the phases (0–D) and their exit gates (decided 2026-10-28); ARCHITECTURE.md is history only.
- **CI/testing**: 3 layers — Rust cargo test (replay fixtures, layout fit), TS vitest (block logic, settings), Playwright E2E smoke. No model calls in CI.
- **Telemetry**: all disabled; crash logs local (~/Library/Logs/Cedian).
- **Name**: Cedian
- **License**: proprietary (see License above)

## 10. Evidence sources

- `/Applications/Tern.app`, `/Applications/Claude.app` and `/Applications/Cursor.app` → notes kept outside this repo (the project's private folder, `research/clone-specs/`)
- `https://code.claude.com/docs/en/claude-projects` → `docs/specs/PROJECTS_SPEC.md`
- `https://code.claude.com/docs/en/desktop-changelog` → REA findings (§3.7)
- `https://cursor.com/changelog` → REA findings (§3.7, §12 G4/G11: Agent SDK, canvases, Origin, remote-control, Rollouts/Security Review)
- `https://support.claude.com/en/articles/9517075-what-are-projects` → REA findings
- `https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them` → REA findings (§3.6; public docs only)
- Academy: `creating-with-artifacts`, `intro-to-artifacts`,
  `build-custom-artifacts-with-claude`, `debate-practice-with-feedback` → kind
  mapping + custom-artifact contract (§3.6.2–3.6.4; public docs only)
- `https://cursor.com/docs/release-notes` → REA findings
- `https://tern.build/changelog` → REA findings
- PandaCode docs (browser.md) → REA findings
- Synara README → REA findings
- `https://github.com/stablyai/orca` (MIT) public docs → §3.8 (ideas only, no code)

---

## 11. Roadmap (phases 0–D with exit gates; decided 2026-10-28)

This section is the roadmap; `docs/ARCHITECTURE.md` keeps the GPUI-era phases as history only. Every exit gate is a test or a command that reruns. cedia's pin (`script/pin-cedia`) moves to cedia's main at the start of every phase, with one protocol schema in the repo.

| Phase | cedian | cedia (blocks the phase) | Exit gate |
| --- | --- | --- | --- |
| 0 Settle | Spec conflicts closed (Q1–Q12 + review, 2026-10-28); roadmap here; stray draft text removed | SPEC: workspace key, daemon lock, repo name; leaked-source references removed and audited | No open conflict between the two specs; `docs/READINESS.md` updated |
| A Window | Vendor VS Code 1.143.1 per `docs/VENDORING.md` steps 1–4; bump cedia pin, one schema, TS types generated from it; daemon folds stream-json in `cedian_agent` and sends structured events over `cedian_wire`; agent pane replays cedia's fixtures; measure stock VS Code budgets (§9) | — | Cedian.app opens on macOS 26 and renders a fixture; `cargo test --workspace`, vitest and the Playwright smoke green; license scan green; budgets recorded |
| B One live thread | Daemon IPC over `daemon.sock` (prompt, send, stop, reconcile, worktree, keep-awake); composer (queue, Send now, `@`, `/`, images); review via VS Code diff editor + `cedian_review`; receipt card with Commit / open PR (`cedia commit`, `cedia pr`); settings window (atomic `desktop` writes, generated read-only VS Code settings, Models/MCP/Roots); Warm & Lime theme + `--cedian-*`, Thai line-height ≥1.6, keybinding layer; view modes, context meter, thread details; permission picker (cedia's four modes); ask card, todo checklist; inline edit (Cmd+K) as a diff in the editor; worktree setup from `.cedia/launch.json` (`worktree.setup`, thread starts after it unless the policy says at once; `worktree.archive` before removal), created in the background with progress and Retry, `.worktreeinclude` copied with `clonefile(2)`; receipt card "Fix in this thread" on a failed commit hook; `desktop.keepAwake` always / working / off (§3.8) | Daemon lock that `cedia daemon` yields to; images on `threads send` and `threads fork`; inline-edit command (selection + instruction → diff) | Delegate a task into a worktree, quit and reopen with the thread intact, review and accept; kill the daemon and the thread rebuilds from cedia's files |
| C Parallel | Project chat (⌘0) + coordinator cards; sidebar groups by state; badges (tab, sidebar, Dock); roots per project (primary root fixed); browser (native view + daemon CDP bridge, element select, allowlist, Dev servers); blocks at full Tern parity (split, drag, zoom, park, PiP, tear-off, fan, stash, named layouts in `desktop.layout`); artifacts IPC; side chat; schedules; usage page; archive lifecycle; MCP card; thread card shows the in-progress `todo` step (else the last assistant line) and Mark unread; schedule precheck (non-zero exit skips the run, Run now bypasses it, history shows the skip) in the daemon; element select attaches computed styles and the source-map `file:line` (§3.8) | Multi-repo: `--thread` runs in the thread's root, memory and schedules keyed by the primary root's slug, extra read-only roots; `Artifact` tool + `enableArtifact`; write to project files | Three threads at once across two repos from one project chat; memory measured; scroll 10k blocks @60fps |
| D Media, depth | Images and video in threads; line comments on diffs (anchored by hunk context so they follow edits, open/resolved after the next run, unresolved ones sent as one batch; §3.8); `/code-review` card; git pane; pop-out panes; Help → Check for updates; tab completion (ghost text) with a measured latency budget; §13 gates (a11y, Thai, 3 error levels, telemetry off, legal review) | Completion command (fill-in-the-middle on a fast cheap model); prompt images route, video frames | The agent fixes a bug shown in a screen recording |
| Later | Remote, SSH/WSL, computer use (`COMPUTER_USE_SPEC.md`), auto-update | | |

Biggest risk: blocks at full Tern parity make Phase C the longest phase. Upstream merges are rare (§9), so the fork's drift cost is low, but blocks stay a layer over the workbench so a needed merge stays possible.

Cedian-specific setup carried from the earlier list: rename to "Cedian" and strip Copilot/Cursor AI features; Open VSX; VS Code settings UI and MCP client disabled; Roots UI in Cedian Settings (`src/settings/settings-view.ts`); multi-repo per `docs/specs/PROJECTS_SPEC.md`; MIT notice for VS Code portions before ship.

---

## 12. Gap analysis vs Claude Desktop / Cursor / Tern (2026-10-26; G3/G12 resolved + §3.7 code-tab deltas 2026-10-27)

Reviewed against the Claude Desktop, Cursor and Tern notes (kept outside this repo) and `docs/specs/PROJECTS_SPEC.md`. Dispositions: **Include** (add to spec), **Defer** (phase later), **Exclude** (intentionally not replicated).

### Parity summary (at a glance)

| Area | Claude Desktop | Cursor | Cedian | Notes |
|------|----------------|--------|--------|-------|
| Editor (the fork's VS Code editor, LSP, debug, git) | via web (Code tab) | full VS Code | VS Code fork | ✅ parity |
| Terminal | integrated | xterm.js | xterm.js | ✅ |
| Chat panel | yes | yes | yes | ✅ |
| Composer (prompt+attachments) | yes | yes | yes | ✅ |
| Agent mode (multi-file) | yes (cloud) | yes | cedia agent mode | ✅ |
| Inline edit (Cmd+K) | ? | yes | VS Code inline edit + cedia | ✅ |
| Rules | CLAUDE.md | .cursorrules | AGENTS.md | ✅ |
| @mentions | yes | yes | composer @-mention | ✅ |
| MCP | cloud connectors | yes | cedia mcp (local) | ⚠️ local only (by design) |
| Background agents | cloud | cloud | local background tasks | ⚠️ local only (by design) |
| Tab completion | no | yes (proprietary) | v1 via cedia completion (G4) | ✅ planned (Phase D) |
| Browser (in-app, native) | yes (+ Claude in Chrome) | ? | native view + CDP bridge | ✅ (shared page) |
| Element selection | yes | ? | CDP DOM.inspect | ✅ |
| Diff view | yes | unified/split | VS Code diff + shadow git | ✅ |
| PR monitoring | yes | yes | daemon + gh CLI | ✅ |
| Multi-repo / projects | yes (cloud) | single repo | roots + coordinator | ✅ (local) |
| Blocks / canvas | no | no | Tern-style (unique) | ✅ unique |
| PiP / tear-off | no | no | yes (unique) | ✅ unique |
| Named layouts | no | workspace layouts | yes (unique) | ✅ unique |
| Theme (Warm & Lime) | Claude theme | VS Code themes | Warm & Lime | ✅ unique |
| Thai text | ? | ? | Chromium native | ✅ |
| Performance budgets | not published | not published | explicit gates | ✅ better |
| Accessibility | baseline | baseline | baseline + Cedian | ✅ better |
| Testing/CI | unknown | unknown | 3 layers explicit | ✅ better |
| Telemetry | yes (Anthropic) | yes (Cursor) | disabled | ✅ (privacy) |
| Auto-update | yes | yes | deferred v1 | ⚠️ gap |
| Remote Control (phone) | yes | no | later | ⚠️ deferred |
| Computer use | yes | no | later (macOS 26) | ⚠️ deferred |
| Artifacts (rendered inline) | yes | no | local block + editor/preview (§3.6) | ✅ local (10 diffs) |
| Quick window / launcher | yes | command palette | ⌘K palette | ⚠️ partial |
| Buddy window | yes | no | excluded | ⚠️ excluded |
| Cowork / team | yes | no | excluded | ⚠️ by design |
| Cloud sessions | yes | yes (cloud) | excluded (deferred) | ⚠️ deferred |
| Inline completion | no | yes | v1 (G4) | ✅ planned |
| Bug finder | no | yes | deferred (G11) | ⚠️ deferred |
| Settings model | app config | VS Code settings | cedia desktop key | ✅ (single source) |
| Keybindings | VS Code | VS Code | layer on top | ✅ |
| Extension system | N/A (web) | VS Code marketplace | Open VSX + builtins | ✅ (compliant) |
| Debugger (DAP) | ? | yes | full DAP | ✅ |
| Git | ? | yes | daemon git | ✅ |
| Viewers (images/PDF/CSV/notebooks) | yes | yes | VS Code viewers | ✅ |
| Prompt suggestions | gray text, Tab accept | ? | composer Tab-accept + toggle | ✅ |
| Permission modes | Manual/Accept/Plan/Auto/Bypass | ? | cedia's four modes; review after the run | ⚠️ no ask-per-edit (by design) |
| Preview servers | yes (launch.json, auto-verify) | ? | daemon + Dev servers menu | ✅ |
| External site approvals | Allow once/Always/Deny | ? | per-project allowlist, no classifier | ⚠️ allowlist only (by design) |
| Diff comments | yes | ? | line comments + Cmd+Enter submit-all | ✅ |
| Code review card | yes | yes | walk-through + apply fixes | ✅ |
| Session details cards | Context/Env/Changes | ? | Context/Environment/Changes | ✅ |
| Context commands | /context | ? | /context + /compact + auto-compact | ✅ |
| File pane semantics | autosave, Override/Discard | ? | same + Open in…/copy paths | ✅ |
| Side chat semantics | reads context, unsaved | ? | /btw, read-only, discarded | ✅ |
| Archive lifecycle | PR-merge trigger, guard, retention | ? | same (30-day worktree) | ✅ |
| Worktree settings | prefix, location | ? | prefix + include + location | ✅ |

### Include (added/clarified)
- **G1. Single-owner, local-first scope** — stated explicitly in §1 Vision (no multi-user/team/cloud/mobile). Already intended; now explicit.
- **G2. Model/effort separate for coordinator vs threads** — added to §9 (Claude Projects pattern).
- **G3. Artifacts (rendered code/docs inline in chat)** — DONE 2026-10-27 (§3.6):
  daemon-owned records (`cedian_artifact` + §5.4 files), artifact block beside
  the agent pane (editor + Chromium preview), local exports, personal-only
  20 MB text store. Cloud/shared/publish paths excluded by design (§3.6.3).

### Defer (phase later)
- **G4. Inline AI completion / tab completion (ghost text)** (Cursor) — moved into v1 (owner, 2026-10-28): Phase D, through a cedia completion command (fill-in-the-middle on a fast cheap model), with a latency budget set from measurement. Inline edit (Cmd+K) lands in Phase B, also through cedia.
- **G5. Quick window / global launcher + find in page** (Claude) — ⌘K palette covers v1; global hotkey launcher and browser-pane find-in-page deferred.
- **G6. Project overview surface** (Claude Projects: Landing/Idle/Resolved + Library/PRs/Scheduled) — sidebar + background tasks cover most; add "Landing" badge for PR-in-flight later.
- **G7. Lock/unlock thread** (Tern) — defer.
- **G8. Screen capture for agent (desktop, not just browser page)** (Tern/PandaCode) — covered by computer use (later).
- **G9. Canvas/board block** (Tern) — freeform notes block; defer to Phase C/D.
- **G10. Custom CSS / theming beyond tokens** (Tern) — defer.
- **G11. Bug finder + Security Review + Rollouts** (Cursor) — covered by code review (`/code-review` card: walk-through, apply fixes) + PR review + PR monitoring (auto-fix/merge); dedicated security-only review (severity/attack-path/dismiss-once/team rules) and deploy-health monitoring (per-env verdicts, revert PR) deferred. Origin marketplace apps are out (no Cedian-specific extensions).
- **G12. Artifacts rendering details** — RESOLVED 2026-10-27 (§3.6): REA from
  the public artifacts article; rules in `cedian_artifact` + `src/artifacts/`
  with tests; cloud/shared/publish/connect-apps/use-Claude deferred or
  excluded per §3.6.3.
- **G13. Cloud execution + remote surfaces** (cloud sessions while laptop closed incl. multi-repo/cloud-environment scale, SSH incl. port-forward, WSL, Remote Control/phone incl. iOS + keep-awake) — defer to post-v1 "remote execution" phase; local-first for v1 (daemon keep-awake covers local). Protocol ready. Exception, decided by the owner 2026-11-04: Remote Control from a phone's browser is taken now as §6.5, served by the daemon on the owner's tailnet; cloud execution, SSH, WSL and a native mobile app stay deferred.
- **G14. Cloud connectors** (claude.ai connectors) — defer; local MCP (cedia mcp) covers v1.

### Exclude (intentionally not replicated)
- Cowork / team collaboration, Claude Tag (Slack), multi-user sharing, trusted devices — owner-only is a core principle (AGENTS.md).
- Mobile app — desktop product; mobile would be a separate client talking to daemon (Remote Control pattern), not part of cedian.
- Tab completion internals (Cursor proprietary) — cannot replicate; model-based completion deferred (G4).
- Buddy window — low value; ⌘K palette covers.
- Heavy-work worker as separate process — Electron workers suffice if needed.
- Orca's mobile companion, Linear/Jira, multi-account OAuth usage, other agents' transcripts, agent hibernation — see §3.8 "Not taken".

### Already covered (no gap)
- Artifacts viewers (images, PDF, CSV, notebooks) and markdown preview now fold
  into §3.6 (artifact blocks); cloud/shared/publish paths stay excluded.
- Code-tab behaviors (§3.7): suggestions, permission matrix, preview servers +
  auto-verify, per-site approvals, diff comments + review card, session cards,
  /context + /compact, file-pane semantics, side-chat discard, archive
  lifecycle, worktree settings, computer-use tiers.
- Quick window partially via ⌘K command palette.
- Find in page via VS Code find.
- Memory (per project) via Memory block (read; write via cedia memory add).
- Connectors via local MCP (cedia mcp).
- Remote Control / computer use / SSH/WSL → "later" (protocol ready).
- Multi-cursor, snippets, Emmet, minimap, status bar → VS Code provides.
- Notebook viewer, Mermaid, CSV/JSON export → VS Code viewers.

---

## 13. Quality gates (v1 "done" criteria)

Consolidated checklist; details in referenced sections.

- [ ] **Performance** (§9): no worse than stock VS Code 1.143.1 on cold start, keystroke and idle memory (measured in Phase A); scroll 10k blocks @60fps. Measured with HID events + pixel polling on Mac.
- [x] **Accessibility** (§9, §4): VS Code baseline + VoiceOver labels for blocks, Thai line-height ≥1.6, focus ring 2px accent, Reduce Motion stops animation. (better-a11y review.)
- [x] **Thai text** (§9): Chromium native line breaking + CSS font fallback; no mid-word wrap; verified with Thai fixtures.
- [ ] **Error behaviors** (§8): 3 levels (modal/notification/inline) mapped; English messages; no unhandled errors.
- [ ] **Notifications** (§9): badges (project tab, sidebar, Dock) + optional sound; no banners (deferred).
- [ ] **Testing/CI** (§9, §11): Rust cargo test (replay fixtures, layout fit), TS vitest (block logic, settings), Playwright E2E smoke. No model calls in CI. All green.
- [x] **Telemetry** (§9): all disabled; crash logs local only (~/Library/Logs/Cedian).
- [ ] **License** (§9): VS Code MIT notice in LICENSE/NOTICE; legal review before ship; permissive-only dependency scan; Apache-2.0 NOTICEs kept; THIRD_PARTY_NOTICES updated.
- [ ] **Settings** (§5, §9): single source ~/.cedia/settings.json; VS Code settings UI disabled; Cedian settings window writes desktop key atomically.
- [ ] **Blocks** (§9, §11): full Tern parity (split/drag/zoom/park/PiP/tear-off/named layouts/overview/fold) working at 720–1440px, both themes, no leak.
- [ ] **Browser** (§9): native view + CDP bridge; element selection + capture; per-project allowlist; safety banner.
- [ ] **Multi-repo** (§3.5, §11): roots add/remove/validate; one thread per root; coordinator cards; auto-archive.
- [ ] **Code-tab behaviors** (§3.7): suggestions accept/toggle, cedia's four permission modes, preview servers + auto-verify, site allowlist, diff comments + review card, session cards, file-pane save semantics, /context + compact, side-chat discard, archive lifecycle, worktree settings. Unit-test pure rules; E2E smoke covers panes.
- [ ] **Artifacts** (§3.6, §4.5, §5.4, §8.6): `cargo test -p cedian_artifact` +
  `vitest src/artifacts` green; 15/16-line bar, plan table, 20 MB text-only,
  fork/build-on isolation, local exports (no Google/MP4), 10 differences listed
  and true.
- [x] **Roadmap exit gate** (§11 phases 0–D): Phase D exit — "agent fixes a bug shown in a screen recording" (`test/smoke/gate-d.mjs`, ok on the owner's Mac 2026-10-29; `docs/READINESS.md`).

---

## 14. Computer-Use Research Preview (macOS 26)

Detail lives in `docs/specs/COMPUTER_USE_SPEC.md` (split out 2026-10-26).
Driver (decided 2026-12-03, `docs/specs/COMPUTER_USE_PLAN.md`): Cua's MIT `cua-driver`, pinned
and built from source with Synara's MIT native patch (`computer/`, `script/computer/build-driver`),
embedded at `Cedian.app/Contents/MacOS/cua-driver` and spawned by Cedian over a socket, so the
macOS grants belong to Cedian (open: the window's main process, as Synara does, or the launchd
daemon, which macOS would list as its own entry `cedian-daemon`). Local builds sign with a stable local identity so grants survive
rebuilds (`docs/specs/COMPUTER_USE_PERMISSIONS.md`). cedia's computer tools are built separately.
Summary: cedia owns tool calls and reasoning; the daemon executes macOS
Accessibility actions (`list_apps`, `get_app_state`, `click`, `type_text`,
`press_key`, `scroll`, `screenshot`, `wait`); the UI shows permission status,
approvals, and audit history. Per-app tiers: browsers view-only,
terminals/IDEs click-only, everything else full control, with a denied-apps
list and unhide-on-finish toggle. Research preview, out of scope for v1.
