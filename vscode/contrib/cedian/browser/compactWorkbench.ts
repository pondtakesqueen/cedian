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
import { CompactSituation, diffWidthBesideChat, explorerGivesDiff, INITIAL_COMPACT_STATE, nextCompactStep, PREFERRED_CHAT_WIDTH } from '../common/compactLayout.js';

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
		// TEMP(ci-diag): drop before merge.
		console.log('[cedian-compact]', JSON.stringify({ width, situation: current?.situation, was: this.state, adjust: step.adjust, groups: this.groups.mainPart.count, sizes: this.groups.mainPart.groups.map(g => this.groups.mainPart.getSize(g).width), aux: this.layout.getSize(Parts.AUXILIARYBAR_PART).width, side: this.layout.getSize(Parts.SIDEBAR_PART).width, editor: this.layout.getSize(Parts.EDITOR_PART).width }));
		this.state = step.state;
		if (step.adjust === 'chat') {
			this.sizeChat();
		} else if (step.adjust === 'chat-diff' && current?.diff) {
			this.sizeDiff(current.diff);
		}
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
		console.log('[cedian-compact] sizeDiff', JSON.stringify({ diff: main.getSize(diff).width, explorer: explorer.width, give })); // TEMP(ci-diag)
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
		console.log('[cedian-compact] after', JSON.stringify({ diff: main.getSize(diff).width, aux: this.layout.getSize(Parts.AUXILIARYBAR_PART).width, side: this.layout.getSize(Parts.SIDEBAR_PART).width, editor: this.layout.getSize(Parts.EDITOR_PART).width })); // TEMP(ci-diag)
	}
}
