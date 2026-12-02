import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AUTO_APPROVE_PATH } from "../src/config.ts";

const run = promisify(execFile);

// install.sh writes the marker the extension reads to decide whether automatic approval is on.
test("install.sh and the extension agree on the automatic-approval marker path", async () => {
	const install = fileURLToPath(new URL("../install.sh", import.meta.url));
	const { stdout } = await run("bash", ["-c", 'source "$1" && printf %s "$AUTO_APPROVE_DEST"', "_", install]);
	assert.notEqual(stdout, "");
	assert.equal(stdout, AUTO_APPROVE_PATH);
});
