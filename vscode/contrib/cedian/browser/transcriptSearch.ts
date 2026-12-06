/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import type { TranscriptSearchTarget } from './agent-pane/pane.js';
import { ICedianDaemonService } from './daemonService.js';
import { CedianPanes } from './panes.js';
import { projectFolder } from './projectFolder.js';
import type { TranscriptHit } from './protocol/wire.js';
import { centerPane, ensureCenter } from './threadsView.js';

type SearchItem = IQuickPickItem & ({ thread: string } | { hit: TranscriptHit; query: string });
const HINT = localize('cedian.transcriptSearch.hint', "Type at least two characters to search saved messages");
let searchSequence = 0;

export async function revealTranscriptSearch(accessor: ServicesAccessor, target: TranscriptSearchTarget): Promise<void> {
	const editors = accessor.get(IEditorService);
	const groups = accessor.get(IEditorGroupsService);
	await groups.whenRestored;
	const pane = await ensureCenter(editors, groups, target.thread);
	pane?.revealTranscriptSearch(target);
}

/** Existing thread titles stay available immediately. Message results arrive from the local daemon. */
export function searchThreads(accessor: ServicesAccessor): void {
	const quick = accessor.get(IQuickInputService);
	const commands = accessor.get(ICommandService);
	const editor = accessor.get(IEditorService);
	const groups = accessor.get(IEditorGroupsService);
	const notify = accessor.get(INotificationService);
	const daemon = accessor.get(ICedianDaemonService).client;
	const cwd = projectFolder(accessor.get(IWorkspaceContextService))?.uri.fsPath;
	const localPane = centerPane() ?? CedianPanes.current;
	const local: SearchItem[] = localPane?.searchItems().map(item => ({ ...item, thread: item.id })) ?? [];
	const picker = quick.createQuickPick<SearchItem>({ useSeparators: true });
	const store = new DisposableStore();
	let pending: { id: string; query: string } | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const cancel = () => {
		clearTimeout(timer);
		timer = undefined;
		if (pending && daemon.connection === 'connected') {
			daemon.request({ op: 'cancel_transcript_search', id: pending.id });
		}
		pending = undefined;
	};

	picker.placeholder = localize('cedian.transcriptSearch.placeholder', "Search threads and messages across projects");
	picker.ariaLabel = picker.placeholder;
	picker.matchOnDescription = true;
	picker.matchOnDetail = true;
	picker.sortByLabel = false;
	picker.prompt = HINT;
	picker.items = local;
	store.add(toDisposable(daemon.on('transcript_search', notice => {
		if (!pending || pending.id !== notice.id) return;
		const query = pending.query;
		pending = undefined;
		picker.busy = false;
		picker.prompt = notice.error ?? (notice.partial
			? localize('cedian.transcriptSearch.partial', "Some saved history was outside this search. Try a more specific phrase.")
			: notice.hits.length ? undefined : localize('cedian.transcriptSearch.none', "No matching messages in saved history"));
		const hits: SearchItem[] = notice.hits.map(hit => ({
			label: hit.title,
			description: hit.cwd,
			detail: hit.snippet,
			alwaysShow: true,
			hit,
			query,
		}));
		picker.items = hits.length ? [...local, { type: 'separator', label: localize('cedian.transcriptSearch.messages', "Messages") }, ...hits] : local;
	})));
	store.add(toDisposable(daemon.onConnection(state => {
		if (!pending || state === 'connected') return;
		cancel();
		picker.busy = false;
		picker.prompt = localize('cedian.transcriptSearch.offline', "Saved history is temporarily unavailable");
	})));
	store.add(picker.onDidChangeValue(value => {
		cancel();
		picker.items = local;
		picker.busy = false;
		const query = value.trim().replace(/\s+/gu, ' ');
		const length = [...query].length;
		if (length < 2) {
			picker.prompt = HINT;
			return;
		}
		if (length > 160) {
			picker.prompt = localize('cedian.transcriptSearch.long', "Use a phrase of up to 160 characters");
			return;
		}
		picker.prompt = undefined;
		timer = setTimeout(() => {
			timer = undefined;
			if (daemon.connection !== 'connected') {
				picker.prompt = localize('cedian.transcriptSearch.offline', "Saved history is temporarily unavailable");
				return;
			}
			pending = { id: String(++searchSequence), query };
			picker.busy = true;
			daemon.request({ op: 'search_transcripts', id: pending.id, query, cwd });
		}, 220);
	}));
	store.add(picker.onDidAccept(() => {
		const picked = picker.selectedItems[0] ?? picker.activeItems[0];
		if (!picked) return;
		picker.hide();
		const open = async () => {
			if ('hit' in picked) {
				const { thread, block } = picked.hit;
				const target: TranscriptSearchTarget = { thread, block, query: picked.query };
				if (picked.hit.cwd !== cwd) {
					await commands.executeCommand('cedian.showProject', picked.hit.cwd, Date.now(), undefined, target);
				} else {
					const pane = await ensureCenter(editor, groups, thread);
					pane?.revealTranscriptSearch(target);
				}
			} else {
				localPane?.pick(picked.thread);
			}
		};
		void open().catch(error => notify.error(error));
	}));
	store.add(picker.onDidHide(() => {
		cancel();
		store.dispose();
		picker.dispose();
	}));
	picker.show();
}
