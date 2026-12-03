# Vendoring the VS Code fork (Phase A)

Pinned base: **VS Code `1.143.1`** (latest stable, verified 2026-10-26 via
`https://update.code.visualstudio.com/api/releases/stable`).
Spec: `docs/CEDIAN_SPEC.md` §9 (Base, License, Extension system) and §11 items 1–11.
Merge policy: merge upstream rarely, only when needed (e.g. a security fix);
the owner decides each merge (spec §9, 2026-10-28).

## How it is done (Phase A)

The fork is not checked in. `vscode/` holds what Cedian changes, and
`script/vscode/prepare <dir>` makes a source tree from it:

- `vscode/UPSTREAM`: the tag and its commit; prepare refuses any other.
- `vscode/patches/*.patch`, applied in order: `0001` adds Cedian's workbench
  contribution to `workbench.desktop.main.ts` and registers the main
  process's `cedianDaemon` channel (each window's lines relayed to
  `daemon.sock`, the daemon started when none answers) in `app.ts`; `0002` turns AI off
  (`chat.disableAIFeatures` defaults to true, the `copilot` terminal command
  to false, the built-in Copilot extension is not built, and the Copilot
  runtime and `@vscode/copilot-api`, proprietary, are kept out of the app's
  node_modules); `0003` defaults telemetry to off; `0004` keeps crash reports
  on the machine, in `~/Library/Logs/Cedian` on macOS, never uploaded.
  `0005` onward are open upstream pull requests not yet in the tag, each
  named `<n>-upstream-<pr>-<title>`: faster `workspace.fs` in the extension
  host (microsoft/vscode#324070) and memory-leak fixes (#345781, #345347,
  #338249, #338236, #334242, #336026, #330739, #336032, #345461, #331198,
  #317841), their source changes only, without their tests. Drop one when
  the pin moves past the release that merged it; one that no longer
  applies is rebased or dropped, never forced.
  `0017` puts Geist first in VS Code's `DEFAULT_FONT_FAMILY`, the face it
  sets in code rather than CSS (the search boxes of Extensions, Settings,
  Keybindings and Testing, the SCM input's default, webviews' font), with
  the Mac's Thai faces after the platform's.
  `0018` draws the Mac's main window on macOS's vibrancy (`vibrancy:
  'sidebar'`, a clear background) and keeps a theme change from painting
  that background over; the workbench clears its frame over it
  (`cedian/electron-browser/vibrancy.ts`, `workbench.css`).
  `0021` adds the project-switch and close APIs, including VS Code shutdown
  vetoes. `0022` manages visibility explicitly on macOS, including startup
  restore, so inactive local project workbenches stay live off screen.
  `0023` sends the click timestamp to the selected renderer to measure
  workbench readiness. `0024` adds the warm handoff path. `0026` keeps
  close confirmations on the visible project. `0027` puts local project
  workbenches and their Browser blocks in separate views of one macOS window.
  `0035` makes the Command Palette's and Quick Open's plain rows 28px, after
  Synara's palette (its measure only); `workbench.css` sets the matching line-height.
- `vscode/product.json`: keys merged over VS Code's (`null` removes one):
  the Cedian names, bundle id `dev.cedian.app`, URL protocol `cedian`, Open
  VSX as the gallery, no voice or agents telemetry endpoints.
- `NOTICE`: copied to `licenses/Cedian-NOTICE.txt`, which VS Code's build
  ships in the app beside its own `LICENSE.txt` and `ThirdPartyNotices.txt`.
- `vscode/contrib/cedian/`: the workbench contribution, copied to
  `src/vs/workbench/contrib/cedian/`, with the window's modules from `src/`
  (agent-pane, blocks, browser-panel, completion, composer, daemon-client,
  dom, inline-edit, keybindings, protocol, review, settings, theme, updates;
  tests left out) under `browser/`. The
  contribution only hands those modules VS Code's services: the live Agent
  view (secondary side bar), Cedian Settings (an editor, opened by Cmd+, and
  VS Code's own settings commands), the review diff editors, Cmd+K inline
  edit, the keybinding layer, and `desktop` applied as VS Code's defaults
  with the Warm & Lime `--cedian-*` properties.
- The app icon comes from `brand/`.

Then, on the Mac: `script/vscode/build-mac <dir>` (Node per VS Code's
`.nvmrc`) builds `<dir>/../VSCode-darwin-<arch>/Cedian.app`;
`build-mac` also puts a release `cedian-daemon` in `Contents/MacOS` and
signs the bundle ad hoc. `npm run smoke -- <Cedian.app>` launches it with
Playwright and checks the live pane reaches the daemon, the permission
picker lists cedia's four modes, the `--cedian-*` properties are on, and no
AI chat shows; `npm run budgets -- <app> --out
docs/budgets/<name>.json` records cold start, keystroke and idle memory, run
on stock VS Code 1.143.1 and on Cedian.app; `python3 script/license-scan.py
--app <Cedian.app>` scans every npm package the app ships.

Checked off the Mac: the contribution type-checks with VS Code's own
`src/tsconfig.json` (no new errors against the unpatched tree). Electron's
download hosts are blocked in the cloud sessions, so building and launching
need the Mac.

## Steps

1. Clone `microsoft/vscode` at tag `1.143.1` into a scratch dir (not this repo;
   this repo holds Cedian-specific code plus the daemon).
2. Rename the product to Cedian: `product.json` (`nameShort`, `nameLong`,
   `applicationName`, `dataFolderName` → `Cedian`), app icon from `brand/`,
   macOS bundle id for the app.
3. Strip AI features for a clean slate: Copilot/Cursor-style chat, inline
   completions, and any Microsoft Marketplace hooks (ToS forbids non-Microsoft
   products on the Marketplace; use Open VSX per spec §9).
4. Point the extension gallery at Open VSX; keep VS Code built-ins (git,
   debugger/DAP, LSP client, markdown, JSON). No Cedian-specific extensions.
5. Disable the VS Code settings UI; generate VS Code's settings from
   cedia's `desktop` key (spec §9 Settings mapping). Done in Phase B: the
   values go in as configuration defaults (`src/settings/desktop.ts`), so
   nothing writes VS Code's `settings.json`; Cmd+, opens Cedian Settings.
   The Cedian settings window is the only writer of `~/.cedia/settings.json`
   (through the daemon's atomic `set_desktop`).
6. Layer Cedian keybindings on top of VS Code defaults (Cedian wins on
   conflict; see spec §7). Done in Phase B: `src/keybindings/keybindings.ts`
   at weight ExternalExtension + 100; Cmd+K is inline edit where a text
   editor has focus, and VS Code's Cmd+K chords keep working elsewhere (owner,
   2026-10-28; the command palette stays on Cmd+Shift+P); `desktop.keymap`
   takes effect when a window opens.
7. Add the Cedian workbench contributions from `src/`: agent pane, composer,
   blocks layout engine (Tern-style, native DOM + CSS), the Browser block's
   tools on VS Code's native browser view (spec §6.3), settings window. Daemon IPC over the Unix
   socket `daemon.sock` via the `cedian_wire` protocol — Electron IPC stays
   window-local only.
8. Theme: the Warm & Lime token table in `script/themes/cedian.py` is the color
   source; it writes `src/theme/tokens.ts` (`npm run theme`), and
   `src/theme/theme.ts` maps it onto VS Code's Default Modern themes as
   color and token customizations plus `--cedian-*` CSS custom properties.
9. Verify license compliance before ship: MIT notice for VS Code portions in
   `LICENSE`/`NOTICE`, `THIRD_PARTY_NOTICES.md` updated, `python3
   script/license-scan.py` green (§13 License gate), legal review.
10. Manual update check (`Help → Check for updates`) for v1; auto-update
    deferred (spec §11 item 11).

## Do not vendor

- `microsoft/vscode` Marketplace integration, Copilot, or any proprietary
  Microsoft/Cursor code (spec §9 License/IP policy).
- Copyleft or proprietary dependencies (GPL, AGPL, LGPL-only, MPL, FSL/BSL/SSPL); permissive licenses pass the CI license scan (spec §9, 2026-10-28).
