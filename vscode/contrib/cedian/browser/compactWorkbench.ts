/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { CedianAgentInput } from './agentEditor.js';

const COMPACT_WINDOW_WIDTH = 1040;
const PREFERRED_CHAT_WIDTH = 430;

export class CedianCompactWorkbench extends Disposable {
	static readonly ID = 'workbench.contrib.cedian.compactWorkbench';

	private windowWidth = 0;
	private adjusted = false;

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
		adjust.schedule();
	}

	private adjust(): void {
		const { width } = this.layout.mainContainerDimension;
		if (this.windowWidth !== width) {
			this.windowWidth = width;
			this.adjusted = false;
		}

		const main = this.groups.mainPart;
		if (this.adjusted || width === 0 || width > COMPACT_WINDOW_WIDTH
			|| main.count !== 1 || !(main.activeGroup.activeEditor instanceof CedianAgentInput)
			|| !this.layout.isVisible(Parts.AUXILIARYBAR_PART) || this.layout.isAuxiliaryBarMaximized()
			|| this.layout.isPanelMaximized()) {
			return;
		}

		// Adjust once for this width. The native divider owns the width after a manual drag.
		this.adjusted = true;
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
}
