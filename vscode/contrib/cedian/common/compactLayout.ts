/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

/** At or below this window width the workbench is compact. */
export const COMPACT_WINDOW_WIDTH = 1040;
/** The chat width a compact layout aims for when it is the only editor. */
export const PREFERRED_CHAT_WIDTH = 430;
/** The narrowest chat a compact layout leaves beside a diff. */
export const MIN_CHAT_BESIDE_DIFF = 300;
/** The diff width a compact layout aims for beside the chat. */
export const PREFERRED_DIFF_WIDTH = 360;

/**
 * The editor layouts the compact workbench sizes: the chat alone, or the chat with a diff
 * beside it. Anything else is the person's own layout and is left alone.
 */
export type CompactSituation = 'chat' | 'chat-diff';

/** What the compact workbench last sized, so it sizes each situation once. */
export interface CompactState {
	readonly adjustedFor: CompactSituation | undefined;
}

export const INITIAL_COMPACT_STATE: CompactState = { adjustedFor: undefined };

/**
 * Whether to size the panes now, and the state after this layout. A layout is sized once when
 * it starts: the window narrows into the compact range, or the editors become another compact
 * situation (a diff opens beside the chat, or closes). Later width changes inside the range
 * keep what the person dragged; a layout outside the range forgets, so narrowing again sizes it
 * afresh, and the first one after a sized layout asks for the wide widths back (`restore`). A moment with no situation (Explorer hidden, another editor in front) changes nothing.
 * Tested in test/compactLayout.test.ts.
 */
export function nextCompactStep(state: CompactState, width: number, situation: CompactSituation | undefined): { state: CompactState; adjust: CompactSituation | undefined; restore?: true } {
	if (width === 0) {
		return { state, adjust: undefined };
	}
	if (width > COMPACT_WINDOW_WIDTH) {
		// Wide again after a compact layout was sized: the panes go back to their wide widths.
		return state.adjustedFor === undefined ? { state, adjust: undefined } : { state: INITIAL_COMPACT_STATE, adjust: undefined, restore: true };
	}
	if (situation === undefined || state.adjustedFor === situation) {
		return { state, adjust: undefined };
	}
	return { state: { adjustedFor: situation }, adjust: situation };
}

/**
 * How many pixels Explorer gives a diff beside the chat: what the editor part needs to hold
 * MIN_CHAT_BESIDE_DIFF and PREFERRED_DIFF_WIDTH side by side, no more than Explorer has above its
 * minimum. It reads the editor part's width, not the new diff group's: a group just split off
 * can report its size before the grid has laid it out, and a stale wide size gave nothing
 * (main's macos-smoke, 2026-12-09). The threads list keeps its width; the diff takes Explorer's.
 */
export function explorerGivesDiff(editorWidth: number, explorerWidth: number, explorerMinimum: number): number {
	const needed = MIN_CHAT_BESIDE_DIFF + PREFERRED_DIFF_WIDTH - editorWidth;
	return Math.max(0, Math.min(needed, explorerWidth - explorerMinimum));
}

/**
 * The diff group's width once the editor part is `editorWidth` wide: the preferred diff width,
 * while the chat keeps MIN_CHAT_BESIDE_DIFF; never less than the diff already had.
 */
export function diffWidthBesideChat(editorWidth: number, diffWidth: number): number {
	return Math.max(diffWidth, Math.min(PREFERRED_DIFF_WIDTH, editorWidth - MIN_CHAT_BESIDE_DIFF));
}

/**
 * The widths the side panes get back as the window widens after a compact layout: each grows
 * toward its wide width, threads list first (the compact layout took from Explorer first), but
 * only out of what the editors have beyond `keep` (the chat, and a diff beside it), so a window
 * just past the compact range isn't squeezed. Returns the new widths, in `panes` order.
 */
export function widthsBack(editorWidth: number, keep: number, panes: readonly { now: number; wide: number }[]): number[] {
	let spare = Math.max(0, editorWidth - keep);
	return panes.map(({ now, wide }) => {
		const grow = Math.min(Math.max(0, wide - now), spare);
		spare -= grow;
		return now + grow;
	});
}
