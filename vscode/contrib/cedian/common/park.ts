/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

/** How long a project's workbench stays loaded behind another tab before it is parked. */
export const PARK_AFTER_MS = 10 * 60_000;

/** What a project's workbench holds that closing it would lose. */
export interface ParkState {
	/** An unsaved editor or working copy. */
	readonly dirty: boolean;
	/** A terminal, so a process the owner started (a server, a watch, a shell's history). */
	readonly terminals: number;
	/** A debug session that is not inactive. */
	readonly debugging: boolean;
}

/**
 * Whether a project's workbench has nothing to lose, so it may ask to be parked (patch 0033's
 * parkProjectTab): a click opens it again from its saved state, as a restart would. How long it
 * has been hidden is the main process's to judge (patch 0034), since a hidden page can still
 * report itself visible. Tested in test/park.test.ts.
 */
export function shouldPark(s: ParkState): boolean {
	return !s.dirty
		&& s.terminals === 0
		&& !s.debugging;
}
