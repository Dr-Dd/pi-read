/** Whether install.sh's opt-in automatic approval marker is installed and trustworthy. */

import { lstatSync, type Stats } from "node:fs";
import { AUTO_APPROVE_PATH } from "./config.ts";

/** The file data the marker check needs; tests replace it. */
export type AutoApproveStat = Pick<Stats, "isFile" | "uid" | "mode">;

/**
 * The mode is on only for a regular file owned by root and not writable by group or other. The
 * marker lives in a root-owned directory so the agent, which runs as the user, cannot create it:
 * a user-owned or group/other-writable file must not switch approval off.
 */
export function autoApproveEnabled(
	path = AUTO_APPROVE_PATH,
	stat: (path: string) => AutoApproveStat = lstatSync,
): boolean {
	try {
		const s = stat(path);
		return s.isFile() && s.uid === 0 && (s.mode & 0o022) === 0;
	} catch {
		return false;
	}
}
