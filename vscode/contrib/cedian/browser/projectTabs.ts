/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { toAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { isRecentFolder, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { IDebugService, State } from '../../debug/common/debug.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { GettingStartedInput } from '../../welcomeGettingStarted/browser/gettingStartedInput.js';
import { canPark } from '../common/park.js';
import { CedianAgentInput } from './agentEditor.js';
import { cacheText, nextAfterClose, projectName, projectPickerOrder, projectsOf, projectTabs, tabsFromCache, withoutProject, withProject, type ProjectTab } from './agent-pane/project-tabs.js';
import { snapshotNode, SPLASH_KEY, splashText } from './agent-pane/splash.js';
import { CURTAIN, LIFTING } from './blocks/curtain.js';
import { ICedianDaemonService } from './daemonService.js';
import { CedianPanes } from './panes.js';
import type { ThreadInfo } from './protocol/wire.js';
import { addRoot, desktopOf, rootsOf, type Desktop } from './settings/desktop.js';

/**
 * The project tabs at the left of the title bar, as in the prototype: the person's projects
 * (`desktop.projects`, src/agent-pane/project-tabs.ts), each with what needs the person and what is
 * at work there, from the daemon's thread list for that folder. A tab opens its project in this
 * window; its × takes it off the bar (this window's own moves to the next tab first). The + after
 * them opens another project or adds a repo to this one (`desktop.roots`). The folder a window
 * opens joins the bar. VS Code's title bar menus all sit on its right, so the tabs are a row of
 * their own at the start of its left side. The first visit loads a workbench. Returning to it
 * selects the live workbench. Until the daemon answers, the tabs are drawn
 * from what the last workbench drew. Before the workbench is drawn, the splash draws them
 * from the snapshot the last window left (src/agent-pane/splash.ts,
 * vscode/patches/0020-cedian-splash.patch).
 */
/** The tabs as the last window drew them (tabsFromCache). */
const CACHE_KEY = 'cedian.projectTabs';
/**
 * How long the pointer rests on another project's tab before that project starts loading behind
 * this one: long enough that a pointer crossing the bar loads nothing, short against the ~1 s a
 * first visit takes. A press starts it at once.
 */
const PREWARM_DWELL_MS = 120;

function updateBadge(button: Element, kind: 'needs' | 'working', count: number): void {
	let badge = button.querySelector(`.count.${kind}`);
	if (!count) {
		badge?.remove();
		return;
	}
	if (!badge) {
		badge = $(`span.count.${kind}`);
		const next = button.querySelector(kind === 'needs' ? '.count.working, .close' : '.close');
		button.insertBefore(badge, next);
	}
	const text = count > 99 ? '99+' : String(count);
	const label = `${count} ${kind === 'needs' ? 'need you' : 'working'}`;
	if (badge.textContent !== text) {
		badge.textContent = text;
	}
	if (badge.getAttribute('aria-label') !== label) {
		badge.setAttribute('aria-label', label);
	}
}

export class CedianProjectTabs extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.cedian.projectTabs';

	private readonly threads = new Map<string, readonly ThreadInfo[]>();
	/** `desktop` as the daemon last sent it; undefined until its first notice. */
	private desktop?: Desktop;
	private shownStructure = '';
	private shownCounts = '';
	private snapshotFrame?: number;
	private revealBeforeSnapshot = false;
	private closing = false;
	private row?: HTMLElement;
	private list?: HTMLElement;
	private readonly watched = new Set<string>();
	private prewarmTimer?: ReturnType<typeof setTimeout>;
	private readonly pickerWarmup = this._register(new MutableDisposable());
	private pickerWarmupUsed = false;
	private readonly startupPicker: boolean;
	private readonly wire: ReturnType<typeof CedianPanes.wire>;
	/** What the last window drew, until the daemon has said what this one draws. */
	private readonly cached: ProjectTab[] | undefined;

	constructor(
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IHostService private readonly host: IHostService,
		@IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@INotificationService private readonly notifications: INotificationService,
		@ICedianDaemonService private readonly daemon: ICedianDaemonService,
		@IStorageService private readonly storage: IStorageService,
		@ICommandService private readonly commands: ICommandService,
		@INativeWorkbenchEnvironmentService environment: INativeWorkbenchEnvironmentService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ILogService private readonly log: ILogService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IWorkspacesService private readonly workspaces: IWorkspacesService,
	) {
		super();
		this._register(toDisposable(() => {
			if (this.snapshotFrame !== undefined) {
				mainWindow.cancelAnimationFrame(this.snapshotFrame);
			}
			clearTimeout(this.prewarmTimer);
		}));
		const current = this.current();
		this.startupPicker = isMacintosh && Boolean(environment.window.isInitialStartup) && !environment.remoteAuthority && !current;
		this.cached = tabsFromCache(storage.get(CACHE_KEY, StorageScope.APPLICATION), current);
		if (this.startupPicker) {
			const curtain = new MutationObserver(() => this.queuePickerWarmup());
			curtain.observe(this.layout.mainContainer, { attributeFilter: ['class'] });
			this._register(toDisposable(() => curtain.disconnect()));
			this._register(host.onDidChangeFocus(() => this.queuePickerWarmup()));
			const detached = () => this.releaseStartupPicker();
			ipcRenderer.on('vscode:cedianStartupPickerDetached', detached);
			this._register(toDisposable(() => ipcRenderer.removeListener('vscode:cedianStartupPickerDetached', detached)));
		}
		const wire = this.wire = CedianPanes.wire(daemon.client);
		this._register({ dispose: () => wire.dispose() });
		this._register({
			dispose: wire.onAny(n => {
				if (n.kind === 'threads') {
					this.threads.set(n.cwd, n.threads);
					this.show();
				}
			})
		});
		this._register(toDisposable(daemon.client.on('settings', notice => {
			const first = !this.desktop;
			this.desktop = desktopOf(notice.desktop);
			// The folder this window opened is one of the person's projects from now on.
			const current = this.current();
			const joined = first && current ? withProject(projectsOf(this.desktop), current) : undefined;
			if (joined) {
				this.writeProjects(joined);
			}
			this.show();
			this.queuePickerWarmup();
		})));
		daemon.client.request({ op: 'settings' });
		// A working project's dot pulses only while the window has the focus: no work for a window
		// in the background.
		const focus = (on: boolean) => this.layout.mainContainer.classList.toggle('cedian-window-blurred', !on);
		this._register(host.onDidChangeFocus(focus));
		focus(host.hasFocus);
		this.show();
		// The contributions start before the title bar is drawn; the first layout is when it is there.
		this._register(Event.once(layout.onDidLayoutMainContainer)(() => this.show()));
		this._register(layout.onDidLayoutMainContainer(() => this.revealSelected()));
	}

	private revealSelected(): void {
		const list = this.list;
		const selected = list?.querySelector('.cedian-project-tab.on');
		if (!list || !selected) {
			return;
		}
		const viewport = list.getBoundingClientRect();
		const tab = selected.getBoundingClientRect();
		// A pointer can select a partially visible tab. Keep it under the pointer on handoff.
		if (tab.right <= viewport.left) {
			list.scrollLeft += tab.left - viewport.left;
		} else if (tab.left >= viewport.right) {
			list.scrollLeft += tab.right - viewport.right;
		}
	}

	private queueSnapshot(revealSelection = false): void {
		this.revealBeforeSnapshot ||= revealSelection;
		this.snapshotFrame ??= mainWindow.requestAnimationFrame(() => {
			this.snapshotFrame = undefined;
			if (this.revealBeforeSnapshot && !this.list?.contains(this.list.ownerDocument.activeElement)) {
				this.revealSelected();
			}
			this.revealBeforeSnapshot = false;
			this.saveSplash();
		});
	}

	/**
	 * Leaves the tabs as drawn for the next window's splash: the row's boxes and where it sits, and the
	 * backgrounds under it. Taken again as the person picks a tab, so the splash shows the one picked.
	 */
	private saveSplash(): void {
		const row = this.row;
		const titlebar = this.layout.getContainer(mainWindow, Parts.TITLEBAR_PART);
		if (!row?.isConnected || !titlebar) {
			return;
		}
		const box = row.getBoundingClientRect();
		const styleOf = (el: Element) => mainWindow.getComputedStyle(el);
		const node = box.width ? snapshotNode(row, styleOf) : undefined;
		if (!node) {
			return;
		}
		try {
			mainWindow.localStorage.setItem(SPLASH_KEY, splashText({
				background: styleOf(this.layout.mainContainer).backgroundColor,
				titleBackground: styleOf(titlebar).backgroundColor,
				top: box.top,
				left: box.left,
				height: box.height,
				row: node,
			}));
		} catch {
			// No splash snapshot: the next window starts with VS Code's own splash.
		}
	}

	private current(): string | undefined {
		const folder = this.workspace.getWorkspace().folders[0];
		return folder && folder.uri.scheme === 'file' ? folder.uri.fsPath : undefined;
	}

	private projects(): string[] {
		return this.desktop ? projectsOf(this.desktop) : [];
	}

	private tabs(): ProjectTab[] {
		const current = this.current();
		if (!this.desktop) {
			return this.cached ?? projectTabs(current, [], this.threads);
		}
		// A project whose threads the daemon hasn't sent yet keeps the counts the last window drew.
		return projectTabs(current, this.projects(), this.threads).map(tab => {
			const last = this.threads.has(tab.root) ? undefined : this.cached?.find(c => c.root === tab.root);
			return last ? { ...tab, needs: last.needs, working: last.working } : tab;
		});
	}

	/** Asks the daemon to keep `projects` as `desktop.projects`; until its notice, it is what is kept. */
	private writeProjects(projects: string[]): void {
		this.desktop = { ...this.desktop, projects };
		this.daemon.client.request({ op: 'set_desktop', key: 'projects', value: projects });
		this.show();
	}

	private async showProject(root: string, clickedAt = Date.now()): Promise<void> {
		this.pickerWarmupUsed = true;
		this.pickerWarmup.clear();
		const list = this.list;
		const scrollLeft = list && list.scrollWidth > list.clientWidth ? list.scrollLeft : undefined;
		await this.commands.executeCommand('cedian.showProject', root, clickedAt, scrollLeft);
	}

	/** The startup picker can prepare one likely destination while it is visible and idle. */
	private queuePickerWarmup(): void {
		if (!this.startupPicker || this.pickerWarmupUsed || this.pickerWarmup.value || this.current() || !this.host.hasFocus || !this.desktop) {
			return;
		}
		const classes = this.layout.mainContainer.classList;
		if (classes.contains(CURTAIN) || classes.contains(LIFTING) || !this.projects().length) {
			return;
		}
		this.pickerWarmup.value = runWhenWindowIdle(mainWindow, () => {
			this.pickerWarmup.clear();
			const root = this.projects()[0];
			if (root && this.host.hasFocus && !this.current()) {
				this.pickerWarmupUsed = true;
				this.prewarm(root);
			}
		}, 250);
	}

	private releaseStartupPicker(): void {
		this.instantiation.invokeFunction(accessor => {
			if (this.current() || !accessor.get(IEditorService).editors.every(editor =>
				editor instanceof GettingStartedInput || (editor instanceof CedianAgentInput && !editor.thread))) {
				return;
			}
			if (canPark({
				dirty: accessor.get(IWorkingCopyService).hasDirty,
				terminals: accessor.get(ITerminalService).instances.length,
				debugging: accessor.get(IDebugService).state !== State.Inactive,
			})) {
				// Native checks that another view is selected before closing this one.
				void accessor.get(INativeHostService).parkProjectTab(0).catch(error => this.log.warn('Could not release the startup project picker', error));
			}
		});
	}

	/** Starts loading another project's workbench behind this one (vscode/patches/0032-cedian-prewarm-project-tab.patch). */
	private prewarm(root: string): void {
		clearTimeout(this.prewarmTimer);
		this.prewarmTimer = undefined;
		if (this.closing) {
			return;
		}
		// Each hover asks again: one the main process closed after its wait (0032) loads anew, and a
		// loaded one only restarts that wait. A failed prewarm leaves the click to report the error.
		this.commands.executeCommand('cedian.prewarmProject', root).catch(() => { });
	}

	private queuePrewarm(root: string): void {
		clearTimeout(this.prewarmTimer);
		this.prewarmTimer = setTimeout(() => this.prewarm(root), PREWARM_DWELL_MS);
	}

	/** Keep the closing project available for confirmation dialogs. */
	private async close(tab: ProjectTab, tabs: readonly ProjectTab[]): Promise<void> {
		const next = tab.on ? nextAfterClose(tabs, tab.root) : undefined;
		if (this.closing || (tab.on && !next)) {
			return;
		}
		this.closing = true;
		const original = this.projects();
		try {
			this.writeProjects(withoutProject(this.projects(), tab.root));
			const closed = await this.commands.executeCommand<boolean>('cedian.closeProjectTab', tab.root, next);
			if (!closed) {
				this.restoreProject(tab.root, original.indexOf(tab.root));
			}
		} catch (error) {
			this.restoreProject(tab.root, original.indexOf(tab.root));
			this.notifications.error(error);
		} finally {
			this.closing = false;
		}
	}

	private restoreProject(root: string, index: number): void {
		const projects = this.projects();
		if (index >= 0 && !projects.includes(root)) {
			this.writeProjects([...projects.slice(0, index), root, ...projects.slice(index)]);
		}
	}

	/** A folder picked in the system's dialog, or undefined when the person cancels. */
	private async pickFolder(title: string): Promise<string | undefined> {
		const picked = await this.dialogs.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title, openLabel: 'Choose' });
		const uri = picked?.[0];
		return uri && uri.scheme === 'file' ? uri.fsPath : undefined;
	}

	/** Opens a project in this window, adding its tab. */
	private async openProject(): Promise<void> {
		const root = await this.pickFolder('Open project');
		if (!root) {
			return;
		}
		const joined = withProject(this.projects(), root);
		if (joined) {
			this.writeProjects(joined);
		}
		if (root !== this.current()) {
			try {
				await this.showProject(root);
			} catch (error) {
				this.notifications.error(error);
			}
		}
	}

	/** Adds a git repository to this window's project as one more root (Settings → Roots does the same). */
	private async addRepo(): Promise<void> {
		const primary = this.current();
		if (!primary || !this.desktop) {
			return;
		}
		const path = await this.pickFolder(`Add a repo to ${projectName(primary)}`);
		if (!path) {
			return;
		}
		const isRepo = await this.files.exists(joinPath(URI.file(path), '.git')).catch(() => false);
		const result = addRoot(this.desktop, primary, path, isRepo);
		if ('error' in result) {
			this.notifications.warn(result.error);
			return;
		}
		this.desktop = { ...this.desktop, roots: result.roots };
		this.daemon.client.request({ op: 'set_desktop', key: 'roots', value: result.roots });
		this.notifications.info(`Added ${path} to this project's repos`);
		this.show();
	}

	async switchProject(): Promise<void> {
		const history = await this.workspaces.getRecentlyOpened().catch(error => {
			this.log.warn('Could not read recent projects', error);
			return undefined;
		});
		const recent = (history?.workspaces ?? []).filter(isRecentFolder)
			.filter(entry => !entry.remoteAuthority && entry.folderUri.scheme === 'file')
			.map(entry => entry.folderUri.fsPath);
		const items: (IQuickPickItem & { root?: string })[] = projectPickerOrder(this.tabs(), recent).map(tab => ({
			label: tab.name,
			description: tab.root,
			detail: tab.on ? localize('cedian.currentProject', "Current project") : undefined,
			root: tab.root,
		}));
		items.push({ label: localize('cedian.openProjectFolder', "Open Folder…"), alwaysShow: true });
		const picked = await this.quickInput.pick(items, {
			placeHolder: localize('cedian.switchProject.placeholder', "Find a project by name or path"),
			matchOnDescription: true,
		});
		if (!picked) return;
		try {
			if (!picked.root) await this.openProject();
			else if (picked.root !== this.current()) await this.showProject(picked.root);
		} catch (error) {
			this.notifications.error(error);
		}
	}

	private addMenu(anchor: HTMLElement): void {
		this.menus.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				toAction({ id: 'cedian.switchProject', label: localize('cedian.switchProject', "Switch Project…"), run: () => this.switchProject() }),
				toAction({ id: 'cedian.projectTabs.open', label: 'Open Project…', run: () => this.openProject() }),
				toAction({ id: 'cedian.projectTabs.addRepo', label: 'Add Repo to This Project…', enabled: !!this.current() && !!this.desktop, run: () => this.addRepo() }),
			],
		});
	}

	/** Keeps a live strip intact when only thread counts change. */
	private show(): void {
		const tabs = this.tabs();
		const current = this.current();
		const roots = current && this.desktop ? rootsOf(this.desktop, current) : [];
		const left = this.layout.getContainer(mainWindow, Parts.TITLEBAR_PART)?.querySelector<HTMLElement>('.titlebar-left');
		if (!left) {
			return;
		}
		const structure = JSON.stringify([current, tabs.map(tab => tab.root), roots]);
		const counts = cacheText(tabs);
		const list = this.list;
		const mounted = this.row?.parentElement === left && list?.parentElement === this.row;
		const sameTabs = mounted && list && structure === this.shownStructure;
		if (sameTabs && counts === this.shownCounts) {
			return;
		}
		this.shownStructure = structure;
		this.shownCounts = counts;
		if (this.desktop) {
			this.storage.store(CACHE_KEY, counts, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		if (sameTabs) {
			for (const [index, tab] of tabs.entries()) {
				const button = list.children[index];
				updateBadge(button, 'needs', tab.needs);
				updateBadge(button, 'working', tab.working);
			}
			this.queueSnapshot();
			return;
		}
		for (const tab of tabs) {
			if (!this.watched.has(tab.root)) {
				this.watched.add(tab.root);
				this.wire.request({ op: 'threads', cwd: tab.root });
			}
		}
		if (!mounted || !this.list) {
			this.row?.remove();
			this.row = append(left, $('.cedian-project-tabs'));
			this.list = append(this.row, $('.cedian-project-tab-list'));
			this.list.setAttribute('role', 'tablist');
			this.list.setAttribute('aria-label', 'Projects');
			const add = append(this.row, $<HTMLButtonElement>('button.cedian-project-add'));
			add.type = 'button';
			add.textContent = '+';
			add.title = 'Open a project or add a repo';
			add.setAttribute('aria-label', add.title);
			add.addEventListener('click', () => this.addMenu(add));
		}
		const activeElement = this.list.ownerDocument.activeElement;
		const focusedRoot = this.list.contains(activeElement) ? (activeElement as HTMLElement).dataset.projectRoot : undefined;
		const focusRoot = tabs.some(tab => tab.root === focusedRoot) ? focusedRoot : current ?? tabs[0]?.root;
		clearNode(this.list);
		const buttons: HTMLButtonElement[] = [];
		const closable = tabs.length > 1;
		for (const tab of tabs) {
			const button = append(this.list, $<HTMLButtonElement>('button.cedian-project-tab'));
			buttons.push(button);
			button.type = 'button';
			button.dataset.projectRoot = tab.root;
			button.tabIndex = tab.root === focusRoot ? 0 : -1;
			button.setAttribute('role', 'tab');
			button.setAttribute('aria-selected', String(tab.on));
			// This window's tab names every repo the project works in.
			button.title = tab.on && roots.length > 1 ? roots.join('\n') : tab.root;
			button.classList.toggle('on', tab.on);
			append(button, $('span.name')).textContent = tab.name;
			updateBadge(button, 'needs', tab.needs);
			updateBadge(button, 'working', tab.working);
			if (closable) {
				const x = append(button, $('span.close', { role: 'button', 'aria-label': `Close ${tab.name}`, title: 'Close project tab' }));
				x.textContent = '×';
				// Closing a tab never loads its project first.
				x.addEventListener('pointerenter', () => {
					clearTimeout(this.prewarmTimer);
					this.prewarmTimer = undefined;
				});
				x.addEventListener('click', e => {
					e.stopPropagation();
					void this.close(tab, tabs);
				});
			}
			if (!tab.on) {
				button.addEventListener('pointerenter', () => this.queuePrewarm(tab.root));
				button.addEventListener('pointerleave', () => {
					clearTimeout(this.prewarmTimer);
					this.prewarmTimer = undefined;
				});
			}
			button.addEventListener('mousedown', event => {
				if (!tab.on && event.button === 0) {
					if (!(event.target instanceof Element && event.target.closest('.close'))) {
						this.prewarm(tab.root);
					}
					// A pointer switch can leave the editor focused in the workbench we are hiding.
					event.preventDefault();
				}
			});
			button.addEventListener('click', event => {
				if (!tab.on) {
					// Reuse the last drawn splash instead of reading styles and writing storage on a click.
					const clickedAt = mainWindow.performance.timeOrigin + event.timeStamp;
					const focused = button.ownerDocument.activeElement;
					if (focused instanceof HTMLElement && this.list?.contains(focused)) {
						// The inactive workbench keeps its DOM focus. Restore its selected tab as
						// the Tab stop so it never reappears with focus on a different project.
						const selected = buttons.find(candidate => candidate.classList.contains('on'));
						focused.tabIndex = -1;
						if (selected) {
							selected.tabIndex = 0;
						}
						if (event.detail === 0 && selected) {
							selected.focus({ preventScroll: true });
						} else {
							focused.blur();
						}
					}
					void this.showProject(tab.root, clickedAt).catch(error => this.notifications.error(error));
				}
			});
			// A middle click closes, as on a browser tab; Delete does from the keyboard.
			button.addEventListener('auxclick', e => {
				if (e.button === 1 && closable) {
					e.preventDefault();
					void this.close(tab, tabs);
				}
			});
			button.addEventListener('keydown', e => {
				if ((e.key === 'Delete' || e.key === 'Backspace') && closable) {
					e.preventDefault();
					void this.close(tab, tabs);
					return;
				}
				if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
					return;
				}
				const index = buttons.indexOf(button);
				const last = buttons.length - 1;
				let next: number;
				switch (e.key) {
					case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
					case 'ArrowRight': next = index === last ? 0 : index + 1; break;
					case 'Home': next = 0; break;
					case 'End': next = last; break;
					default: return;
				}
				e.preventDefault();
				button.tabIndex = -1;
				buttons[next].tabIndex = 0;
				buttons[next].focus();
				if (!tabs[next].on) {
					this.queuePrewarm(tabs[next].root);
				} else {
					clearTimeout(this.prewarmTimer);
					this.prewarmTimer = undefined;
				}
			});
		}
		if (focusedRoot) {
			buttons.find(button => button.tabIndex === 0)?.focus();
		}
		this.queueSnapshot(true);
	}
}
