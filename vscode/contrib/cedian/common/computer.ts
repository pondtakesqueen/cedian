/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Cedian. All rights reserved.
 *  Cedian's workbench contribution. Not part of VS Code; script/vscode/prepare copies it in.
 *--------------------------------------------------------------------------------------------*/

/**
 * Computer use (docs/specs/COMPUTER_USE_SPEC.md §10): the app starts cua-driver itself, as
 * Synara does, so macOS ties the Accessibility and Screen Recording grants to Cedian and lists
 * nothing else. The daemon finds the driver's socket in its state dir and hands it to runs.
 */

/** Where the driver listens: beside the daemon's socket, where the daemon looks for it. */
export const DRIVER_SOCKET = 'cua-driver.sock';

export interface ComputerSetting {
	enabled: boolean;
	/** An absolute path in place of the bundled `Contents/MacOS/cua-driver`. */
	driver?: string;
}

/** `desktop.computer` in ~/.cedia/settings.json: off unless `enabled` is exactly true. */
export function computerSetting(settings: unknown): ComputerSetting {
	const computer = (settings as { desktop?: { computer?: { enabled?: unknown; driver?: unknown } } } | undefined)?.desktop?.computer;
	const driver = typeof computer?.driver === 'string' && computer.driver.startsWith('/') ? computer.driver : undefined;
	return { enabled: computer?.enabled === true, ...(driver ? { driver } : {}) };
}

/** `cua-driver serve --embedded --socket <socket>` and its environment: no telemetry, no update check, gone with the app. */
export function driverLaunch(socket: string, stateDir: string, appPid: number): { args: string[]; env: Record<string, string> } {
	return {
		args: ['serve', '--embedded', '--socket', socket],
		env: {
			CUA_DRIVER_EMBEDDED: '1',
			CUA_DRIVER_PERMISSION_MODE: 'standard',
			CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
			CUA_DRIVER_RS_UPDATE_CHECK: '0',
			CUA_DRIVER_PARENT_LIVENESS_STDIN: '1',
			CUA_DRIVER_EMBEDDED_HOST_PID: String(appPid),
			CUA_DRIVER_RS_HOME: `${stateDir}/cua-driver`,
		},
	};
}
