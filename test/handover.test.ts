// The window's check of the daemon that answered (vscode/contrib/cedian/common/daemon.ts).
import { describe, expect, it } from "vitest";
import { daemonGone, daemonRetryDelay, dialStartsDaemon, isOtherBuild, mayTakeOver } from "../vscode/contrib/cedian/common/daemon";

describe("daemon handover", () => {
  const own = { exe: "/Applications/Cedian.app/Contents/MacOS/cedian-daemon", modified: 2000 };
  it("keeps a daemon of the window's own build", () => {
    expect(isOtherBuild({ ...own }, own)).toBe(false);
  });
  it("replaces one from another binary, one replaced in place since it started, and one too old to say", () => {
    expect(isOtherBuild({ ...own, exe: "/Users/p/cedian/target/release/cedian-daemon" }, own)).toBe(true);
    expect(isOtherBuild({ ...own, modified: 1000 }, own)).toBe(true);
    expect(isOtherBuild(undefined, own)).toBe(true);
  });
  it("never lets a build outside /Applications take over the installed app's daemon", () => {
    const dev = { exe: "/Users/p/cedian-build/VSCode-darwin-arm64/Cedian.app/Contents/MacOS/cedian-daemon", modified: 3000 };
    const otherDev = { exe: "/Users/p/cedian/target/release/cedian-daemon", modified: 1 };
    // A smoke test's build found the person's daemon: it leaves it alone.
    expect(mayTakeOver(own, dev)).toBe(false);
    expect(mayTakeOver(undefined, dev)).toBe(false);
    // The installed app takes back its daemon from a dev build, and from an older install.
    expect(mayTakeOver(dev, own)).toBe(true);
    expect(mayTakeOver({ ...own, modified: 1000 }, own)).toBe(true);
    expect(mayTakeOver(undefined, own)).toBe(true);
    // Dev builds replace each other, and one rebuilt in place.
    expect(mayTakeOver(otherDev, dev)).toBe(true);
    expect(mayTakeOver({ ...dev, modified: 1 }, dev)).toBe(true);
    expect(mayTakeOver(own, own)).toBe(false);
  });
  it("starts the daemon again when the one it started died before serving (a rebuild's killed launch)", () => {
    expect(daemonGone(undefined)).toBe(true);
    expect(daemonGone({ exitCode: null, signalCode: null })).toBe(false);
    expect(daemonGone({ exitCode: null, signalCode: "SIGKILL" })).toBe(true);
    expect(daemonGone({ exitCode: 0, signalCode: null })).toBe(true);
    expect([0, 1, 9, 10, 20].map(dialStartsDaemon)).toEqual([true, false, false, true, true]);
  });

  it("retries promptly while a cold daemon binds, then backs off to five seconds", () => {
    expect([0, 1, 2, 3, 7, 20].map(daemonRetryDelay)).toEqual([40, 80, 160, 320, 5000, 5000]);
  });
});
