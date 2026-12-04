# Mac audit of the untried features, 2026-12-04

Scope: the features built but not yet tried on the owner's Mac (side chat, fan, tear-off, named
layouts, Merge in the PR block), typing latency, and two reports nobody had reproduced (the
side bar shrinking by itself, ⌘P slow in a big repository). Built app: main `efe2d74`
(macOS 26.6.2, arm64). Every run drives the real app through Playwright's Electron driver on
cedia's faux model, so it costs nothing and reruns after any change. Merge runs against the
owner's scratch repository `cedian-pr-watch-test`.

## Findings, worst first

1. **The workbench's grid scrolled 4 px and stayed there** (fixed here). After blocks floated,
   closed and a layout switched, every part sat 4 px higher with a 4 px gap over the status bar:
   the side bar's top cut off, which reads as the side bar shrinking. Cause: the browser
   scrolled the grid's `split-view-container` to show part of a floating block (focus or a
   click on its ×). VS Code holds its main container at 0 but not the grid's split views.
   Fix: `blockLayer.ts` holds those split views at 0. Evidence: `blocks-app.mjs` check "the
   workbench's parts never moved", with `scrolled: div.split-view-container:4,0` before the
   fix. This is the best lead for the owner's "side bar shrinks by itself" report; it was not
   seen on the owner's own profile.
2. **A merge from the PR block never archived the thread** (fixed here). READINESS and
   ARCHITECTURE say a merged PR archives the thread, but the watch only follows a branch's PR
   when a run ends, and drops it when there is none yet. A PR opened from the receipt is opened
   after the run ended, so it was never followed, and a merge from the block was never seen.
   Fix: the block's read follows an open PR it finds (`saw_pr`), and a merge from the block
   archives at once (`archive_merged`, which now skips an archived thread so the watch's later
   look does not archive twice). Test: `merging_the_thread_s_pr_from_its_block_archives_the_thread`
   (fails before the fix).
3. **An agent in a worktree thread cannot `git add` or `git commit` with cedia's sandbox on**
   (cedia PR). A worktree's index and HEAD live in the main repository's
   `.git/worktrees/<name>`, and its commits in the main `.git`, all outside what the sandbox lets
   bash write: `fatal: Unable to create .../index.lock: Operation not permitted`. In a checkout of
   its own the agent commits fine. Every Cedian thread with "New worktree" ticked hits this.
   Fix (cedia `sandbox.ts`): in a linked worktree, also allow its own git dir and the common
   dir's `objects`, `refs`, `logs` and `packed-refs`; config, hooks and `config.worktree` stay
   denied (checked end to end on the Mac: the commit lands, the three protected writes fail).
   Needs the owner's review: it is `src/core/safety`.
4. **Open PR pushed a branch with no commits, then failed** (cedia PR). With the thread's change
   not committed yet, Open it pushed the bare branch and `gh pr create` failed with "could not
   find any commits", leaving an empty branch on GitHub. Fix: `cedia pr --check` says
   "<branch> has no commits past main yet: commit the changes first" and pushes nothing.
5. **After Commit and Merge the receipt still offers Undo, Accept and Reject** (not fixed). The
   review card keeps "1 to review" for a change that is committed and merged; Reject there would
   change the worktree under a merged PR. It also keeps the thread from auto-archiving when its
   receipt is unverified. Worth a follow-up: a merged PR closes the review.
6. **A new side chat shows "Stopped"** (not fixed, small). The copy of a finished thread opens
   with a grey Stopped badge until its first answer; "Done" or no badge would read right.
7. **The title bar's layout chip says "Focus" before any layout was picked** (not fixed, small).
   With no current layout it names the first starter, though what floats may not match it.

## What works, as tried

- Side chat: ⌘; from the composer and `/btw <question>` float a read-only copy bottom left,
  focused, with no dock or tear-off; it answers, the main thread never gets the question, the
  thread list leaves it out, and closing it (× or ⌘; inside it) deletes its thread files.
- Fan: ⌃⌥↑ fans the floating blocks as tilted cards; Escape folds; a click on a card brings it
  back in front, focused.
- Tear-off: ↗ opens the floating thread in its own 400 × 496 window showing its history; dragging
  the Browser block out of the window tears it off too.
- Named layouts: ⌘⌥0 opens Switch layout (Cedian wins over VS Code's ⌥⌘0), Save Layout As writes
  `desktop.layout` and names the chip, ⌘⌥5 brings back the saved floating blocks, ⌘⌥1 (Focus)
  closes them.
- Merge: Commit (drafted message), Open PR, Merge (squash, branch deleted) end to end on GitHub:
  PR opened in 5.6 s, the block showed Merge in 1.8 s, merged in 6.4 s.

## Typing latency

`node test/smoke/typing-latency.mjs <App.app> [--stream]`: keydown to the end of the frame that
shows the character, 120 keys through Chromium's input pipeline (no HID or display scan-out).

| Cedian | p50 | p95 | worst |
| --- | --- | --- | --- |
| small file | 11.2 ms | 20.7 ms | 23.3 ms |
| 6,000-line TypeScript file | 13.1 ms | 23.3 ms | 24.5 ms |
| same file, an answer streamed just before | 9.1 ms | 24.7 ms | 27.1 ms |

Fast enough (owner, 2026-12-04: judge it without downloading Cursor): one to two frames at
60 Hz, never over 28 ms, well under the ~50 ms where typing starts to feel late, and the same
editor Cursor and VS Code use. The script runs unchanged on another app (`/Applications/Cursor.app`). The streaming row did not
overlap the stream (faux finished first), so it says little about typing during a stream.

## ⌘P in a big repository

`node test/smoke/quick-open.mjs <App.app> <folder>` on the VS Code tree (20,828 tracked files,
248,174 with node_modules): ⌘P opens in 21–35 ms; each letter of `editorgroupsservice` showed
a matching first row in under 180 ms after the first (280 ms cold). Not reproduced. Thread
worktrees under `.cedian/worktrees` are left out of Quick Open (checked). If it is slow again,
the project it happened in (multi-root, or a huge untracked folder) is the thing to note.

## Side bar width

`node test/smoke/sidebar-width.mjs <App.app>` (focus to another window and back, 1100 and 900
wide and back, ⌘B three times, a reload, three relaunches on one profile): the side bar stayed
296 px throughout. Finding 1 is the only movement found.
