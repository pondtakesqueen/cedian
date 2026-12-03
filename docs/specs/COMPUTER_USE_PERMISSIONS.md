# Computer use on macOS: signing and permissions

Cedian carries the computer-use driver (Cua `cua-driver`, Synara patch; see `NOTICE`) at
`Cedian.app/Contents/MacOS/cua-driver` and spawns it itself, so macOS asks about and records the
grants for **Cedian**, not for a separate driver app. Two grants are needed:

| Grant | System Settings → Privacy & Security → | Used for |
| --- | --- | --- |
| Accessibility | Accessibility | reading window contents (AX tree), clicking and typing |
| Screen Recording | Screen & System Audio Recording | screenshots of a window |

Input Monitoring is needed only for the Escape kill switch, when that lands.

## Why signing matters

macOS stores each grant with the app's designated requirement. An ad hoc signature's requirement
is its cdhash, which every build changes: the old row stays in System Settings, looks switched
on, and no longer applies. A certificate-backed signature keeps the same requirement (bundle
identifier + certificate), so the grant survives rebuilds.

## One-time setup (the owner, on the Mac)

1. Make the local signing identity. It lives in its own keychain, never the login keychain, and
   macOS asks you for a password for that keychain (and once more to let codesign use the key):

   ```bash
   script/computer/signing-identity create
   ```

2. Build the driver, then Cedian; `script/vscode/build-mac` embeds the driver and signs with the
   identity when it finds one (it prints the designated requirement; it should name
   `certificate leaf`, not `cdhash`):

   ```bash
   script/computer/build-driver
   ```

3. Install the build to `/Applications/Cedian.app` (one copy only: grants follow the app at the
   path macOS saw it).

4. Grant Cedian **Accessibility** and **Screen Recording** in System Settings. If an older Cedian
   row is there, remove it with − and add `/Applications/Cedian.app` again. Quit and reopen
   Cedian after Screen Recording.

## Checking

`script/computer/bench-driver.mjs` reports what the driver sees for Cedian (`accessibility`,
`screen_recording`) and, with Accessibility granted, times the Calculator task. Start it as
Cedian so the grants checked are Cedian's (command in the script's header). Run from a terminal,
it measures the terminal's grants instead.

## Never

- Approving a permission dialog or toggling a grant on the owner's behalf.
- Signing with the login keychain, or with a Developer ID certificate for a local build.
- Shipping a build signed with the local identity to anyone else: it is trusted on this Mac only.
