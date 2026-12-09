/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isDiffEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { CedianAgentInput } from './agentEditor.js';
import { COMPACT_WINDOW_WIDTH, CompactSituation, diffWidthBesideChat, explorerGivesDiff, INITIAL_COMPACT_STATE, nextCompactStep, PREFERRED_CHAT_WIDTH, PREFERRED_DIFF_WIDTH, widthsBack } from '../common/compactLayout.js';

/** Explorer's minimum width (VS Code's auxiliary bar). */
const EXPLORER_MINIMUM = 170;

function isDiff(editor: EditorInput | null): boolean {
	return isDiffEditorInput(editor) || editor?.typeId === 'workbench.input.multiDiffEditor';
}

/**
 * Sizes the panes once when a compact layout starts (common/compactLayout.ts says when): the
 * chat alone gets a readable width, a diff beside the chat takes Explorer's width. After that the
 * native dividers own the widths, so a drag survives later window resizes.
 */
export class CedianCompactWorkbench extends Disposable {
	static readonly ID = 'workbench.contrib.cedian.compactWorkbench';

	private state = INITIAL_COMPACT_STATE;
	/** The threads list's width while the chat was alone, which a diff beside it keeps. */
	private threadsWidth: number | undefined;
	/** The side panes' widths while the window was last wide, which widening it again gives back. */
	private readonly wideWidths = new Map<Parts.SIDEBAR_PART | Parts.AUXILIARYBAR_PART, number>();
	/** Widths still to give back: the window got wide again, but not yet wide enough for all of them. */
	private regrowing = false;
	/** The window's width at the last layout, so panes grow back only as the window does. */
	private lastWidth = 0;

	constructor(
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IEditorGroupsService private readonly groups: IEditorGroupsService,
		@IEditorService editors: IEditorService,
	) {
		super();
		// Visibility and editor events can arrive while the native grid is still changing.
		const adjust = this._register(new RunOnceScheduler(() => this.adjust(), 0));
		this._register(layout.onDidLayoutMainContainer(() => adjust.schedule()));
		this._register(editors.onDidActiveEditorChange(() => adjust.schedule()));
		// A diff opening beside the chat adds a group; the active editor can change before the
		// group exists, and the window's size does not change (CI, 2026-12-09).
		this._register(editors.onDidVisibleEditorsChange(() => adjust.schedule()));
		this._register(groups.mainPart.onDidAddGroup(() => adjust.schedule()));
		this._register(groups.mainPart.onDidRemoveGroup(() => adjust.schedule()));
		adjust.schedule();
	}

	private situation(): { situation: CompactSituation; diff?: IEditorGroup } | undefined {
		if (!this.layout.isVisible(Parts.AUXILIARYBAR_PART) || this.layout.isAuxiliaryBarMaximized()
			|| this.layout.isPanelMaximized()) {
			return undefined;
		}
		const main = this.groups.mainPart;
		if (main.count === 1) {
			return main.activeGroup.activeEditor instanceof CedianAgentInput ? { situation: 'chat' } : undefined;
		}
		if (main.count === 2) {
			const chat = main.groups.find(group => group.activeEditor instanceof CedianAgentInput);
			const diff = main.groups.find(group => group !== chat && isDiff(group.activeEditor));
			return chat && diff ? { situation: 'chat-diff', diff } : undefined;
		}
		return undefined;
	}

	private adjust(): void {
		const { width } = this.layout.mainContainerDimension;
		const current = this.situation();
		if (current?.situation === 'chat' && this.layout.isVisible(Parts.SIDEBAR_PART)) {
			this.threadsWidth = this.layout.getSize(Parts.SIDEBAR_PART).width;
		}
		const step = nextCompactStep(this.state, width, current?.situation);
		this.state = step.state;
		const widened = width > this.lastWidth;
		this.lastWidth = width;
		if (step.restore) {
			this.regrowing = true;
		}
		if (width <= COMPACT_WINDOW_WIDTH) {
			this.regrowing = false;
		} else if (this.regrowing) {
			// Only as the window widens: a pane the person drags narrower meanwhile stays put.
			if (widened || step.restore) {
				this.regrowing = !this.restoreWide(width, current?.situation === 'chat-diff');
			}
		} else {
			this.rememberWide();
		}
		if (step.adjust === 'chat') {
			this.sizeChat();
		} else if (step.adjust === 'chat-diff' && current?.diff) {
			this.sizeDiff(current.diff);
		}
	}

