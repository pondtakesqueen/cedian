/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import Severity from '../../../../base/common/severity.js';
import { INotificationHandle, INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ICedianDaemonService } from './daemonService.js';
import { settingsProblem } from './daemon-client/settings-problem.js';

/**
 * cedia's settings file stopped reading (the daemon looks each second, crate::settings_health):
 * a notification that stays until the file reads again, with a button to open it (spec §8.4,
 * needs action). cedia fails every run until then, so it says so.
 */
export class CedianSettingsHealth extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.cedianSettingsHealth';
	private shown: { message: string; handle: INotificationHandle } | undefined;

	constructor(
		@ICedianDaemonService daemon: ICedianDaemonService,
		@INotificationService private readonly notifications: INotificationService,
		@IEditorService private readonly editors: IEditorService,
	) {
		super();
		this._register(toDisposable(daemon.client.on('error', notice => {
			if (notice.settings && !notice.thread) {
				this.show(notice.message);
			}
		})));
		// The file reads again: the daemon sends the settings it now holds.
		this._register(toDisposable(daemon.client.on('settings', () => this.clear())));
		this._register(toDisposable(() => this.clear()));
	}

	private show(raw: string): void {
		const problem = settingsProblem(raw);
		// Other settings-page errors (an MCP change it could not make) name no settings file.
		if (!problem.path || this.shown?.message === problem.message) {
			return;
		}
		this.clear();
		const path = problem.path;
		const handle = this.notifications.prompt(Severity.Error, problem.message, [{
			label: 'Open settings.json',
			run: () => { void this.editors.openEditor({ resource: URI.file(path), options: { pinned: true } }); },
		}], { sticky: true });
		this.shown = { message: problem.message, handle };
	}

	private clear(): void {
		this.shown?.handle.close();
		this.shown = undefined;
	}
}
