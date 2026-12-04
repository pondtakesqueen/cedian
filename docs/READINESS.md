# Cedian readiness checklist (pre-fork)

## Done
- [x] Daemon builds (`cargo build -p cedian_daemon`)
- [x] Rust tests pass (`cargo test --workspace`)
- [x] TypeScript compiles (`npm run lint`)
- [x] Test runner passes with no tests (`npm test`)
- [x] `.DS_Store` clutter removed
- [x] `src/` skeleton created
- [x] docs index added
- [x] third-party notices baseline added
- [x] CI workflow added
- [x] macOS 26 baseline documented
- [x] computer-use research preview spec added
- [x] MIT-only license policy documented
- [x] Zed/GPUI deps removed from daemon (`util::shell_env` → in-house
  `shell_env.rs`, workspace deps trimmed, `[patch.crates-io]` dropped;
  the daemon links no GPL code)
- [x] License scan in CI (`script/license-scan.py`)
- [x] Conflict sweep 2026-10-26 (8 fixed): spec §5.3 worktree path → in-repo
  `.cedian/worktrees` (matches code); `script/pin-cedia` dest → `daemon/`;
  `script/themes/cedian.py` refuses Zed-era write (Phase B retarget);
  THIRD_PARTY drop "(when added)"; LICENSE/NOTICE identity + VS Code
  timing fixed; spec §6 CLI matches `--print=`/`--` reality; CI pins
  toolchain 1.98.1; `daemon/LICENSE` symlink so workspace license-file
  resolves

## Before VS Code fork
- [x] Confirm VS Code version to fork (`1.143.1`, latest stable 2026-10-26;
  see `docs/VENDORING.md`)
- [x] Document vendoring steps (`docs/VENDORING.md`)
- [x] Decide module ownership between Rust daemon and TS UI (table in
  `docs/CEDIAN_SPEC.md` §9)
- [x] Review `cedian_wire` module boundaries (clean: types + framing + paths
  only; review 2026-10-26 found no changes needed)
- [x] Decide whether to split computer-use spec into its own file (yes:
  `docs/specs/COMPUTER_USE_SPEC.md`, §14 is now a pointer)

## Phase 0 (spec settle, 2026-10-28)
- [x] Owner decisions Q1–Q12 + review applied to `docs/CEDIAN_SPEC.md`:
  cedia's four permission modes; cedian daemon runs threads under a lock
  `cedia daemon` yields to; permissive licenses; full Tern parity in v1;
  primary root's slug keys a multi-repo project; browser allowlist only
  (localhost by default); Cedian settings window; roadmap in §11; budgets
  measured against stock VS Code; `.cedia/launch.json` first; cedia pin
  bumped each phase; upstream merges rare; tab completion + inline edit in v1
- [x] Stray `EOF`/`echo done` lines removed from two spec drafts

