/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { IDebugService, State } from '../../debug/common/debug.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { shouldPark } from '../common/park.js';

/** How often a hidden workbench asks itself whether it can be parked. */
const CHECK_MS = 60_000;

/**
 * Each project tab keeps a whole workbench loaded behind the selected one. One hidden for
 * PARK_AFTER_MS with nothing to lose asks the main process to close it (patch 0033); its tab
 * stays and a click opens it again. The main process refuses for the selected project, so a
 * hidden app (Cmd+H) parks nothing it shows.
 */
class CedianParkProject extends Disposable {
	static readonly ID = 'workbench.contrib.cedian.parkProject';

	constructor(
		@INativeHostService native: INativeHostService,
		@IWorkingCopyService workingCopies: IWorkingCopyService,
		@ITerminalService terminals: ITerminalService,
		@IDebugService debug: IDebugService,
		@ILogService log: ILogService,
	) {
		super();
		if (!isMacintosh) {
			return;
		}
		const doc = mainWindow.document;
		let hiddenSince = doc.visibilityState === 'hidden' ? Date.now() : undefined;
		const onVisibility = () => {
			hiddenSince = doc.visibilityState === 'hidden' ? (hiddenSince ?? Date.now()) : undefined;
		};
		doc.addEventListener('visibilitychange', onVisibility);
		let asking = false;
		const check = () => {
			const state = {
				hiddenSince,
				now: Date.now(),
				dirty: workingCopies.hasDirty,
				terminals: terminals.instances.length,
				debugging: debug.state !== State.Inactive,
			};
			if (asking || !shouldPark(state)) {
				return;
			}
			asking = true;
			native.parkProjectTab().then(parked => {
				if (parked) {
					log.info(`[cedian] parked a project hidden ${Math.round((state.now - (state.hiddenSince ?? state.now)) / 60_000)} min`);
				}
			}, error => log.warn('Cedian could not park a hidden project', error)).finally(() => { asking = false; });
		};
		const timer = mainWindow.setInterval(check, CHECK_MS);
		this._register(toDisposable(() => {
			mainWindow.clearInterval(timer);
			doc.removeEventListener('visibilitychange', onVisibility);
		}));
	}
}

registerWorkbenchContribution2(CedianParkProject.ID, CedianParkProject, WorkbenchPhase.Eventually);
