/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, spawn } from 'child_process';
import { existsSync, readFileSync, rmSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { computerSetting, driverLaunch, DRIVER_SOCKET } from '../common/computer.js';

/**
 * The app's one cua-driver, started when the owner has computer use on and stopped when they turn
 * it off or the app quits. Checked each time a window connects, so a change in settings holds from
 * the next window. Its stdin is a pipe the driver watches: if the app dies, the driver exits.
 */
export class ComputerDriver extends Disposable {

	private child: ChildProcess | undefined;

	constructor(private readonly stateDir: string) {
		super();
		this._register({ dispose: () => this.stop() });
	}

	check(): void {
		if (process.platform !== 'darwin') {
			return;
		}
		const setting = computerSetting(readSettings());
		if (!setting.enabled) {
			this.stop();
			return;
		}
		if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
			return;
		}
		const binary = setting.driver ?? join(dirname(process.execPath), 'cua-driver');
		if (!existsSync(binary)) {
			console.error(`[cedian] computer use is on but there is no cua-driver at ${binary}`);
			return;
		}
		const socket = join(this.stateDir, DRIVER_SOCKET);
		rmSync(socket, { force: true });
		const { args, env } = driverLaunch(socket, this.stateDir, process.pid);
		try {
			const child = spawn(binary, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
			child.on('error', error => console.error(`[cedian] could not start cua-driver: ${error.message}`));
			child.on('exit', () => rmSync(socket, { force: true }));
			this.child = child;
		} catch (error) {
			console.error(`[cedian] could not start cua-driver: ${error}`);
		}
	}

	private stop(): void {
		this.child?.kill();
		this.child = undefined;
	}
}

function readSettings(): unknown {
	const home = process.env.CEDIA_HOME ?? join(homedir(), '.cedia');
	try {
		return JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
	} catch {
		return undefined;
	}
}
