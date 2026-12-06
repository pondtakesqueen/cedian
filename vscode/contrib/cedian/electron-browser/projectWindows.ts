/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { getWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { CURTAIN, LIFTING } from '../browser/blocks/curtain.js';
import { CedianCurtain } from '../browser/curtain.js';
import { revealTranscriptSearch } from '../browser/transcriptSearch.js';
import type { TranscriptSearchTarget } from '../browser/agent-pane/pane.js';

CommandsRegistry.registerCommand('cedian.showProject', (accessor, root: string, clickedAt: number = Date.now(), scrollLeft?: number, match?: TranscriptSearchTarget) =>
	accessor.get(INativeHostService).showProjectTab(root, clickedAt, scrollLeft, match));

CommandsRegistry.registerCommand('cedian.revealTranscriptSearch', revealTranscriptSearch);

CommandsRegistry.registerCommand('cedian.prewarmProject', (accessor, root: string) =>
	accessor.get(INativeHostService).prewarmProjectTab(root));

CommandsRegistry.registerCommand('cedian.closeProjectTab', (accessor, root: string, next?: string) =>
	accessor.get(INativeHostService).closeProjectTab(root, next));

/** Measures readiness in the incoming workbench, independently of the click driver and IPC reply. */
class CedianProjectHandoffTiming extends Disposable {
	constructor(
		@IEditorGroupsService groups: IEditorGroupsService,
		@IHostService host: IHostService,
		@IWorkbenchLayoutService layout: IWorkbenchLayoutService,
		@INativeHostService native: INativeHostService,
		@ILifecycleService lifecycle: ILifecycleService,
		@ILogService log: ILogService,
		@ICommandService commands: ICommandService,
	) {
		super();
		if (isMacintosh) {
			// The background restore queue uses the editor and workbench readiness.
			// The foreground also reports when the startup curtain stops blocking input.
			const workbench = layout.mainContainer;
			const notify = (revealed: boolean) => native.notifyProjectRestored(revealed)
				.catch(error => log.warn('Cedian could not report the restored project', error));
			const observer = new MutationObserver(() => {
				if (!workbench.classList.contains(CURTAIN) && !workbench.classList.contains(LIFTING)) {
					observer.disconnect();
					void notify(true);
				}
			});
			this._register(toDisposable(() => observer.disconnect()));
			void Promise.all([lifecycle.when(LifecyclePhase.Restored), groups.whenRestored]).then(() => {
				if (this._store.isDisposed) {
					return;
				}
				if (!workbench.classList.contains(CURTAIN) && !workbench.classList.contains(LIFTING)) {
					void notify(true);
				} else {
					void notify(false);
					observer.observe(workbench, { attributes: true, attributeFilter: ['class'] });
				}
			}).catch(error => log.warn('Cedian could not observe project startup', error));
		}
		const channel = 'vscode:cedianProjectHandoff';
		const prepareChannel = 'vscode:cedianPrepareProjectTab';
		const prepareTab = (_event: unknown, id: unknown, scrollLeft: unknown) => {
			if (typeof id !== 'number' || typeof scrollLeft !== 'number' || !Number.isFinite(scrollLeft)) {
				return;
			}
			const list = layout.mainContainer.querySelector<HTMLElement>('.cedian-project-tab-list');
			if (list) {
				list.scrollLeft = scrollLeft;
			}
			// Acknowledge after updating the detached workbench, before the native view is selected.
			void native.confirmProjectTabScroll(id);
		};
		let serial = 0;
		let frame = 0;
		const onHandoff = (_event: unknown, clickedAt: unknown, kind: unknown, match?: TranscriptSearchTarget) => {
			if (typeof clickedAt !== 'number' || !Number.isFinite(clickedAt) || (kind !== 'warm' && kind !== 'cold')) {
				return;
			}
			if (match && typeof match.thread === 'string' && typeof match.query === 'string'
				&& Number.isSafeInteger(match.block) && match.block >= 0) {
				void commands.executeCommand('cedian.revealTranscriptSearch', match)
					.catch(error => log.warn('Could not open the transcript search result', error));
			}
			if (kind === 'cold') {
				getWorkbenchContribution<CedianCurtain>(CedianCurtain.ID).finishOnHandoff();
			}
			const id = ++serial;
			mainWindow.cancelAnimationFrame(frame);
			void groups.whenRestored.then(() => {
				let readyOnLastFrame = false;
				const tick = () => {
					const elapsed = mainWindow.performance.timeOrigin + mainWindow.performance.now() - clickedAt;
					if (serial !== id || elapsed < 0 || elapsed > 15_000) {
						return;
					}
					const classes = layout.mainContainer.classList;
					const ready = host.hasFocus && !classes.contains(CURTAIN) && !classes.contains(LIFTING);
					if (ready && readyOnLastFrame) {
						log.info(`[cedian timing] project tab ${kind} click-to-ready ${Math.round(elapsed)} ms`);
						return;
					}
					readyOnLastFrame = ready;
					frame = mainWindow.requestAnimationFrame(tick);
				};
				if (serial === id) {
					frame = mainWindow.requestAnimationFrame(tick);
				}
			});
		};
		ipcRenderer.on(channel, onHandoff);
		ipcRenderer.on(prepareChannel, prepareTab);
		this._register(toDisposable(() => {
			serial++;
			mainWindow.cancelAnimationFrame(frame);
			ipcRenderer.removeListener(channel, onHandoff);
			ipcRenderer.removeListener(prepareChannel, prepareTab);
		}));
	}
}

registerWorkbenchContribution2('workbench.contrib.cedian.projectHandoffTiming', CedianProjectHandoffTiming, WorkbenchPhase.BlockRestore);
