#!/usr/bin/env bun
/**
 * review.ts — review-gate default entry point (native OMP backend).
 *
 * Interface:
 *   bun review.ts --cwd <git-repo> --brief <path|-> [--backend native|opencode]
 *                 [--model <provider/id>] [--inspect] [--resume <identity>]
 *
 * Guarantees:
 *   - the repository is validated before anything runs;
 *   - the native backend is pinned to the paid Muse Spark model and the
 *     read-only `review-native` role, whose user-level provenance, declared
 *     tools and live session tool set are verified before dispatch (fail closed);
 *   - `--model` on native must be absent (default pin applies) or exactly the
 *     pinned model; any other model is refused (no silent substitution);
 *   - the OpenCode backend is an explicit opt-in (`--backend opencode`) pinned
 *     to the free DeepSeek model and the read-only `review-ds` agent, whose
 *     effective permission policy and global-config provenance are verified
 *     before dispatch (fail closed); `--resume` is rejected there because the
 *     wrapper has no session flag, so a cold replacement is disclosed instead
 *     of faking continuity;
 *   - result provenance is the authoritative session record: native SDK
 *     messages for native, native session export (`opencode2 session export
 *     --standalone <sessionId>`) for OpenCode; session identity, model, role,
 *     outcome, terminal finish, final text and tool-call evidence are validated
 *     from the persisted transcript instead of a possibly truncated stream;
 *     a reasoning block is never treated as result text, and a succeeded
 *     forbidden mutation fails the run closed;
 *   - stdout carries exactly one JSON envelope for a successful run, or one
 *     metadata envelope for `--inspect`; progress and errors go to stderr;
 *   - a child failure is never converted into success or a fake PASS.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const OPENCODE_BIN = "/home/alx/.opencode/bin/opencode2";
const OPENCODE_RUNNER = "/home/alx/.local/bin/opencode-ds-run";

const AGENT_NAME = "review-ds";
const PINNED_BACKEND = "native";
const PINNED_PROVIDER = "opencode-go";
const PINNED_MODEL_ID = "muse-spark-1.3-contributor";
const PINNED_MODEL = `${PINNED_PROVIDER}/${PINNED_MODEL_ID}`;
const OPENCODE_PINNED_MODEL = "opencode/deepseek-v4.1-flash-free";

const DECLARED_TOOLS = ["read", "grep", "glob", "external_directory"];
const EXPECTED_ALLOWED = ["read", "grep", "glob", "external_directory"];
const EXPECTED_DENIED = ["*", "edit", "shell", "browser", "subagent", "task", "question"];

const HOME = os.homedir();
const TRUSTED_CONFIG_ROOT = path.join(HOME, ".config", "opencode");
const TRUSTED_AGENT_PATH = path.join(TRUSTED_CONFIG_ROOT, "agents", `${AGENT_NAME}.md`);

const SESSION_KEYS = ["sessionID", "sessionId", "session_id", "session"] as const;
const MAX_ARG_CHARS = 500;

/**
 * Tools that would mutate the reviewed workspace or escape the read-only
 * boundary. A completed (non-error) invocation of any of these invalidates the
 * review run outright.
 */
const FORBIDDEN_MUTATION_TOOLS = ["edit", "shell", "write", "bash", "browser", "task", "subagent"];

const USAGE =
	"usage: bun review.ts --cwd <git-repo> --brief <path|-> [--backend native|opencode] [--model <provider/id>] [--inspect] [--resume <identity>]";

type Backend = "opencode" | "native";

type ToolCallRecord = {
	toolCallId: string;
	toolName: string;
	args: unknown;
	status: string;
	isError: boolean;
};

type Permission = { action?: unknown; resource?: unknown; effect?: unknown };

type DebugAgent = {
	id?: unknown;
	name?: unknown;
	mode?: unknown;
	model?: unknown;
	system?: unknown;
	permissions?: unknown;
	/** Singular map form (`permission: { read: allow }`) used by agent frontmatter. */
	permission?: unknown;
};

/**
 * The NDJSON stream is treated as a delivery hint only: it is used to learn the
 * session id and to surface explicit stream-level error signals. Completion,
 * final text and tool evidence come from the native session export.
 */
type StreamMetadata = {
	sessionId?: string;
	errors: string[];
	warnings: string[];
};