## Phase A go/no-go (2026-10-28)
- [x] Phase 0 merged (cedian #1, #2; cedia-code #150, #151); history kept
- [x] cedia pin bumped to cedia main be2a523 (protocol 19b13053b4771393);
  `docs/protocol/` copy dropped, the pinned schema is the only one
- [x] App icon PR (#3) merged before vendoring step 2
- [x] Structured agent events on the wire: the daemon folds cedia's lines
  with `cedian_agent` and sends `Notice::Blocks` (blocks from an index on);
  `Notice::Line` is gone
- [x] Agent pane (`src/agent-pane/`) replays cedia's fixtures from the
  blocks the fold records (`cedian_agent/tests/replay/*.blocks.json`)
- [x] Exit gate on the owner's Mac (macOS 26.6.2, arm64, 2026-10-28):
  Cedian.app built from `script/vscode/prepare` + `build-mac`; smoke drew
  `edit-and-check` with a verified receipt and no AI chat
  (`docs/budgets/phase-a-smoke.png`); `cargo test --workspace` 106 passed,
  vitest 30/30; budgets recorded (`docs/budgets/`): cold start 1581 ms
  stock vs 1544 ms Cedian, idle memory 1754 MB vs 1324 MB, keystroke 16.6 ms
  both (one frame: Playwright cannot resolve it; the HID + pixel harness is
  still to build)
- [x] App license scan: BlueOak-1.0.0 (tar, minipass, chownr, yallist,
  lru-cache) and CC-BY-4.0 (@vscode/codicons) accepted as permissive;
  `jschardet` (LGPL-2.1+) allowed by name as the owner's exception

## Phase B (one live thread, started 2026-10-28)
- [x] cedia's Phase B commands (cedia-code #153): `desktop.lock`, images on
  `threads send` and `threads fork`, `cedia inline-edit`; pin moved to that
  branch's head 39560d1 (protocol ff8c83a6b208152c), to move to cedia main
  once #153 merges
- [x] Daemon holds `~/.cedia/desktop.lock` while it serves (`cedia daemon`
  yields); `Request::Send` and a running thread's `Prompt` carry images;
  `Request::Fork` keeps the forked run's images unless the window names
  others; `Request::InlineEdit` answers `Notice::InlineEdit`
- [x] Window wire types generated from the Rust types
  (`cedian_wire/wire.schema.json` → `src/protocol/wire.ts`)
- [x] Window modules in `src/`, tested with vitest + happy-dom: daemon
  client (queue while down, watches re-sent on reconnect), composer (queue,
  Send now, `@`, `/`, images), live pane (view modes, context ring, ask card,
  todo, review hunks, Commit / open PR, cedia's four permission modes, model
  and effort chips, worktree), settings window (appearance, models, MCP,
  roots, editor, keys), Warm & Lime + `--cedian-*`, keybinding layer, inline
  edit
- [x] VS Code glue (`vscode/contrib/cedian`): main-process `cedianDaemon`
  channel (starts the daemon when none answers), live Agent view, review in
  the (multi-)diff editor, Cedian Settings editor, Cmd+K inline edit as a
  diff with รับ / ไม่เอา, `desktop` as VS Code defaults; type-checks with
  VS Code's `src/tsconfig.json` (0 errors)
- [x] Exit gate on the owner's Mac (macOS 26.6.2, arm64, 2026-10-28, at
  28e296d): `build-mac` 236 s; `npm run smoke` ok (daemon reached, four
  permission modes, accent on); `test/smoke/gate-b.mjs --model
  openrouter/claude-haiku-5-5` ok in 25 s: a worktree run, quit and reopen
  with the thread intact, review and accept, daemon killed and a new one
  rebuilt the thread and its review
- [x] cedia pin moved to cedia main 1b97cd5 (cedia-code #153 merged)
- [x] Phase B gaps closed after the gate (cedian #9, #10, checked on the
  Mac): a reopened thread's model and permission chips, pasted images,
  live `desktop.keymap`, and the window handing over from a daemon of
  another build

## Phase C (Parallel)
- [x] cedia pin moved to cedia main 8cb0358 at the start of the phase
  (cedia-code #158: multi-repo workspaces; schema unchanged)
- [x] Multi-repo, cedia side: `CEDIA_ROOTS` keys every root by the primary
  root's slug, `open_thread` takes a root of the workspace, a `--thread`
  run goes on in its root, the other roots are named read-only
- [x] Multi-repo, cedian side: the daemon passes `CEDIA_ROOTS` from
  `desktop.roots` (cedian #11)
- [x] Project chat, first pass (⌘0, the thread picker's first entry): the
  chat's first message starts the project's coordinator thread
  (`--profile coordinator`, in the project itself); the chat shows a card
  per thread it opened (state, todo progress and step, its question with
  answers as buttons, เปิด)
- [x] An archived thread keeps its card in the chat, last, as เก็บแล้ว (the
  daemon's auto-archive was already in place); thread search on ⌘T, a quick
  pick over the chat and every thread, archived last
- [x] Threads the coordinator opens run on the chat's model (the opener's
  writer model, cedian #12; checked on the Mac: 2 threads queued → done)
- [x] `@<thread> text` in the chat goes straight to that thread (its next
  run, or queued while it works); `@` at the start offers the coordinator's
  threads by title. Opened threads' worktrees are named from their titles
- [x] PR watch (owner, 2026-10-28): the daemon follows each thread's PR
  through `gh`; CI red, new review comments or a conflict become the
  thread's next run; PR chip on the header, the card and the search; a
  merged PR archives the thread (ARCHITECTURE, Phase C). Checked on the
  Mac with a real PR 2026-10-29: the daemon pushes the fix run's commits;
  CI going green is unchecked (the scratch repo's Actions would not
  start, a billing limit). Per-thread หยุดเฝ้า built 2026-10-29
- [x] Exit gate on the owner's Mac (macOS 26.6.2, arm64, 2026-10-29, at
  4505b92): `node test/smoke/gate-c.mjs <Cedian.app> --model
  openrouter/claude-haiku-5-5` ok. The coordinator opened three threads,
  one in the primary repo and two in the second root; all three worked at
  once, each in a worktree of its own repo, and each committed its change.
  Memory over 12 samples: the window peaked at 1164 MB (median 626), the
  daemon with its cedia runs at 1555 MB (median 744), 2181 MB together.
  Scrolling 10k blocks (36,665 nodes) in the live pane: median frame
  16.7 ms, p95 16.8 ms, worst 18.6 ms, none over 25 ms; drawn in 209 ms.
  The gate found and 77c4037 fixed a thread opened in another root never
  starting
- [x] The gate offline (2026-12-03): `--faux` runs it on cedia's scripted
  model in a cedia home of its own (`test/smoke/gate-c-faux.mjs`), free and
  with no network. Alone, `node test/smoke/gate-c-faux.mjs <cedian-daemon>
  [cedia]` drives the daemon without a window, on Linux too: three threads
  at once across two repos, each committed in its own worktree, in 4.7 s
- [x] The agent pane keeps what it drew (`ItemsView`, 2026-10-29): a notice
  on a 10k-block thread drew all of it again (209 ms on the owner's Mac,
  1.0 s in headless Chromium on Linux); now only the items that changed
  are drawn, 31 ms in that Chromium, measured by `test/smoke/scroll.mjs`
  (`updateMs`). An opened tool list stays open across notices

## Phase D (Media, depth, started 2026-10-29)
- [x] Pin moved to cedia main a5da949 (protocol 39028f3719326bb7); the
  only schema change is `plugin` as a command source
- [x] Pin moved to cedia main 44ad1ba (protocol ff69b523e6156d26,
  2026-10-30, cedia-code #199 merged: `--browser-sites`). The new `retry`
  session event is folded with the others' ids
- [x] Pin moved to cedia main 3a3e3e8 (protocol 981569e06135cba8,
  2026-11-04, cedia-code #219 merged: the `creator` capability). The new
  `satisfaction` thread event is indexed like `rate` and not shown; `usage`
  gained `toolErrors` and `toolErrorBaselines`
- [x] Pin moved to cedia main 20d9970 (protocol d5c91c2d4f0b25b7,
  2026-11-04): an evidence check gained `ms` and `tail`; the replay fixtures
  were re-recorded. Each launch on the owner's Mac warned of a mismatch until
  its cedia matched the pin
- [x] cedia: completion command (fill-in-the-middle on a fast cheap model):
  `cedia complete --file --at <line:col> [--stdin] --json` (cedia #180, merged
  2026-10-29, pinned at main b140712), on `roles.complete`, default the code model
- [x] cedia: prompt images route to a model that reads images; video frames
  (cedia-code #171: a video on `--image` or `read` comes as up to 8 frames
  where the screen changes; a run with images on a text-only model runs on
  `--media`, default Haiku 5.5). Pin at cedia main d609d53 (protocol
  094b076845b55b39), where #171 merged
- [x] Images and video in threads: the composer takes a video (picker,
  paste, drop) once cedia says `video`; the agent pane counts its frames
  as images. A pasted video checked on the Mac by gate-d
- [x] §3.9 `Notice::Text` (2026-10-29): a streaming block that only grew goes
  out as its new characters. `node test/smoke/scroll.mjs` streams 250 deltas
  onto a 10k-block thread in headless Chromium on Linux: 21 KB on the wire
  instead of 734 KB. Drawn per delta, median 5 ms, p95 14 ms either way:
  appending a text node to the drawn answer instead of drawing it again was
  tried and measured no faster (p95 9 ms to 14 ms over two runs each), so the
  pane draws the grown block as before
- [x] §3.9 credit flow control (2026-10-29, `cedian_daemon::flow`): the
  pane acks each blocks or text notice once its frame is painted; from a
  window's first ack of a thread, the daemon keeps at most 2 undrawn and
  merges the rest per view (appends to one block join, anything else resends
  from the first block touched), sent as one notice on the next ack. Tested
  against the fake cedia with a held run; not yet timed in the app
- [x] §3.9 `CEDIAN_WIRE_RECORD=<file>` on the daemon (2026-10-29): every
  request and notice of every window, one JSON line each with the client and
  its time, 0600. The daemon sees both directions, so the window records
  nothing itself. `node test/smoke/replay.mjs <file>` plays one window's
  notices into the pane at their times in Chromium and times the frames; on
  a synthetic 3k-block thread streaming 250 deltas at 50 a second: median
  frame 16.7 ms, 2 frames over 25 ms (the first draw)
- [x] Line comments on diffs; `/code-review` card (built 2026-10-29, tried in
  the app on the owner's Mac 2026-11-06 at 8c6c259: comments, Send all, Walk
  through, Dismiss/Restore and Fix this one work): a `+` beside the line under the pointer in a review diff
  opens a comment box (Enter adds, Cmd+Enter adds and sends all); the
  comments wait in the daemon (`Request::Comments`, kept per thread under its
  state dir) and show under their lines and on the pane's card, and go to the
  thread as one message (`SendComments`: queued while it runs, else a run
  under its last permission). `/code-review` runs `cedia review --thread
  --json` (capability `code-review`); the card groups the findings by file,
  Walk through opens each open one at its line, and each has Fix this one and
  Dismiss, in the card and under its line in the diff; Fix all sends the
  open ones. Tested in vitest and against the fake cedia. Comments follow
  their code (§3.8 Annotate AI Diff, built 2026-10-30): each is anchored by
  its line's text and three lines either side (`anchor.rs`), and the daemon
  finds it again after every run of the thread and before each send. Send all
  sends the unsent and still-open ones as one batch and marks them sent; when
  the run ends each sent one is Resolved (collapsed, Reopen) if the run
  changed its line or a line next to it, else Still open, which the next
  batch carries again and says so
- [x] Git pane (built 2026-10-29; Source Control and the Git card tried on
  the owner's Mac against local remotes, and against GitHub 2026-11-06:
  commit, push and pull): VS Code's own
  Source Control follows the agent pane's open thread: `git.openRepository`
  on its worktree (else the project), then focused and pinned in the SCM
  view (`vscode/contrib/cedian/browser/sourceControl.ts`), so Changes,
  Commit, Pull, Push and the graph are the thread's; `git.detectWorktrees`
  lists every thread's worktree beside the project. In the thread, as the
  prototype draws it: a `⑂ <branch>` chip in the composer opens the Git
  card (`fix-login → origin/main · ahead 2 · behind 1`, uncommitted and
  unpushed counts, Pull and Push, Source Control), read and run by the
  daemon with hooks off (`Request::Git`, `Request::GitAction`,
  `cedian_daemon::git_state`). Pull autostashes and aborts a rebase that
  conflicts; opening the card fetches, off the window's reader thread with
  a 120 s limit and no credential prompt
- [ ] Review, merge and issues in Cedian (built 2026-10-29, tried in the app
  2026-11-06: description, comments, Reply, Resolve, Checks, Fix in thread and
  Issues work; the block missing after Open PR on a pushed branch is fixed;
  Merge tried 2026-12-04 with `node test/smoke/merge-app.mjs <Cedian.app> <scratch repo>`:
  Commit, Open PR, Merge (squash, branch deleted) in about 14 s on GitHub; the thread
  stayed open after Merge because the watch had missed the PR opened from the receipt.
  Opening a PR from the receipt or viewing an open PR in its block starts the watch.
  Settings → Agent enables auto-archive after PR merge or close (off by default).
  A linked worktree with uncommitted changes stays open.
  Each action runs through the person's own `gh`. The PR block under a thread's receipt (`pr-block.ts`,
  `cedian_daemon::pr_view`, one GraphQL read): description, comments and
  line-comment threads with their hunk (Reply, Resolve, Fix in thread,
  Apply suggestion in thread), Approve and Request changes on someone
  else's PR, + Reviewer, Checks with a failed run's log and Fix in thread,
  Commits, Files (the diff), and Merge with its blockers, method, Update
  branch, Ready for review and Merge when ready. `/prs` lists the
  repository's PRs (To review, Yours, All open); Review in a thread checks
  one out in a new worktree and reviews it read-only, and the PR watch never
  acts on someone else's PR. `/issues` (`issues.ts`,
  `cedian_daemon::issues`): search, Open / Closed / Assigned to me, an issue
  with labels, assignees, milestone, the PRs that close it and this
  project's thread on one, Comment, Close as completed or not planned,
  Reopen, New issue, and Start a thread, which fills a new thread's message
  asking its PR to say "Fixes #N"
- [x] Pop-out panes; Help → Check for updates (built 2026-10-30; tried in
  the app on the owner's Mac: pop-out by the owner, 2026-11-04; Check for
  Updates through Playwright's Electron driver on main 958b12b, where Help
  lists "Check for Updates..." and the dialog says "No Cedian release yet",
  "You have 0.1.0", as the repository has no release).
  Pop-out: ⧉ in the agent pane's header, the Agent view's title bar or
  `Cedian: Open Thread in New Window` moves the open thread into an agent
  pane of its own window (an editor, `agentEditor.ts`, in VS Code's
  auxiliary window, compact), and the side pane goes on with a new thread;
  a thread already out brings its window forward, and a restart reopens the
  window on the thread it showed last. Reviews from a popped-out pane open
  in the main window. The review card's New window (and `Cedian: Open Review
  in New Window`) opens the thread's diff in a window of its own. The panes
  share the window's one daemon connection through `ThreadShare`
  (`src/daemon-client/thread-share.ts`): `close` reaches the daemon only
  once no pane has the thread open. Check for updates: Help → Check for
  Updates... asks GitHub's latest release of pondtakesqueen/cedian only
  when picked, compares it with Cedian's own version (package.json's,
  written into product.json as `cedianVersion` by `script/vscode/prepare`)
  and says up to date, no release yet, or offers Download (the release page;
  auto-update stays deferred)
- [x] Browser pane, the first block (built 2026-10-30 in the cloud, tried in
  the app on the owner's Mac 2026-11-04 with #44–#46; Phase C's browser row,
  spec §3.3, §6.3). The project's
  tabs in the daemon's Chromium, screencast into a Browser editor
  (`Cedian: Open Browser`, or the globe on the Agent view's title bar), so it
  splits, drags and pops out like any editor; `src/blocks/block.ts` is the
  shape later blocks take. Tabs are the daemon's (`Request::Browser` with a
  tab action; every window gets `Notice::Browser`), and a run drives the
  active one. Address bar (localhost on http, a host on https, never a
  search), back, forward, reload, a 390 px phone width, Dev servers from
  `.cedia/launch.json` else `.claude/launch.json` (a terminal runs it, the
  block opens its URL once it answers), the console with error and warning
  counts and Attach, and the element picker: the next click picks instead of
  clicking and puts the element's selector, text, box, computed styles and
  markup in the composer with its picture (no source-map `file:line` yet).
  The allowlist is `desktop.browser_sites` (project slug → hosts), shown in
  the block and in Settings → Browser, where a site is added or removed; the
  daemon passes it to each run as cedia's `--browser-sites` (cedia-code
  #199, capability `browser.sites`), so the agent opens localhost and
  those sites only. Chromium's DevTools port takes WebSockets from the
  window's origin only (`--remote-allow-origins=vscode-file://vscode-app`).
  Checked: `cargo test --workspace` (tabs and the run's flags against a real
  Chromium), `vitest src/browser-panel` (the page session against a real
  Chromium), and `node test/smoke/browser.mjs` (15 checks: the real daemon
  and its Chromium, the block in a page of Playwright's Chromium); the
  contribution typechecks against VS Code 1.143.1 with TypeScript 6. Still
  to do: capture-and-draw. Tern's float, stash and zoom over the block are
  the block layer's (below)
- [ ] Block layer, Tern's PiP over any block (built 2026-11-04 in the cloud,
  tried in the app 2026-11-06: float, corners, stash, expand, dock in both
  themes and Reduce Motion work; a stashed Browser's page over the Explorer is
  fixed, to check again; Float Thread did nothing with the agent pane as an
  editor, fixed 2026-12-03 (the editor's pane had no float), to check again; spec §3.3, §4.4, §5.5). `src/blocks/layer.ts`
  floats a `Block` over the main window's editor area (so the side pane's
  composer stays clear): it rests in a corner, drags by its
  header and settles in the nearest corner or flings on (a pause before
  letting go is a drop), stashes against a side with a tab that brings it
  back, expands to fill the window and shrinks back, docks back into the
  editor area, and closes; two in one corner stack; arrow keys on the header
  step corners; Reduce Motion stops the glide. The Browser block floats from
  the ⧉ in its bar or `Cedian: Float Browser` (`Cedian: Dock Browser` puts it
  back). Where it rests is `desktop.layout` (project slug → `pip`), written
  through `set_desktop` and floated again in a new window. Checked: `vitest
  src/blocks` (31) and `node test/smoke/blocks.mjs` (12 checks: the layer in
  a page of Playwright's Chromium, dragged and flung with the mouse); the
  contribution typechecks against VS Code 1.143.1 with TypeScript 6. A floating
  block resizes by the edges toward the window's middle and their corner
  (or Shift+arrows on the header), its corner staying put, and the size is
  kept. A thread floats too: ◳ in the agent pane's header (or `Cedian: Float
  Thread`) floats the open thread in an agent pane of its own, top right, and
  the side pane goes on to a new thread; the thread is kept with where it
  floats, and Dock opens it as an agent editor. `node test/smoke/blocks.mjs`
  has 14 checks with resize, tried in the app on the Mac (#47, #48). Side
  chat: ⌘; (or `/btw <question>` in the composer, or `Cedian: Side Chat`)
  asks the daemon for a copy of the open thread as it stands (`cedia threads
  fork <id> end --side`) and floats it bottom left as a side chat block: no
  thread picker, pop-out, float or dock, every run read-only, and the thread
  lists leave it out. Closing it (×, or ⌘; from inside it) has the daemon stop
  and delete it, and a window that goes takes its side chats with it. Checked:
  `cargo test` (side chat tests in `tests/daemon.rs`), `vitest` (pane, layer,
  floating). Fan: ⌃⌥↑ (`Cedian: Fan Floating Blocks`) fans every floating
  block out across the middle as a card at its own shape (stashed ones too),
  scaled alike, side by side or overlapping when many, the outer ones tilted;
  a click on a card (or Enter on its header) brings it back to its corner out
  of a stash, in front and focused; Escape, a click beside the cards or ⌃⌥↑
  again folds them; where they rest does not change. Checked: `vitest
  src/blocks` and `node test/smoke/blocks.mjs` (17 checks with the fan).
  Tear-off: ↗ in a floating block's header, or letting it go outside the
  window, closes it here and opens it as an editor in a window of its own
  where it was (or under the pointer), at its size (`auxiliary.bounds`): the
  Browser block, or an agent editor on the thread it showed. A side chat
  stays. Checked: `vitest src/blocks`. Named layouts: a project keeps its
  arrangements by name in `desktop.layout` (slug → `layouts`, `current`),
  each the editor area's split (`EditorGroupLayout`) and the blocks floating
  over it; Focus, Code, Preview and Review until it saves its own.
  `Cedian: Switch Layout` (⌘⌥0) lists them with their keys and the current
  one, and saves or deletes one; ⌘⌥1–9 switch to the first nine; switching
  splits the editors as saved, closes what floats that the layout does not
  list and floats what it does where it rests. Checked: `vitest
  src/blocks/layouts.test.ts`. Tried on the Mac 2026-12-04 (main efe2d74, both
  themes) with `node test/smoke/blocks-app.mjs <Cedian.app> --shots <dir>`: 28 checks
  through the keys and buttons (⌘; and `/btw` open a read-only side chat that answers,
  stays out of the thread list and is deleted on close; ⌃⌥↑ fans, Escape and a click
  fold; ↗ and a drag out of the window tear off into a window showing the thread;
  ⌘⌥0 lists the layouts, Save Layout As writes `desktop.layout`, ⌘⌥1–9 switch). It
  found the workbench's grid scrolled 4 px by a floating block, every part left a
  little higher for good (fixed: the grid's split views are held at 0). The old app's
  `desktop.layout.blocks` is not read; more blocks than the Browser and a thread
- [x] Tab completion (ghost text) with a measured latency budget (built
  2026-10-29, tried in the app on the owner's Mac): an inline-completions
  provider for project files asks the daemon's `complete` 250 ms after typing
  stops, not mid-word; a newer ask stops the cedia answering the one before;
  Tab takes the ghost text; Settings → Editor → Tab completion turns it off
  (`editor.inlineSuggest.enabled`) and, while on, keeps the suggest list from
  opening over ghost text already shown
  (`editor.inlineSuggest.suppressSuggestions`); with the list open and part of
  the word typed, cedia is asked at the end of its pick and the ghost text
  goes on from it; right after `.` the list wins (its pick is only its first
  item) Budget, on the
  default `anthropic/claude-haiku-5-5`: `cedia complete` p95 under 2.5 s and
  no errors over 6 spots × 10 (measured at 5b34421: p50 1309 ms, p95 2159 ms,
  0/60 errors, about $0.00006 a call); pause to ghost text p50 1.8 s in the
  app. Ghost text showed, Tab took it, typing on cleared it and the toggle
  turned it off; the suggest list hiding it and a doubled `}` are fixed
  since and still to be tried again. One process for every ask (2026-12-03): when cedia lists
  `complete.serve`, the daemon keeps one `cedia complete --serve` per cedia and project roots
  (`complete_serve.rs`), started on the first ask and stopped after 10 idle minutes, and a
  stale ask is cancelled by a line instead of a kill; the editor waits 150 ms, not 250. On
  faux in the cloud, ask to answer through the daemon went from 69–103 ms to 6–7 ms
  (`node test/smoke/complete-serve.mjs <cedian-daemon> <cedia>`); the model's part is still
  to be measured on the Mac (`bun evals/complete-bench.ts` in cedia). Pin at cedia main bd405db (protocol
  f7bbaec7d3032cbc, `complete.serve`; cedia-code#263 merged)
- [ ] §13 gates: a11y, Thai, 3 error levels, telemetry off, legal review
  (2026-10-29, on the owner's Mac at cedian 9d14508 + the offline fix,
  cedia main b140712):
  - [x] Telemetry: `node test/smoke/offline.mjs <Cedian.app>` launches with
    VS Code's own telemetry and update defaults, edits a file and idles 90 s:
    no outside connection from the app, its daemon or cedia (lsof over the
    tree; nettop agrees). Crash reports stay in `~/Library/Logs/Cedian`
    (patch 0004; crashpad runs with that database, nothing uploaded)
  - [x] Thai: `node test/smoke/thai.mjs`, 16 cases at 4 pane widths, no
    mid-word break, line height 1.6; the editor moves by Thai words
    (`editor.wordSegmenterLocales`) and wraps prose with the browser's
    breaker
  - [x] Accessibility: each pane item is a labelled group ("You", "cedia",
    "2 tool calls, 1 failed", "Run ended: unverified 1"), read from
    Chromium's accessibility tree in the app; 2px accent focus ring and
    Reduce Motion in the pane and settings. VoiceOver itself not driven
  - [ ] Errors: the three levels are mapped (a modal when cedia can't run or
    speaks another protocol; errors inline in their own thread or the
    settings window; notifications for a review that can't open); no
    unhandled rejections in the window, no unwrap on client input in the
    daemon. The archive guard: `/archive` on a thread whose worktree has
    uncommitted changes asks "Archive anyway?" (cancel keeps them), and
    auto-archive leaves such a thread alone. Settings keeps a root a thread
    still works in ("A thread is using this root: <title>. Archive it
    first"). The review card says which hunks were changed since the agent
    wrote them ("1 changed since", "Changed since" on the file). The Browser
    block (2026-10-30, checked in the cloud by `test/smoke/browser.mjs`, not
    yet in the app): "Claude tools are off for this site: <host>" in the
    block on a site not on the project's list, with Allow; the browser's
    transient errors ("the network went away", "the connection timed out",
    "the browser block closed before its page opened") as notifications; a
    page that does not load, or a browser that does not start, inline in the
    block with Try again
  - [ ] License: `python3 script/license-scan.py --app <Cedian.app>` passes
    (309 packages, no copyleft beyond the allowed jschardet); NOTICE ships
    in the app as `licenses/Cedian-NOTICE.txt` beside VS Code's LICENSE.txt
    and ThirdPartyNotices.txt. Legal review needs a person
- [x] Exit gate on the owner's Mac (2026-10-29, at 8057d79, cedia d609d53):
  `node test/smoke/gate-d.mjs <Cedian.app> --model
  openrouter/claude-haiku-5-5` ok. A page whose counter showed 2 with 3
  items listed was filmed (MP4, 5.5 s) and pasted into the composer with
  "the recording shows a bug; fix it". The writer, on Haiku 5.5, was shown
  5 frames (0:00.0, 0:01.0, 0:02.5, 0:04.0, 0:05.5) and changed basket.js
  so the counter reads the list's length; after two adds the page shows 2
  with 2 listed. In the live pane: scroll 10k blocks median 16.7 ms, p95
  18.5 ms, none over 25 ms; a 250-delta stream drawn median 11 ms, p95
  16.8 ms, 21 KB on the wire. The first run fixed the bug too, but the
  gate looked for frames under the original file name (a pasted video is
  saved under a UUID name); 8057d79 fixed the gate. playwright-core wanted
  Chromium 1248, so the run used the cached 1228 through `CEDIAN_CHROMIUM`
- [ ] cedia follow-up from the gate: the writer's `read` of the video was
  cut off ("not run: the plan arrived before this call ran") and never
  retried, and its answer then said the read tool rejects video files

## Packaged app smoke

- The `macos-smoke` CI job builds the packaged app from the pinned VS Code source
  and runs `node test/smoke/packaged-offline.mjs <Cedian.app>`. It uses the daemon's
  recorded cedia fixture and a localhost page to check launch, reopening a thread
  at the same paragraph, and saving and removing a Browser Preview.

## Known gaps

- 6 permissive-but-non-MIT transitive deps (typify ×4 build-only, foldhash
  ×2) are accepted under the permissive policy (spec §9, 2026-10-28); keep
  their attribution in THIRD_PARTY_NOTICES.md