	/** The side panes' widths in a wide window, as the person left them. */
	private rememberWide(): void {
		for (const part of [Parts.SIDEBAR_PART, Parts.AUXILIARYBAR_PART] as const) {
			if (this.layout.isVisible(part)) {
				this.wideWidths.set(part, this.layout.getSize(part).width);
			}
		}
	}

	/**
	 * The window is wide again after a compact layout narrowed the side panes: they grow back toward
	 * their wide widths out of what the chat (and a diff beside it) can spare, so narrowing and
	 * widening leaves the window as it was (spec, Compact workbench) without squeezing a window just
	 * past the compact range. A pane wider now than it was (dragged wider while compact) keeps its
	 * width. True when every pane has its wide width back.
	 */
	private restoreWide(windowWidth: number, diff: boolean): boolean {
		const parts = ([Parts.SIDEBAR_PART, Parts.AUXILIARYBAR_PART] as const)
			.filter(part => this.wideWidths.has(part) && this.layout.isVisible(part));
		const sizes = parts.map(part => this.layout.getSize(part));
		const keep = PREFERRED_CHAT_WIDTH + (diff ? PREFERRED_DIFF_WIDTH : 0);
		// The editors' width from the window's: right after a resize the editor part can still have
		// its old size (it did on the CI runner, 1440→800→1440 gave nothing back), while the side
		// panes keep theirs through a resize.
		const sides = ([Parts.ACTIVITYBAR_PART, Parts.SIDEBAR_PART, Parts.AUXILIARYBAR_PART] as const)
			.filter(part => this.layout.isVisible(part))
			.reduce((sum, part) => sum + this.layout.getSize(part).width, 0);
		const back = widthsBack(windowWidth - sides, keep,
			parts.map((part, i) => ({ now: sizes[i].width, wide: this.wideWidths.get(part)! })));
		parts.forEach((part, i) => {
			if (back[i] > sizes[i].width) {
				this.layout.setSize(part, { width: back[i], height: sizes[i].height });
			}
		});
		return parts.every((part, i) => back[i] >= this.wideWidths.get(part)!);
	}

	/** The chat alone: take what it needs from Explorer first, then from the threads list. */
	private sizeChat(): void {
		for (const part of [Parts.AUXILIARYBAR_PART, Parts.SIDEBAR_PART] as const) {
			const needed = PREFERRED_CHAT_WIDTH - this.layout.getSize(Parts.EDITOR_PART).width;
			if (needed <= 0) {
				break;
			}
			if (this.layout.isVisible(part)) {
				const current = this.layout.getSize(part);
				// The grid clamps the request to each pane's minimum.
				this.layout.setSize(part, { width: Math.max(0, current.width - needed), height: current.height });
			}
		}
	}

	/** A diff beside the chat: Explorer gives it width, the threads list keeps its own. */
	private sizeDiff(diff: IEditorGroup): void {
		const main = this.groups.mainPart;
		const explorer = this.layout.getSize(Parts.AUXILIARYBAR_PART);
		const give = explorerGivesDiff(this.layout.getSize(Parts.EDITOR_PART).width, explorer.width, EXPLORER_MINIMUM);
		if (give > 0) {
			this.layout.setSize(Parts.AUXILIARYBAR_PART, { width: explorer.width - give, height: explorer.height });
		}
		if (this.threadsWidth !== undefined && this.layout.isVisible(Parts.SIDEBAR_PART)) {
			const threads = this.layout.getSize(Parts.SIDEBAR_PART);
			if (threads.width < this.threadsWidth) {
				this.layout.setSize(Parts.SIDEBAR_PART, { width: this.threadsWidth, height: threads.height });
			}
		}
		const size = main.getSize(diff);
		main.setSize(diff, { width: diffWidthBesideChat(this.layout.getSize(Parts.EDITOR_PART).width, size.width), height: size.height });
	}
}
