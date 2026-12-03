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
import { canPark, PARK_AFTER_MS } from '../common/park.js';

/** How often a workbench with nothing to lose offers to be parked. */
const CHECK_MS = 60_000;

/**
 * Each project tab keeps a whole workbench loaded behind the selected one. A workbench with
 * nothing to lose offers to close; the main process (patch 0033) accepts only once it has been
 * behind another tab for PARK_AFTER_MS, since only main knows which tab is selected (the page's
 * visibilityState stays "visible"). Its tab stays and a click opens it again. Main refuses for
 * the selected project, so a hidden app (Cmd+H) parks nothing it shows.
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
		let asking = false;
		const check = () => {
			if (asking || !canPark({ dirty: workingCopies.hasDirty, terminals: terminals.instances.length, debugging: debug.state !== State.Inactive })) {
				return;
			}
			asking = true;
			native.parkProjectTab(PARK_AFTER_MS).then(parked => {
				if (parked) {
					log.info(`[cedian] parked a project hidden ${PARK_AFTER_MS / 60_000} min or more`);
				}
			}, error => log.warn('Cedian could not park a hidden project', error)).finally(() => { asking = false; });
		};
		const timer = mainWindow.setInterval(check, CHECK_MS);
		this._register(toDisposable(() => mainWindow.clearInterval(timer)));
	}
}

registerWorkbenchContribution2(CedianParkProject.ID, CedianParkProject, WorkbenchPhase.Eventually);
