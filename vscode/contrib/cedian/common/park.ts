/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

/** How long a project's workbench stays loaded behind another tab before it is parked. */
export const PARK_AFTER_MS = 10 * 60_000;

/** What a hidden project's workbench holds that closing it would lose. */
export interface ParkState {
	/** When the workbench was last hidden; undefined while it is shown. */
	readonly hiddenSince: number | undefined;
	readonly now: number;
	/** An unsaved editor or working copy. */
	readonly dirty: boolean;
	/** A terminal, so a process the owner started (a server, a watch, a shell's history). */
	readonly terminals: number;
	/** A debug session that is not inactive. */
	readonly debugging: boolean;
}

/**
 * Whether a hidden project can close its workbench to give its memory back (patch 0033's
 * parkProjectTab). Only one that has lost nothing: a click opens it again from its saved state,
 * as a restart would. Tested in test/park.test.ts.
 */
export function shouldPark(s: ParkState): boolean {
	return s.hiddenSince !== undefined
		&& s.now - s.hiddenSince >= PARK_AFTER_MS
		&& !s.dirty
		&& s.terminals === 0
		&& !s.debugging;
}