class Fatal extends Error {}

function fail(message: string): never {
	throw new Fatal(message);
}

function log(message: string): void {
	console.error(`[review-gate] ${message}`);
}

function parseArgs(argv: string[]): {
	cwd: string;
	brief?: string;
	backend: Backend;
	model?: string;
	inspect: boolean;
	resume?: string;
} {
	let cwd = process.cwd();
	let brief: string | undefined;
	let backend: string = PINNED_BACKEND;
	let model: string | undefined;
	let inspect = false;
	let resume: string | undefined;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const takeValue = (): string => {
			const value = argv[++i];
			if (value === undefined || value.startsWith("--")) fail(`missing value for ${arg}\n${USAGE}`);
			return value;
		};
		switch (arg) {
			case "--cwd":
				cwd = takeValue();
				break;
			case "--brief":
				brief = takeValue();
				break;
			case "--backend":
				backend = takeValue();
				break;
			case "--model":
				model = takeValue();
				break;
			case "--inspect":
				inspect = true;
				break;
			case "--resume":
				resume = takeValue();
				break;
			case "-h":
			case "--help":
				console.error(USAGE);
				process.exit(0);
			default:
				fail(`unknown argument: ${arg}\n${USAGE}`);
		}
	}

	if (backend !== "opencode" && backend !== "native") {
		fail(`unknown backend: ${backend} (expected opencode|native)`);
	}
	if (!inspect && brief === undefined) fail(`--brief is required unless --inspect is set\n${USAGE}`);

	return {
		cwd: path.resolve(cwd),
		brief,
		backend: backend as Backend,
		model,
		inspect,
		resume,
	};
}

