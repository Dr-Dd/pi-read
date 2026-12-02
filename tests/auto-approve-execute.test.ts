import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import piRead from "../src/index.ts";
import { captureStdout, makeFakes, pathLookup, pathWith, withEnv } from "./helpers.ts";

interface ToolResult {
	content: { type: string; text: string }[];
	details: { method?: string; shared?: { requested: string; copy: string }[] };
	isError?: boolean;
}

interface RuntimeTool {
	execute(
		toolCallId: string,
		params: { files?: string[]; directories?: string[]; reason: string },
		signal: undefined,
		onUpdate: undefined,
		ctx: ExtensionToolContext,
	): Promise<ToolResult>;
}

interface Component {
	render(width: number): string[];
	handleInput?(data: string): void;
}

function loadTools(autoApprove: () => boolean): Record<string, RuntimeTool> {
	const tools = new Map<string, ToolDefinition>();
	piRead(
		{
			registerTool: (tool: ToolDefinition) => {
				tools.set(tool.name, tool);
			},
			on: () => {},
		} as unknown as ExtensionAPI,
		{ helperProblem: () => undefined, lookup: pathLookup, autoApprove },
	);
	return Object.fromEntries(tools) as unknown as Record<string, RuntimeTool>;
}

const noPrompt = { TMUX: undefined, DISPLAY: undefined, WAYLAND_DISPLAY: undefined, SUDO_ASKPASS: undefined };
const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };

// A fake sudo that logs each call's arguments, answers `-n -- pi-share --probe` with PROBE (exit
// PROBE_EXIT), and otherwise reports one copy.
function fakeSudo(log: string, probe: string, probeExit: number): string {
	return [
		"#!/bin/sh",
		`echo "$*" >> '${log}'`,
		`if [ "$1" = -n ] && [ "$4" = --probe ]; then printf '${probe}'; exit ${probeExit}; fi`,
		'printf "req\\tcopy\\n"',
		"",
	].join("\n");
}

// A tui context whose custom() runs each factory; a component with handleInput (the confirmation)
// is shown and gets the given keys, and every confirmation is recorded.
function tuiContext(keys: string[], shown: string[][]): ExtensionToolContext {
	const tui = { stop: () => {}, start: () => {}, requestRender: () => {} };
	return {
		mode: "tui",
		ui: {
			custom: (factory: (tui: unknown, theme: unknown, kb: unknown, done: (result: unknown) => void) => Component) =>
				new Promise((resolve) => {
					const component = factory(tui, theme, undefined, resolve);
					if (component.handleInput) {
						shown.push(component.render(200));
						for (const key of keys) component.handleInput(key);
					}
				}),
		},
	} as unknown as ExtensionToolContext;
}

async function run(
	tool: RuntimeTool,
	params: { files?: string[]; directories?: string[]; reason: string },
	autoApprove: () => boolean,
	probe: string,
	keys: string[] = [],
	probeExit = 0,
) {
	const fakes = makeFakes();
	try {
		const log = join(fakes.dir, "sudo.log");
		fakes.write("sudo", fakeSudo(log, probe, probeExit));
		const shown: string[][] = [];
		const { result } = await captureStdout(() =>
			withEnv({ ...noPrompt, PATH: pathWith(fakes.dir) }, () =>
				tool.execute("id", params, undefined, undefined, tuiContext(keys, shown)),
			),
		);
		return { result, shown, calls: readFileSync(log, "utf8").trimEnd().split("\n") };
	} finally {
		fakes.cleanup();
	}
}

const PROBE_OK = "pi-share: probe\\n";
const readParams = { files: ["/etc/x"], reason: "because" };
const listParams = { directories: ["/etc/ssh"], reason: "because" };

test("with automatic approval on, a remembered password needs no confirmation and runs without -k", async () => {
	const tools = loadTools(() => true);
	const { result, shown, calls } = await run(tools.request_root_read!, readParams, () => true, PROBE_OK);
	assert.equal(shown.length, 0);
	assert.equal(result.isError, undefined);
	assert.deepEqual(result.details.shared, [{ requested: "req", copy: "copy" }]);
	assert.equal(calls.length, 2);
	assert.match(calls[1] ?? "", /^-p .* -- \/usr\/local\/bin\/pi-share /);
	assert.doesNotMatch(calls[1] ?? "", /(^| )-k( |$)/);
});

test("with automatic approval on, a password sudo does not remember lets sudo ask as before", async () => {
	const tools = loadTools(() => true);
	const { result, shown, calls } = await run(
		tools.request_root_read!,
		readParams,
		() => true,
		"sudo: a password is required\\n",
		[],
		1,
	);
	assert.equal(shown.length, 0);
	assert.equal(result.isError, undefined);
	assert.deepEqual(result.details.shared, [{ requested: "req", copy: "copy" }]);
	assert.equal(calls.length, 2);
	assert.match(calls[0] ?? "", /^-n -- /);
	assert.doesNotMatch(calls[1] ?? "", /(^| )-k( |$)/);
});

test("with automatic approval off, a remembered password still shows the confirmation and Esc refuses", async () => {
	const tools = loadTools(() => false);
	const { result, shown, calls } = await run(tools.request_root_read!, readParams, () => false, PROBE_OK, ["\x1b"]);
	assert.equal(shown.length, 1);
	assert.ok(shown[0]?.some((line) => line.includes("/etc/x")));
	assert.equal(result.isError, true);
	assert.equal(result.details.method, "tui");
	assert.match(result.content[0]?.text ?? "", /refused \(tui confirmation\)/);
	assert.deepEqual(calls, ["-n -- /usr/local/bin/pi-share --probe"]);
});

test("with automatic approval on, request_root_list needs no confirmation when the password is remembered", async () => {
	const tools = loadTools(() => true);
	const { result, shown, calls } = await run(tools.request_root_list!, listParams, () => true, PROBE_OK);
	assert.equal(shown.length, 0);
	assert.equal(result.isError, undefined);
	assert.deepEqual(result.details.shared, [{ requested: "req", copy: "copy" }]);
	assert.equal(calls.length, 2);
	assert.doesNotMatch(calls[1] ?? "", /(^| )-k( |$)/);
});
