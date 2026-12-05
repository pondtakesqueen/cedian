/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

/** The main-process channel that relays a window's lines to `daemon.sock`. */
export const CEDIAN_DAEMON_CHANNEL = 'cedianDaemon';

export type DaemonConnectionState = 'connecting' | 'connected' | 'disconnected';

/** `cedian_wire::Build`: a daemon binary and that file's modification time, in whole seconds. */
export interface DaemonBuild {
	exe: string;
	modified: number;
}

/**
 * Whether the daemon that answered is another build than the window's own, or too old to say
 * (no `build` in its welcome): the window then replaces it, so a new app never drives a daemon
 * left running from an old one, or from a binary replaced in place since it started.
 */
export function isOtherBuild(running: DaemonBuild | null | undefined, own: DaemonBuild): boolean {
	return !running || running.exe !== own.exe || running.modified !== own.modified;
}

const installed = (exe: string) => exe.startsWith('/Applications/');

/**
 * Whether the window may stop the daemon that answered and start its own: another build (see
 * `isOtherBuild`), and never the installed app's daemon from a build outside /Applications. A
 * smoke test or a dev build that finds the person's daemon (its state dir unset, or a daemon too
 * old to name its build) leaves it running; the installed app takes back its daemon from any build.
 */
export function mayTakeOver(running: DaemonBuild | null | undefined, own: DaemonBuild): boolean {
	if (!isOtherBuild(running, own)) {
		return false;
	}
	if (installed(own.exe) || running?.exe === own.exe) {
		return true;
	}
	return !!running && !installed(running.exe);
}

/**
 * Whether a failed dial (`failures` before it, from 0) should start the daemon: the first one,
 * and every tenth after, in case the daemon started before has died.
 */
export function dialStartsDaemon(failures: number): boolean {
	return failures % 10 === 0;
}

/** Delay after a failed dial. Check quickly during startup, then yield to a long-running outage. */
export function daemonRetryDelay(failures: number): number {
	return Math.min(5000, 40 * 2 ** Math.min(failures, 7));
}

/** Whether the daemon this app started is gone (or none was started), so another may start. */
export function daemonGone(child: { exitCode: number | null; signalCode: string | null } | undefined): boolean {
	return !child || child.exitCode !== null || child.signalCode !== null;
}
