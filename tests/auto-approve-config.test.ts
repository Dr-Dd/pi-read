import assert from "node:assert/strict";
import test from "node:test";
import { type AutoApproveStat, autoApproveEnabled } from "../src/auto-approve.ts";

function marker(overrides: Partial<AutoApproveStat> = {}): AutoApproveStat {
	return { isFile: () => true, uid: 0, mode: 0o100644, ...overrides };
}

function statting(value: AutoApproveStat | Error) {
	return () => {
		if (value instanceof Error) throw value;
		return value;
	};
}

test("a root-owned regular 0644 marker turns automatic approval on", () => {
	assert.equal(autoApproveEnabled("/marker", statting(marker())), true);
});

test("a missing marker leaves automatic approval off", () => {
	assert.equal(autoApproveEnabled("/marker", statting(new Error("ENOENT"))), false);
});

test("a marker owned by another user leaves automatic approval off", () => {
	assert.equal(autoApproveEnabled("/marker", statting(marker({ uid: 1000 }))), false);
});

test("a root-owned marker writable by group or other leaves automatic approval off", () => {
	assert.equal(autoApproveEnabled("/marker", statting(marker({ mode: 0o100664 }))), false);
	assert.equal(autoApproveEnabled("/marker", statting(marker({ mode: 0o100646 }))), false);
});

test("a marker that is not a regular file leaves automatic approval off", () => {
	assert.equal(autoApproveEnabled("/marker", statting(marker({ isFile: () => false }))), false);
});
