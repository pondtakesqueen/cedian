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
 * Whether a workbench can offer to close to give its memory back (patch 0033's parkProjectTab).
 * Only one that has lost nothing: a click opens it again from its saved state, as a restart
 * would. Whether it is hidden, and for how long, is the main process's call: a hidden
 * workbench's page still reports itself visible (found by the 2026-12-03 audit). Tested in
 * test/park.test.ts.
 */
export function canPark(s: ParkState): boolean {
	return !s.dirty && s.terminals === 0 && !s.debugging;
}