/** Validate that `cwd` exists and is inside a real git work tree. */
async function validateGitCwd(cwd: string): Promise<void> {
	const stat = await fs.stat(cwd).catch(() => undefined);
	if (!stat || !stat.isDirectory()) fail(`--cwd is not a directory: ${cwd}`);

	const result = Bun.spawnSync(["git", "-C", cwd, "rev-parse", "--show-toplevel"], {
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) {
		const stderr = new TextDecoder().decode(result.stderr).trim();
		fail(`--cwd is not a valid git repository: ${cwd}${stderr ? `\n  git: ${stderr}` : ""}`);
	}
}

/** Resolve a path without requiring it to exist (for provenance comparisons). */
async function resolvePathSafe(target: string): Promise<string> {
	try {
		return await fs.realpath(target);
	} catch {
		return path.resolve(target);
	}
}

function isInside(parent: string, child: string): boolean {
	const rel = path.relative(parent, child);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function stripFrontmatter(text: string): string {
	const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
	return match ? text.slice(match[0].length) : text;
}

function normalizeBody(text: string): string {
	return text
		.replace(/\r\n/g, "\n")
		.trim()
		.split("\n")
		.map(line => line.replace(/[ \t]+$/, ""))
		.join("\n");
}

/**
 * Compare the resolved agent prompt against the trusted global definition.
 * A prompt stream that is a path reference is dereferenced first.
 */
async function resolvedPromptText(system: unknown): Promise<string> {
	if (typeof system !== "string") return "";
	const trimmed = system.trim();
	if ((trimmed.startsWith("~/") || trimmed.startsWith("/")) && !trimmed.includes("\n")) {
		const absolute = trimmed.startsWith("~/") ? path.join(HOME, trimmed.slice(2)) : trimmed;
		try {
			return await fs.readFile(absolute, "utf-8");
		} catch {
			return trimmed;
		}
	}
	return trimmed;
}

function permissionsOf(agent: DebugAgent): Permission[] {
	if (Array.isArray(agent.permissions)) return agent.permissions as Permission[];
	// Some OpenCode builds report the resolved policy as the singular map form
	// that agent frontmatter uses. Normalize it into ordered {action,resource,effect}
	// entries so the same last-match-wins evaluator applies to both shapes.
	const map = agent.permission;
	if (map && typeof map === "object" && !Array.isArray(map)) {
		const normalized: Permission[] = [];
		for (const [action, effect] of Object.entries(map as Record<string, unknown>)) {
			if (typeof effect !== "string") continue;
			normalized.push({ action, resource: "*", effect });
		}
		return normalized;
	}
	return [];
}

/**
 * Effective permission for a probe action, evaluated as last-match-wins over
 * resource "*" entries (OpenCode applies the resolved permission list in order;
 * later entries override earlier ones).
 */
function effectiveEffect(permissions: Permission[], action: string): string | undefined {
	let effect: string | undefined;
	for (const permission of permissions) {
		if (!permission || typeof permission !== "object") continue;
		const declaredAction = typeof permission.action === "string" ? permission.action : "";
		if (declaredAction !== "*" && declaredAction !== action) continue;
		const resource = typeof permission.resource === "string" ? permission.resource : "*";
		if (resource !== "*") continue;
		if (typeof permission.effect === "string") effect = permission.effect;
	}
	return effect;
}

function extractModel(model: unknown): string | undefined {
	if (typeof model === "string") return model;
	if (model && typeof model === "object") {
		const record = model as Record<string, unknown>;
		const provider = record.providerID ?? record.provider;
		const id = record.id ?? record.model;
		if (typeof provider === "string" && typeof id === "string") return `${provider}/${id}`;
		if (typeof id === "string") return id;
	}
	return undefined;
}

/** Fail closed when a repo-local OpenCode source can shadow `review-ds`. */
async function assertNoRepoLocalShadow(resolvedCwd: string): Promise<void> {
	const shadowFiles: string[] = [];
	for (const relative of [
		path.join(".opencode", "agents", `${AGENT_NAME}.md`),
		path.join(".opencode", "agent", `${AGENT_NAME}.md`),
	]) {
		let dir = resolvedCwd;
		for (;;) {
			const candidate = path.join(dir, relative);
			if (await fs.stat(candidate).catch(() => undefined)) shadowFiles.push(candidate);
			const parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	if (shadowFiles.length > 0) {
		fail(
			`repo-local agent shadow detected: ${shadowFiles.join(", ")}\n  refusing to review: agent provenance cannot be established from the trusted global config`,
		);
	}

	for (const configName of ["opencode.json", "opencode.jsonc"]) {
		let dir = resolvedCwd;
		for (;;) {
			const candidate = path.join(dir, configName);
			const content = await fs.readFile(candidate, "utf-8").catch(() => undefined);
			if (content && content.includes(AGENT_NAME)) {
				fail(
					`repo-local opencode configuration defines or references "${AGENT_NAME}": ${candidate}\n  refusing to review: agent provenance cannot be established from the trusted global config`,
				);
			}
			const parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
}

/** Fail closed when any loaded OpenCode configuration source lives inside the repo. */
async function assertNoRepoLocalConfigSource(resolvedCwd: string): Promise<void> {
	const result = Bun.spawnSync([OPENCODE_BIN, "debug", "config"], {
		cwd: resolvedCwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) {
		const stderr = new TextDecoder().decode(result.stderr).trim();
		fail(`cannot enumerate OpenCode configuration sources${stderr ? `: ${stderr}` : ""}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(result.stdout));
	} catch {
		fail("OpenCode `debug config` did not return valid JSON; cannot establish agent provenance");
	}
	if (!Array.isArray(parsed)) {
		fail("OpenCode `debug config` returned an unexpected shape; cannot establish agent provenance");
	}
	for (const entry of parsed) {
		if (!entry || typeof entry !== "object") continue;
		const sourcePath = (entry as Record<string, unknown>).path;
		if (typeof sourcePath !== "string" || sourcePath.length === 0) continue;
		const resolvedSource = await resolvePathSafe(sourcePath);
		if (isInside(resolvedCwd, resolvedSource)) {
			fail(
				`repo-local OpenCode configuration source is loaded: ${resolvedSource}\n  refusing to review: the effective "${AGENT_NAME}" policy could be repo-controlled`,
			);
		}
	}
}

/**
 * Read and prove the trusted global agent definition, then verify that the
 * resolved OpenCode agent is exactly that definition with the required policy.
 */
async function preflightAgent(resolvedCwd: string): Promise<void> {
	const trustedStat = await fs.stat(TRUSTED_AGENT_PATH).catch(() => undefined);
	if (!trustedStat || !trustedStat.isFile()) {
		fail(`trusted agent definition is missing: ${TRUSTED_AGENT_PATH}`);
	}
	const trustedRealPath = await fs.realpath(TRUSTED_AGENT_PATH);
	const trustedRootRealPath = await fs.realpath(TRUSTED_CONFIG_ROOT).catch(() => TRUSTED_CONFIG_ROOT);
	if (!isInside(trustedRootRealPath, trustedRealPath)) {
		fail(`trusted agent definition resolves outside ${trustedRootRealPath}: ${trustedRealPath}`);
	}

	await assertNoRepoLocalShadow(resolvedCwd);
	await assertNoRepoLocalConfigSource(resolvedCwd);

	const deadline = Date.now() + 2500;
	let matches: DebugAgent[] = [];
	let lastError: string | undefined;

	while (Date.now() <= deadline) {
		const result = Bun.spawnSync([OPENCODE_BIN, "debug", "agents"], {
			cwd: resolvedCwd,
			stdout: "pipe",
			stderr: "pipe",
		});
		if (result.exitCode !== 0) {
			const stderr = new TextDecoder().decode(result.stderr).trim();
			lastError = `cannot inspect OpenCode agents${stderr ? `: ${stderr}` : ""}`;
		} else {
			let agents: unknown;
			try {
				agents = JSON.parse(new TextDecoder().decode(result.stdout));
			} catch {
				lastError = "OpenCode `debug agents` did not return valid JSON";
				agents = undefined;
			}
			if (Array.isArray(agents)) {
				matches = (agents as DebugAgent[]).filter(
					agent => agent && (agent.id === AGENT_NAME || agent.name === AGENT_NAME),
				);
				if (matches.length > 0) break;
			}
		}
		if (Date.now() + 150 > deadline) break;
		await Bun.sleep(150);
	}

	if (matches.length === 0) {
		if (lastError) fail(lastError);
		fail(`agent "${AGENT_NAME}" is not installed in OpenCode`);
	}
	if (matches.length > 1) fail(`agent "${AGENT_NAME}" is ambiguous (${matches.length} matches)`);
	const agent = matches[0];

	if (agent.mode !== undefined && agent.mode !== "subagent") {
		fail(`agent "${AGENT_NAME}" must be a subagent, got mode ${JSON.stringify(agent.mode)}`);
	}

	const model = extractModel(agent.model);
	if (model !== OPENCODE_PINNED_MODEL) {
		fail(
			`agent "${AGENT_NAME}" model mismatch: got ${JSON.stringify(model)}, expected ${OPENCODE_PINNED_MODEL}`,
		);
	}

	const trustedBody = normalizeBody(stripFrontmatter(await fs.readFile(trustedRealPath, "utf-8")));
	const effectiveBody = normalizeBody(await resolvedPromptText(agent.system));
	if (trustedBody.length === 0) fail(`trusted agent definition is empty: ${trustedRealPath}`);
	if (effectiveBody !== trustedBody) {
		fail(
			`agent "${AGENT_NAME}" prompt does not match the trusted global definition\n` +
				`  trusted: ${trustedRealPath} (${trustedBody.length} chars)\n` +
				`  resolved: ${effectiveBody.length} chars\n` +
				`  refusing to review: repo-local shadow, stale install, or untrusted override`,
		);
	}

	const permissions = permissionsOf(agent);
	if (permissions.length === 0) fail(`agent "${AGENT_NAME}" exposes no permission policy`);
	if (effectiveEffect(permissions, "*") !== "deny") {
		fail(`agent "${AGENT_NAME}" must deny "*" by default`);
	}
	for (const action of EXPECTED_ALLOWED) {
		const effect = effectiveEffect(permissions, action);
		if (effect !== "allow") {
			fail(`agent "${AGENT_NAME}" effective policy for ${action} is ${String(effect)}, expected allow`);
		}
	}
	for (const action of EXPECTED_DENIED) {
		const effect = effectiveEffect(permissions, action);
		if (effect !== "deny") {
			fail(`agent "${AGENT_NAME}" effective policy for ${action} is ${String(effect)}, expected deny`);
		}
	}

	log(`agent verified: ${AGENT_NAME} (${OPENCODE_PINNED_MODEL}) source ${trustedRealPath}`);
}

function effectivePolicy(): {
	agent: string;
	allowed: string[];
	denied: string[];
} {
	return { agent: AGENT_NAME, allowed: [...EXPECTED_ALLOWED], denied: [...EXPECTED_DENIED] };
}

function inspectEnvelope(resolvedCwd: string): Record<string, unknown> {
	return {
		inspect: true,
		valid: true,
		backend: "opencode",
		model: OPENCODE_PINNED_MODEL,
		declaredTools: [...DECLARED_TOOLS],
		effectivePolicy: effectivePolicy(),
		cwd: resolvedCwd,
	};
}

function sanitizeValue(value: unknown, depth = 0): unknown {
	if (depth > 6) return "[depth-limit]";
	if (typeof value === "string") {
		return value.length > MAX_ARG_CHARS
			? `${value.slice(0, MAX_ARG_CHARS)}…[truncated ${value.length} chars]`
			: value;
	}
	if (Array.isArray(value)) return value.map(entry => sanitizeValue(entry, depth + 1));
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
			if (/key|secret|token|auth|pass|credential|bearer|session_?cookie/i.test(key)) {
				out[key] = "[redacted]";
				continue;
			}
			out[key] = sanitizeValue(entry, depth + 1);
		}
		return out;
	}
	return value;
}

function pickSessionId(container: unknown): string | undefined {
	if (!container || typeof container !== "object") return undefined;
	const record = container as Record<string, unknown>;
	for (const key of SESSION_KEYS) {
		const candidate = record[key];
		if (typeof candidate === "string" && candidate.length > 0) return candidate;
	}
	if (typeof record.id === "string" && record.id.startsWith("ses_")) {
		return record.id;
	}
	return undefined;
}

function bounded(value: unknown, limit = MAX_ARG_CHARS): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = value.replace(/\s+/g, " ").trim();
	if (cleaned.length === 0) return undefined;
	const redacted = cleaned.replace(
		/(bearer\s+[a-zA-Z0-9_\-.]+)|((key|secret|token|auth|pass|credential|cookie)[a-zA-Z0-9_\-]*[:=]\s*[^\s,;]+)/gi,
		"[redacted]",
	);
	return redacted.slice(0, limit);
}

/** Harvest explicit error signals only: error-shaped events, error objects, 4xx/5xx codes. */
function collectErrorSignals(
	container: Record<string, unknown>,
	type: string,
	partType: string,
	errors: string[],
): void {
	const isErrorEvent = type === "error" || type.includes("failed") || partType === "error";
	const nestedError =
		container.error && typeof container.error === "object"
			? (container.error as Record<string, unknown>)
			: undefined;

	const statusCode = container.statusCode ?? container.status_code ?? nestedError?.statusCode;
	if (typeof statusCode === "number" && statusCode >= 400) {
		errors.push(`status ${statusCode}`);
	}

	if (!isErrorEvent && !nestedError) return;

	const source = nestedError ?? container;
	const name = bounded(source.name ?? source.code, 120);
	const message = bounded(source.message ?? source.detail ?? source.error, 400);
	errors.push([name, message].filter(Boolean).join(": ") || "provider error event");
}

function parseNdjson(stream: string): StreamMetadata {
	const errors: string[] = [];
	const warnings: string[] = [];
	let sessionId: string | undefined;

	for (const rawLine of stream.split("\n")) {
		const line = rawLine.trim();
		if (line.length === 0) continue;
		if (!line.startsWith("{")) {
			if (!sessionId) {
				const match =
					/\bsession[=_: ]\s*["']?(ses_[a-zA-Z0-9]+)["']?/i.exec(line) ??
					/\b(ses_[a-zA-Z0-9]+)\b/.exec(line);
				if (match) sessionId = match[1];
			}
			warnings.push(`non-JSON output: ${line.slice(0, MAX_ARG_CHARS)}`);
			continue;
		}
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			warnings.push(`malformed JSON output: ${line.slice(0, MAX_ARG_CHARS)}`);
			continue;
		}
		if (!event || typeof event !== "object" || Array.isArray(event)) continue;
		const record = event as Record<string, unknown>;

		sessionId ??= pickSessionId(record);
		const part =
			record.part && typeof record.part === "object"
				? (record.part as Record<string, unknown>)
				: undefined;
		sessionId ??= pickSessionId(part);

		const type = typeof record.type === "string" ? record.type : "";
		const partType = part && typeof part.type === "string" ? part.type : "";

		collectErrorSignals(record, type, partType, errors);
		if (part && part !== record) collectErrorSignals(part, "", partType, errors);
	}

	return {
		sessionId,
		errors: [...new Set(errors)],
		warnings: [...new Set(warnings)],
	};
}

function exportSession(sessionId: string, cwd: string): unknown {
	const result = Bun.spawnSync([OPENCODE_BIN, "session", "export", "--standalone", sessionId], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) {
		const stderr = new TextDecoder().decode(result.stderr).trim();
		fail(
			`opencode session export failed for ${sessionId} (exit ${result.exitCode})${stderr ? `: ${bounded(stderr)}` : ""}`,
		);
	}
	const stdout = new TextDecoder().decode(result.stdout);
	try {
		return JSON.parse(stdout);
	} catch {
		fail(`opencode session export for ${sessionId} did not return valid JSON`);
	}
}

function validateSessionExport(
	data: unknown,
	expectedSessionId: string,
): {
	toolCalls: ToolCallRecord[];
	finalText: string;
} {
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		fail("session export is not an object");
	}
	const root = data as Record<string, unknown>;
	const info =
		root.info && typeof root.info === "object" ? (root.info as Record<string, unknown>) : undefined;
	if (!info) fail("session export is missing info section");

	if (typeof info.id !== "string" || info.id !== expectedSessionId) {
		fail(
			`exported session identity mismatch: got ${JSON.stringify(info.id)}, expected ${JSON.stringify(expectedSessionId)}`,
		);
	}

	if (typeof info.agent !== "string" || info.agent !== AGENT_NAME) {
		fail(`exported session agent mismatch: got ${JSON.stringify(info.agent)}, expected ${AGENT_NAME}`);
	}

	const model = extractModel(info.model);
	if (model !== OPENCODE_PINNED_MODEL) {
		fail(`exported session model mismatch: got ${JSON.stringify(model)}, expected ${OPENCODE_PINNED_MODEL}`);
	}

	if (typeof info.outcome !== "string" || info.outcome !== "succeeded") {
		fail(`exported session outcome is not succeeded: got ${JSON.stringify(info.outcome)}`);
	}

	const messages = Array.isArray(root.messages)
		? (root.messages as Record<string, unknown>[])
		: undefined;
	if (!messages || messages.length === 0) {
		fail("exported session contains no messages");
	}

	for (const msg of messages) {
		if (!msg || typeof msg !== "object") continue;
		if (msg.type === "error") {
			fail(
				`exported session contains error message: ${bounded(msg.text ?? msg.error) ?? "unknown error"}`,
			);
		}
	}

	const lastMsg = messages[messages.length - 1];
	if (lastMsg && typeof lastMsg === "object" && lastMsg.type === "idle") {
		if (typeof lastMsg.outcome === "string" && lastMsg.outcome !== "succeeded") {
			fail(`exported session idle outcome is not succeeded: got ${JSON.stringify(lastMsg.outcome)}`);
		}
	}

	const assistantMessages = messages.filter(
		(m): m is Record<string, unknown> => Boolean(m && typeof m === "object" && m.type === "assistant"),
	);
	if (assistantMessages.length === 0) {
		fail("exported session contains no assistant messages");
	}

	for (const asst of assistantMessages) {
		if (asst.agent !== undefined && asst.agent !== AGENT_NAME) {
			fail(
				`assistant message agent mismatch: got ${JSON.stringify(asst.agent)}, expected ${AGENT_NAME}`,
			);
		}
		if (asst.model !== undefined) {
			const asstModel = extractModel(asst.model);
			if (asstModel !== OPENCODE_PINNED_MODEL) {
				fail(
					`assistant message model mismatch: got ${JSON.stringify(asstModel)}, expected ${OPENCODE_PINNED_MODEL}`,
				);
			}
		}
	}

	const finalAssistant = assistantMessages[assistantMessages.length - 1];
	const finalIndex = messages.indexOf(finalAssistant);

	// Reject stale prior terminal: no assistant before finalAssistant may have finish === "stop" or "end_turn"
	for (let i = 0; i < assistantMessages.length - 1; i++) {
		const prior = assistantMessages[i];
		const priorFinish = typeof prior.finish === "string" ? prior.finish : undefined;
		if (priorFinish === "stop" || priorFinish === "end_turn") {
			fail(
				`stale prior terminal assistant turn detected before final message (finish: ${priorFinish})`,
			);
		}
	}

	// Any message after finalAssistant can only be idle
	for (let i = finalIndex + 1; i < messages.length; i++) {
		const subsequent = messages[i];
		if (subsequent && typeof subsequent === "object") {
			const type = subsequent.type;
			if (type !== "idle") {
				fail(`unexpected message of type ${JSON.stringify(type)} following final assistant message`);
			}
		}
	}

	if (finalAssistant.error) {
		fail(`final assistant message has error: ${bounded(finalAssistant.error)}`);
	}

	const finish = typeof finalAssistant.finish === "string" ? finalAssistant.finish : undefined;
	if (finish !== "stop" && finish !== "end_turn") {
		fail(
			`final assistant turn is non-terminal: finish is ${JSON.stringify(finish ?? "missing")} (expected "stop" or "end_turn")`,
		);
	}

	if (!Array.isArray(finalAssistant.content)) {
		fail("final assistant message content is not an array");
	}

	const textParts: string[] = [];
	for (const part of finalAssistant.content) {
		if (!part || typeof part !== "object") continue;
		const p = part as Record<string, unknown>;
		if (p.type === "text" && typeof p.text === "string") {
			textParts.push(p.text);
		}
	}
	const finalText = textParts.join("");
	if (finalText.trim().length === 0) {
		fail("final reviewer text is empty (no text parts in terminal assistant message)");
	}

	const toolCalls = new Map<string, ToolCallRecord>();
	for (const msg of messages) {
		if (!msg || typeof msg !== "object" || !Array.isArray(msg.content)) continue;
		for (const item of msg.content) {
			if (!item || typeof item !== "object") continue;
			const part = item as Record<string, unknown>;
			if (part.type !== "tool") continue;

			const state =
				part.state && typeof part.state === "object"
					? (part.state as Record<string, unknown>)
					: undefined;
			const id =
				(typeof part.id === "string" ? part.id : undefined) ?? `tool-${toolCalls.size + 1}`;
			const name =
				(typeof part.name === "string" ? part.name : undefined) ??
				(typeof part.tool === "string" ? part.tool : undefined) ??
				"unknown";
			const args = state?.input ?? part.input ?? null;
			const status =
				(typeof state?.status === "string" ? state.status : undefined) ??
				(typeof part.status === "string" ? part.status : undefined) ??
				"unknown";
			const isError =
				status === "error" ||
				status === "denied" ||
				status === "failed" ||
				state?.status === "error";

			if (FORBIDDEN_MUTATION_TOOLS.includes(name) && !isError) {
				fail(`forbidden mutation tool executed: ${name} (status: ${status})`);
			}

			const existing = toolCalls.get(id);
			toolCalls.set(id, {
				toolCallId: id,
				toolName: name,
				args: sanitizeValue(args),
				status,
				isError: existing ? existing.isError || isError : isError,
			});
		}
	}

	return {
		toolCalls: [...toolCalls.values()],
		finalText,
	};
}

async function readBrief(brief: string | undefined): Promise<string> {
	if (brief === undefined) fail(`--brief is required unless --inspect is set\n${USAGE}`);
	const content = brief === "-" ? await Bun.stdin.text() : await fs.readFile(brief, "utf-8");
	if (content.trim().length === 0) fail("review brief is empty");
	return content;
}

async function runNative(args: {
	cwd: string;
	brief?: string;
	model?: string;
	inspect: boolean;
	resume?: string;
}): never {
	if (args.model !== undefined && args.model !== PINNED_MODEL) {
		fail(
			`native backend is pinned to ${PINNED_MODEL}; refusing model override ${JSON.stringify(args.model)} (no silent substitution)`,
		);
	}
	const model = PINNED_MODEL;
	const scriptDir = import.meta.dir ?? path.dirname(new URL(import.meta.url).pathname);
	const target = path.resolve(scriptDir, "review-native.ts");
	const argv = [process.execPath, target, "--cwd", args.cwd];
	if (args.brief !== undefined) argv.push("--brief", args.brief);
	argv.push("--model", model);
	if (args.resume !== undefined) argv.push("--resume", args.resume);
	if (args.inspect) argv.push("--inspect");
	const child = Bun.spawn(argv, {
		cwd: args.cwd,
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	});
	const exitCode = await child.exited;
	process.exit(exitCode);
}

async function runOpencode(args: {
	cwd: string;
	brief?: string;
	model?: string;
	inspect: boolean;
	resume?: string;
}): Promise<void> {
	if (args.model !== undefined && args.model !== OPENCODE_PINNED_MODEL) {
		fail(
			`opencode backend is pinned to ${OPENCODE_PINNED_MODEL}; refusing model override ${JSON.stringify(args.model)} (no paid/other fallback)`,
		);
	}
	if (args.resume !== undefined) {
		fail(
			"--resume is not supported on opencode backend (wrapper lacks session continuation flag). " +
				"Cold replacement required: disclose fresh session and preserve finding IDs and state in Primary cursor.",
		);
	}

	await preflightAgent(args.cwd);

	if (args.inspect) {
		process.stdout.write(`${JSON.stringify(inspectEnvelope(args.cwd), null, 2)}\n`);
		return;
	}

	const briefContent = await readBrief(args.brief);

	const argv = [
		OPENCODE_RUNNER,
		"--agent",
		AGENT_NAME,
		"--model",
		OPENCODE_PINNED_MODEL,
		"--access",
		"read-only",
		"--format",
		"json",
		args.cwd,
		briefContent,
	];

	log(`dispatching ${AGENT_NAME} via ${OPENCODE_RUNNER} (read-only, ${OPENCODE_PINNED_MODEL})`);
	const child = Bun.spawn(argv, {
		cwd: args.cwd,
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	if (stderr.trim().length > 0) {
		process.stderr.write(stderr.endsWith("\n") ? stderr : `${stderr}\n`);
	}

	const stream = parseNdjson(stdout);
	const failureReasons: string[] = [];
	if (exitCode !== 0) failureReasons.push(`child exit code ${exitCode}`);
	if (stream.errors.length > 0) failureReasons.push(`error signals: ${stream.errors.join(" | ")}`);
	if (!stream.sessionId) failureReasons.push("runner output missing session ID");

	if (failureReasons.length > 0 || !stream.sessionId) {
		console.error(`[review-gate] review FAILED: ${failureReasons.join("; ")}`);
		if (stream.sessionId) console.error(`[review-gate] session: ${stream.sessionId}`);
		console.error("[review-gate] no PASS was emitted; a failed run is not a review result");
		process.exit(exitCode !== 0 ? exitCode : 1);
	}

	let sessionData: unknown;
	try {
		sessionData = exportSession(stream.sessionId, args.cwd);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		failureReasons.push(`session export failed: ${msg}`);
	}

	let validated: { toolCalls: ToolCallRecord[]; finalText: string } | undefined;
	if (sessionData) {
		try {
			validated = validateSessionExport(sessionData, stream.sessionId);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			failureReasons.push(`session validation failed: ${msg}`);
		}
	}

	if (failureReasons.length > 0 || !validated) {
		console.error(`[review-gate] review FAILED: ${failureReasons.join("; ")}`);
		console.error(`[review-gate] session: ${stream.sessionId}`);
		console.error("[review-gate] no PASS was emitted; a failed run is not a review result");
		process.exit(1);
	}

	const envelope = {
		backend: "opencode",
		provider: "opencode",
		model: OPENCODE_PINNED_MODEL,
		sessionId: stream.sessionId,
		effectivePolicy: effectivePolicy(),
		toolCalls: validated.toolCalls,
		finalText: validated.finalText,
	};
	process.stdout.write(`${JSON.stringify(envelope)}\n`);
}
async function main(): Promise<void> {
	const args = parseArgs(Bun.argv.slice(2));
	await validateGitCwd(args.cwd);
	if (args.backend === "opencode") {
		await runOpencode(args);
		return;
	}
	await runNative(args);
}

if (import.meta.main) {
	try {
		await main();
		process.exit(0);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (error instanceof Fatal) {
			console.error(`[review-gate] ERROR: ${message}`);
		} else {
			console.error(`[review-gate] FATAL: ${message}`);
			if (error instanceof Error && error.stack) console.error(error.stack);
		}
		process.exit(1);
	}
}

export { validateSessionExport, exportSession, parseNdjson };
