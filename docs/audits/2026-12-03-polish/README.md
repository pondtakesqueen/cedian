# UI polish audit, 2026-12-03 (round 4, 151935a)

Cedian.app built from `claude/project-thread-j7stzx` at 151935a and driven with Playwright
(`test/smoke/ui-audit.mjs` plus scripted extras), in light and dark, offline with the faux model.
Each picture is a 1x JPEG; every name below exists as `light-…` and `dark-…`.

## Pictures

- `01-start.jpg`: window on launch, a new thread in the agent pane.
- `02-command-palette.jpg`: the Command Palette (Cmd+Shift+P).
- `03-quick-open.jpg`: Quick Open with a query typed.
- `04-code-file.jpg`: a code file open beside the agent pane.
- `05-streaming.jpg`: a long answer while it streams.
- `06-answer-end.jpg`: the end of the finished answer.
- `07-answer-top.jpg`: the top of the finished answer.
- `08-source-control.jpg`: the Source Control view.
- `09-settings.jpg`: the Settings page.
- `10-ten-thousand-blocks.jpg`: a thread with 10,000 blocks.
- `a-quick-open-empty.jpg`: Quick Open with nothing typed (recently opened, then the files).
- `b1-worked-for-closed.jpg`: the "Worked for" line, closed.
- `b2-worked-for-open.jpg`: the "Worked for" line, open.
- `c-float-thread.jpg`: the thread floated out of the main pane.
- `c-immediate-0.jpg`: screenshot taken right after Enter opens a file from Cmd+P at scrollTop 600.
- `c-after-file-open.jpg`: the log 1.5 s after that file opened.
- `d-after-switch-back.jpg`: the log after switching to Project chat and back.
- `d-narrow-545.jpg`, `d-narrow-420.jpg`, `d-narrow-340.jpg`: main pane dragged to 545, 420 and 340 px.
- `e-after-second-send.jpg`: after a second send from the bottom of the log.
- `e1-source-control.jpg`: Source Control opened with Ctrl+Shift+G from the editor.
- `e2-command-palette.jpg`: the Command Palette over the editor.
- `f-settings.jpg`: Settings opened with Cmd+, (the theme then switched through its Appearance select).

## Scroll checks (agent log, client height 732 px, same numbers light and dark)

| Check | Round 3 (281b5c9) | Round 4 (151935a) |
| --- | --- | --- |
| (c) scrollTop 600, open server.ts from Cmd+P | 600 → 623; top paragraph "module 3" at +5 px → "module 2" at −128 px | 600 → 796; "module 3" at +5 px → "module 3" at +5 px (same paragraph, same place) |
| (c) per-frame timeline after Enter | 600 → **0** for one frame (~1123 ms, ~9 ms) → 623 | 600 → **0** for one frame (~1121 ms, ~11 ms) → 796 |
| (c) screenshots right after Enter | — | 4 back-to-back shots (each ~110–360 ms) all show "module 3" at the top; no top frame caught |
| (d) scrollTop 600, Project chat and back | 600 → 0 (other thread) → 600, "module 2" at −106 px kept | same |
| (e) at the bottom (2120 of 2852), send again | follows to 4797 of 5529, 0.5 px from the end | same |

The scroll-event watcher in the extras run also saw the log at 0 once while floating the
thread (from 2120) and once when switching to Project chat (expected: another thread).
