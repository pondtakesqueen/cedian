# Computer use and design canvas: what we take from Synara (plan, 2026-12-03)

Owner, 2026-12-03: "start all of it, and test whether ours is good enough; theirs is smooth".
Source: `github.com/Emanuele-web04/synara` (MIT, © 2026 T3 Tools Inc., Emanuele Di Pietro),
read at its `main` of 2026-12-03 in `/Users/pond/research/synara` (outside this repo). Its native
driver is Cua `cua-driver` 0.28.2 (`github.com/trycua/cua`, MIT) with Synara's native patch,
revision 49. Anything copied keeps both notices in `NOTICE` (and cedia's `NOTICE`).

## Where each piece goes

AGENTS.md: cedia is the agent; cedian never adds a tool that duplicates one of cedia's. So:

| Piece | Repo | Synara source |
| --- | --- | --- |
| Patched native driver (build + pin + checksum), embedded in Cedian.app so the app holds the macOS grants | cedian (`computer/`, `script/computer/build-driver`) | `apps/desktop/patches/cua-driver/*`, `apps/desktop/scripts/provision-cua-driver.mjs`, `packages/shared/src/cuaDriverRelease.json` |
| Driver host: spawn, socket protocol, cancel, orphan sweep | cedia | `apps/desktop/src/cuaDriverHost*.ts`, `cuaHostSocket.ts`, `cuaRuntimeOwnership.ts`, `packages/shared/src/cuaDriverProtocol.ts` |
| Agent tools: windows (filtered by app), state, click (AXPress first), type, key, scroll, screenshot, paste | cedia | `apps/server/src/agentGateway/computerTools.ts`, `apps/server/src/computer/CuaComputerBackend.ts` |
| Approval gate and audit log | cedia (decision) + cedian (card) | `computer/ComputerApprovalGate.ts`, `computerAuditLog.ts` |
| Escape kill switch (Input Monitoring) | cedia daemon side + cedian notice | `apps/desktop/src/escapeKillSwitchMonitor.ts`, `computerEmergencyStopNotice.ts` |
| Window preview (frame tap, last frame through gaps) | cedian block | `apps/desktop/native/appsnap/ComputerFrameTap.swift`, `computerFrameTap.ts` |
| Permission setup (Accessibility, Input Monitoring, Screen Recording, exact app copy) | cedian Settings | `docs/computer-use-cua/permission-guide.md`, `permission-flow-fix.md` |
| Design canvas model and agent tools (pages, frames, layers, comments, restore, PNG/PDF) | cedia tools + cedian view | `apps/server/src/designCanvas*.ts`, `canvas*.ts`, `apps/web/src/components/canvas/*` (React: rewritten for the workbench, not copied) |

## Speed lessons already measured by Synara (docs/computer-use-cua)

- Clicks use native AXPress when the control advertises it; synthetic input only otherwise; never a second actuator after an uncertain press (8 clicks 21.6 s → 5.9 s).
- Bound post-action observation (100 ms foreground); batch AX attribute reads in one IPC; fetch siblings in parallel.
- Short cursor travel (100 ms), no dwell; cursor art never on the critical path.
- Scoped state returns the one window asked for; `list_windows({app})` filters; the tool catalog is never dumped into context (one dump cost ~8.8k tokens).
- Capture: hash raw pixels before PNG, cache shareable content, separate queues for input, perception, AX and cursor.

## Phases and exit gates

1. **Driver in cedian** (owner, 2026-12-03: cedia's computer tools are built on the cloud side; here only the driver build, its speed, signing and macOS permissions). Provision the patched driver for arm64 from the pinned commit, verify checksums, sign with a stable identifier so TCC grants persist. Gate: the driver answers `check_permissions` and lists windows on this Mac.
2. **Tools in cedia.** The minimal tool set above behind cedia's permission modes; `/computer-use` per request. Gate: the Calculator task (`123 × 45`, Calculator already running) passes with the result read back.
3. **Benchmark: ours vs Synara.** Same task, same model, three runs each, Synara Cua flavor built from source: provider turn, summed tool time, click batch, model requests, uncached input + output. Then a browser form and a sparse-AX app. "Good enough" = within 20% of Synara on tool time and no more model requests.
4. **cedian surfaces.** Approval card, window preview block, Escape notice, Settings → Computer control setup.
5. **Design canvas.** Model + tools in cedia, canvas view in cedian, PNG/PDF export.

## Remote control (owner, 2026-12-03: "how do we take it for our own")

Synara has two ways in (`REMOTE.md`, `docs/cloudflare-remote.md`):

- **Self-hosted**: the server bound to a LAN or Tailscale address with an auth token. Cedian
  already has this, and safer: §6.5, daemon on 127.0.0.1 behind `tailscale serve` (HTTPS,
  Origin checks, http-only cookie, Web Push). Nothing to take here.
- **Managed**: a Cloudflare Tunnel per Mac (pinned `cloudflared`, Apache-2.0, run by a guardian
  process that kills it when the host dies), provisioned by Synara's account API (WorkOS +
  Postgres + their Cloudflare account), with device pairing by QR or short code, root-key
  fingerprints compared on both screens, durable per-device keys and per-device revocation.

What to take, in order:

1. **Per-device pairing and revocation** instead of one shared token: QR on the Mac
   (`apps/web/src/components/settings/PairingQrCode.tsx`, `DevicePairing.tsx`), a device key
   kept by the phone page, a list of devices in Settings → Remote with Revoke
   (`persistence/*/RemoteDeviceTrust.ts`, `remotePairing/*`). Daemon side in `remote.rs`.
2. **Reach without Tailscale (optional)**: the same `cloudflared` + guardian pattern, but on the
   owner's own Cloudflare account (a named tunnel to the daemon's 127.0.0.1 port, Cloudflare
   Access in front). No Synara account service; §6.5's "no cloud relay" changes only if the
   owner decides so.
3. **Lock-screen updates**: Synara's Live Activity push needs a native iOS app; Cedian stays on
   Web Push (§6.5) unless a native app is decided.

## Driver measurements (2026-12-03, no model)

`script/computer/bench-driver.mjs <cua-driver> [--synara] --runs 10`: spawns `serve --embedded
--socket` as Synara does, telemetry and update checks off (`CUA_DRIVER_RS_TELEMETRY_ENABLED=0`,
`CUA_DRIVER_RS_UPDATE_CHECK=0`; stock Cua sends telemetry otherwise). Medians, two runs each,
started from the Claude app (Screen Recording granted, Accessibility not):

| Call | Stock 0.28.2 | Synara r49 |
| --- | --- | --- |
| spawn to socket (warm) | 54 ms | 54-80 ms |
| check_permissions | 11 ms | 11 ms |
| list_windows (all) | 6-9 ms | 7 ms |
| list_apps (scans installed apps) | 454-467 ms | 454-456 ms |

The read path is the same; the patch's gains are in AX reads and actions (get_window_state,
AXPress clicks, bounded observation), which need Accessibility for the app that spawns the
driver. That half of the bench (Calculator: C 1 2 3 × 4 5 =, read back 5535) runs once Cedian
embeds and signs the driver and the owner grants it Accessibility.
