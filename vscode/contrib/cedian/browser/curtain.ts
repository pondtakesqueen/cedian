/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { mark } from '../../../../base/common/performance.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { getWorkbenchContribution, IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { BrowserEditorInput } from '../../browserView/common/browserEditorInput.js';
import { CedianBlockLayer } from './blockLayer.js';
import { CURTAIN_MAX_MS, curtainDown, finishLift, lift, lower, revealPrimary } from './blocks/curtain.js';
import { CedianWindowPlaces } from './windowPlaces.js';

/**
 * Masks the unstyled workbench while it loads or shuts down (src/blocks/curtain.ts). Down from the
 * restore phase (before the first frame is painted); up once the editors and the window's places
 * are ready, or after CURTAIN_MAX_MS. The side views, the extensions and the agent pane fill in
 * after it, so a project shows its editor ~130 ms sooner than at the Restored phase (2026-12-03).
 * A profile whose blocks have not been placed yet waits for Restored, since placing them moves
 * whole parts. Down again when the window starts to shut down. workbench.css also has a fallback
 * if the renderer never runs this contribution.
 */
export class CedianCurtain extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.cedian.curtain';
	private projectHandoff = false;

	constructor(
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IEditorGroupsService groups: IEditorGroupsService,
		@IHostService host: IHostService,
		@ILifecycleService lifecycle: ILifecycleService,
		@ILogService log: ILogService,
		@IStorageService storage: IStorageService,
	) {
		super();
		const workbench = layout.mainContainer;
		lower(workbench);
		let active = true;
		let restored = false;
		let editorsRestored = false;
		let frame = 0;
		const timer = setTimeout(() => {
			mark('cedian/curtain-fallback');
			lift(workbench, false);
		}, CURTAIN_MAX_MS);
		const stop = () => {
			active = false;
			clearTimeout(timer);
			mainWindow.cancelAnimationFrame(frame);
		};
		this._register(toDisposable(stop));
		this._register(lifecycle.onWillShutdown(() => {
			stop();
			lower(workbench);
		}));

		const savedLayout = CedianWindowPlaces.hasRestoredLayout(storage);
		const showPrimary = () => {
			if (!active || !editorsRestored || !savedLayout || !host.hasFocus || !curtainDown(workbench)
				|| !layout.isVisible(Parts.EDITOR_PART, mainWindow)
				|| groups.mainPart.groups.some(group => group.activeEditor instanceof BrowserEditorInput)) {
				return;
			}
			const editor = layout.getContainer(mainWindow, Parts.EDITOR_PART);
			if (editor?.querySelector('.monaco-editor, .cedian-agent-pane.live')) {
				CedianWindowPlaces.hideActivityBar(layout);
				if (revealPrimary(workbench)) {
					mark('cedian/curtain-primary-revealed');
				}
			}
		};

		const reveal = (fade: boolean) => {
			if (!active || !restored || frame || !curtainDown(workbench)) {
				return;
			}
			try {
				getWorkbenchContribution(CedianBlockLayer.ID);
				getWorkbenchContribution(CedianWindowPlaces.ID);
			} catch (error) {
				log.warn('Cedian could not prepare the startup layout', error);
				return;
			}
			mark('cedian/curtain-layout-ready');
			frame = mainWindow.requestAnimationFrame(() => {
				frame = mainWindow.requestAnimationFrame(() => {
					clearTimeout(timer);
					lift(workbench, fade && !this.projectHandoff && workbench.classList.contains('monaco-enable-motion'));
				});
			});
		};
		this._register(host.onDidChangeFocus(focused => {
			if (focused) {
				showPrimary();
				reveal(false);
			}
		}));
		const editorsReady = groups.whenRestored.then(() => {
			editorsRestored = true;
			showPrimary();
		});
		// Placing the blocks for the first time moves whole parts: that waits for Restored as before.
		const layoutReady = CedianWindowPlaces.hasPlaces(storage) ? editorsReady : Promise.all([lifecycle.when(LifecyclePhase.Restored), editorsReady]);
		void layoutReady.then(() => {
			restored = true;
			// A restored background project must not expedite its layout ahead of the visible one.
			if (host.hasFocus) {
				reveal(true);
			}
		}).catch(error => log.warn('Cedian could not restore the startup editors', error));
	}

	/** A selected project can take input as soon as its layout is ready. */
	finishOnHandoff(): void {
		this.projectHandoff = true;
		finishLift(this.layout.mainContainer);
	}
}
