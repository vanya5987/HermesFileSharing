#!/usr/bin/env bun
/**
 * review-native.ts — native OMP SDK launcher for the review-gate reviewer role.
 *
 * Interface:
 *   bun review-native.ts --cwd <repo> [--brief <path|->] --model <provider/id>
 *                        [--resume <session-file>] [--inspect]
 *
 * This helper applies the wrapper pin when invoked through review.ts (default:
 * opencode-go/muse-spark-1.3-contributor). Direct invocation still requires an
 * exact `--model` because a fuzzy/paid fallback is not allowed.
 *
 * Guarantees:
 *   - the role must resolve to the user-level ~/.omp/agent/agents/review-native.md
 *     (a repo-local shadow is rejected);
 *   - the declared tool set must be exactly ["glob", "grep", "read"] with no
 *     spawns, and the live session tool set is verified again after creation;
 *   - `--inspect` creates a real session (no prompt) so the reported policy is
 *     observed, not assumed;
 *   - the SDK prompt boolean is treated as DISPATCH status only; the result is
 *     the last fresh assistant message with a successful stopReason, never a
 *     scan back into prior history;
 *   - `session.dispose()` is awaited in `finally`;
 *   - stdout carries exactly one JSON envelope; progress and errors go to stderr;
 *   - failures include the actual bounded error and the real session identity
 *     where available. A failure is never a PASS.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const ROLE_NAME = "review-native";
const EXPECTED_TOOLS = ["glob", "grep", "read"];
const MAX_TEXT_CHARS = 500;

const HOME = os.homedir();
const EXPECTED_ROLE_PATH = path.join(HOME, ".omp", "agent", "agents", `${ROLE_NAME}.md`);
const SESSION_DIR = path.join(HOME, ".local", "state", "omp", "review-gate", "sessions");

const USAGE =
	"usage: bun review-native.ts --cwd <repo> [--brief <path|->] --model <provider/id> [--resume <session-file>] [--inspect]";

type ToolCallRecord = {
	toolCallId: string;
	toolName: string;
	args: unknown;
	status: "started" | "completed" | "error";
	isError?: boolean;
};

type AgentDefinition = {
	name: string;
	tools?: string[];
	spawns?: string[] | "*";
	model?: string[];
	thinkingLevel?: string;
	systemPrompt: string;
	filePath?: string;
};

type SessionMessage = {
	role?: string;
	content?: unknown;
	stopReason?: string;
	errorMessage?: string;
};

class Fatal extends Error {}

function fail(message: string): never {
	throw new Fatal(message);
}

function log(message: string): void {
	console.error(`[review-native] ${message}`);
}

function parseArgs(argv: string[]): {
	cwd: string;
	brief?: string;
	model?: string;
	resume?: string;
	inspect: boolean;
} {
	let cwd = process.cwd();
	let brief: string | undefined;
	let model: string | undefined;
	let resume: string | undefined;
	let inspect = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const takeValue = (): string => {
			const value = argv[++i];
			if (value === undefined || value.startsWith("--")) fail(`missing value for ${arg}`);
			return value;
		};
		switch (arg) {
			case "--cwd":
				cwd = takeValue();
				break;
			case "--brief":
				brief = takeValue();
				break;
			case "--model":
				model = takeValue();
				break;
			case "--resume":
				resume = takeValue();
				break;
			case "--inspect":
				inspect = true;
				break;
			case "-h":
			case "--help":
				console.error(USAGE);
				process.exit(0);
			default:
				fail(`unknown argument: ${arg}\n${USAGE}`);
		}
	}

	if (!model) fail(`--model <provider/id> is required for native backend\n${USAGE}`);
	if (!inspect && brief === undefined) fail(`--brief is required unless --inspect is set\n${USAGE}`);

	return {
		cwd: path.resolve(cwd),
		brief,
		model,
		resume: resume === undefined ? undefined : path.resolve(resume),
		inspect,
	};
}

/** Resolve the installed OMP package roots through the real `omp` binary. */
async function resolveSdkRoots(): Promise<{ pkgRoot: string; utilsRoot: string }> {
	const candidates: Array<{ pkgRoot: string; utilsRoot: string }> = [];
	const ompBin = Bun.which("omp");
	if (ompBin) {
		const realOmpBin = await fs.realpath(ompBin);
		const pkgRoot = path.resolve(realOmpBin, "../..");
		candidates.push({ pkgRoot, utilsRoot: path.resolve(pkgRoot, "..", "pi-utils") });
	}
	// Fallback: global bun install layout (newer OMP ships a compiled binary,
	// so `../..` from the binary no longer reaches the package sources).
	const globalRoot = path.join(HOME, ".bun", "install", "global", "node_modules", "@oh-my-pi");
	candidates.push({
		pkgRoot: path.join(globalRoot, "pi-coding-agent"),
		utilsRoot: path.join(globalRoot, "pi-utils"),
	});
	let lastMissing = "";
	for (const { pkgRoot, utilsRoot } of candidates) {
		let missing = "";
		for (const [label, file] of [
			["coding-agent package", path.join(pkgRoot, "src", "sdk.ts")],
			["pi-utils package", path.join(utilsRoot, "src", "dirs.ts")],
		] as const) {
			try {
				await fs.access(file);
			} catch {
				missing = `resolved ${label} is missing expected module: ${file}`;
				break;
			}
		}
		if (!missing) {
			log(`omp package root: ${pkgRoot}`);
			return { pkgRoot, utilsRoot };
		}
		lastMissing = missing;
	}
	fail(lastMissing || "cannot resolve installed OMP package roots");
}

function sanitizeValue(value: unknown, depth = 0): unknown {
	if (depth > 6) return "[depth-limit]";
	if (typeof value === "string") {
		return value.length > MAX_TEXT_CHARS
			? `${value.slice(0, MAX_TEXT_CHARS)}…[truncated ${value.length} chars]`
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

function bounded(value: unknown, limit = 400): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = value.replace(/\s+/g, " ").trim();
	return cleaned.length === 0 ? undefined : cleaned.slice(0, limit);
}

/** Join the text parts of one assistant message. */
function messageText(message: SessionMessage | undefined): string {
	if (!message) return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		const candidate = part as { type?: string; text?: string } | undefined;
		if (candidate && candidate.type === "text" && typeof candidate.text === "string") {
			parts.push(candidate.text);
		}
	}
	return parts.join("");
}

function lastAssistantMessage(messages: ReadonlyArray<SessionMessage>): SessionMessage | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message && message.role === "assistant") return message;
	}
	return undefined;
}

async function main(): Promise<void> {
	const args = parseArgs(Bun.argv.slice(2));
	const { cwd, brief, model: modelArg, resume, inspect } = args;

	// ── Model pin: provider/id, mandatory, no fallback ────────────────────────
	const slashIndex = modelArg?.indexOf("/") ?? -1;
	if (!modelArg || slashIndex <= 0 || slashIndex === modelArg.length - 1) {
		fail(`--model must be an exact provider/model id, got ${JSON.stringify(modelArg)}`);
	}
	const provider = modelArg.slice(0, slashIndex);
	const modelId = modelArg.slice(slashIndex + 1);

	const { pkgRoot, utilsRoot } = await resolveSdkRoots();

	const { getModelDbPath, getAgentDir } = await import(path.join(utilsRoot, "src/dirs.ts"));
	const { Settings } = await import(path.join(pkgRoot, "src/config/settings.ts"));
	const { discoverAuthStorage, createAgentSession } = await import(path.join(pkgRoot, "src/sdk.ts"));
	const { ModelRegistry } = await import(path.join(pkgRoot, "src/config/model-registry.ts"));
	const { discoverAgents, getAgent } = await import(path.join(pkgRoot, "src/task/discovery.ts"));
	const { SessionManager } = await import(path.join(pkgRoot, "src/session/session-manager.ts"));

	// ── Role discovery + validation (no repo-local shadow) ────────────────────
	const discovery = await discoverAgents(cwd);
	const agent = getAgent(discovery.agents, ROLE_NAME) as AgentDefinition | undefined;
	if (!agent) fail(`role "${ROLE_NAME}" not found by OMP agent discovery for cwd ${cwd}`);
	if (!agent.filePath) {
		fail(`role "${ROLE_NAME}" has no filePath (bundled/extension roles are not authorized)`);
	}

	const realAgentFilePath = await fs.realpath(agent.filePath);
	const expectedRolePath = await fs.realpath(EXPECTED_ROLE_PATH).catch(() => {
		fail(`expected user-level role file is missing: ${EXPECTED_ROLE_PATH}`);
	});
	if (realAgentFilePath !== expectedRolePath) {
		fail(
			`role source mismatch (project-level shadow not authorized):\n  resolved: ${realAgentFilePath}\n  expected: ${expectedRolePath}`,
		);
	}
	log(`role source: ${realAgentFilePath}`);

	const declaredTools = [...(agent.tools ?? [])].sort();
	if (JSON.stringify(declaredTools) !== JSON.stringify(EXPECTED_TOOLS)) {
		fail(
			`role tools must be exactly ${JSON.stringify(EXPECTED_TOOLS)}, got ${JSON.stringify(declaredTools)}`,
		);
	}

	if (agent.spawns !== undefined && agent.spawns !== null) {
		fail(`role must not declare spawns, got ${JSON.stringify(agent.spawns)}`);
	}

	// ── Registry / model resolution ───────────────────────────────────────────
	const agentDir = getAgentDir();
	const settings = await Settings.init({ cwd, agentDir });

	const overlaySettings = settings.overlay({
		"advisor.enabled": false,
		"read.summarize.enabled": false,
		"compaction.midTurnEnabled": false,
		"tools.approvalMode": "yolo",
	});

	const authStorage = await discoverAuthStorage(agentDir, { settings: overlaySettings, cwd });
	const registry = new ModelRegistry(authStorage, path.join(agentDir, "models.yml"), {
		settings: overlaySettings,
		cacheDbPath: getModelDbPath(agentDir),
	});

	const model = registry.find(provider, modelId);
	if (!model) fail(`model ${provider}/${modelId} not found in ModelRegistry`);

	// ── Session manager (fresh or true resume) ────────────────────────────────
	await fs.mkdir(SESSION_DIR, { recursive: true });

	let sessionManager: Awaited<ReturnType<typeof SessionManager.open>>;
	if (resume) {
		sessionManager = await SessionManager.open(resume, undefined, undefined, { throwIfMissing: true });
		const resumedCwd = path.resolve(sessionManager.getCwd());
		if (resumedCwd !== path.resolve(cwd)) {
			fail(`resumed session belongs to a foreign cwd: ${resumedCwd} (expected ${path.resolve(cwd)})`);
		}
		const entries = sessionManager.getEntries() as Array<{ customType?: string; data?: unknown }>;
		const marker = entries.find(entry => entry.customType === "review-gate");
		const data = marker?.data as { role?: string; roleSource?: string } | undefined;
		if (!marker || data?.role !== ROLE_NAME || data?.roleSource !== realAgentFilePath) {
			fail("resumed session lacks matching review-gate role metadata (foreign or unscoped session)");
		}
		log(`resumed session: ${resume}`);
	} else {
		sessionManager = SessionManager.create(cwd, SESSION_DIR);
		sessionManager.appendCustomEntry("review-gate", {
			role: ROLE_NAME,
			roleSource: realAgentFilePath,
			cwd: path.resolve(cwd),
			createdAt: new Date().toISOString(),
		});
		log(`session dir: ${SESSION_DIR}`);
	}

	// ── Session creation with clamped tooling ─────────────────────────────────
	const created = await createAgentSession({
		cwd,
		agentDir,
		settings: overlaySettings,
		authStorage,
		modelRegistry: registry,
		model,
		sessionManager,
		customSystemPrompt: agent.systemPrompt,
		toolNames: agent.tools,
		restrictToolNames: true,
		enableMCP: false,
		disableExtensionDiscovery: true,
		thinkingLevel: agent.thinkingLevel ?? "high",
		hasUI: false,
		cacheWarming: false,
	});

	const session = created.session;
	const toolCalls = new Map<string, ToolCallRecord>();

	try {
		const sessionProvider = session.model?.provider;
		const sessionModelId = session.model?.id;
		if (sessionProvider !== model.provider || sessionModelId !== model.id) {
			fail(
				`session model mismatch: got ${String(sessionProvider)}/${String(sessionModelId)}, expected ${provider}/${modelId}`,
			);
		}

		const activeTools = [...session.getActiveToolNames()].sort();
		if (JSON.stringify(activeTools) !== JSON.stringify(EXPECTED_TOOLS)) {
			fail(
				`session tool set mismatch: got ${JSON.stringify(activeTools)}, expected ${JSON.stringify(EXPECTED_TOOLS)}`,
			);
		}

		// ── Inspect mode: create a real session, never prompt ────────────────
		if (inspect) {
			const metadata = {
				inspect: true,
				valid: true,
				backend: "native",
				roleSource: realAgentFilePath,
				provider: session.model?.provider,
				model: session.model?.id,
				activeTools: session.getActiveToolNames(),
				thinkingLevel: agent.thinkingLevel ?? "high",
				sessionId: session.sessionId,
				sessionFile: session.sessionFile,
				cwd,
			};
			process.stdout.write(`${JSON.stringify(metadata, null, 2)}\n`);
			return;
		}

		// ── Brief ─────────────────────────────────────────────────────────────
		let briefContent: string;
		if (brief === "-") {
			briefContent = await Bun.stdin.text();
		} else {
			briefContent = await fs.readFile(brief as string, "utf-8");
		}
		if (briefContent.trim().length === 0) fail("review brief is empty");

		log(`session ready: ${provider}/${modelId} | tools ${activeTools.join(",")}`);

		// ── Event subscription + tool evidence ───────────────────────────────
		session.subscribe((event: { type?: string; toolCallId?: string; toolName?: string; args?: unknown; isError?: boolean }) => {
			if (event.type === "tool_execution_start") {
				const toolCallId = String(event.toolCallId ?? "unknown");
				const record: ToolCallRecord = {
					toolCallId,
					toolName: String(event.toolName ?? "unknown"),
					args: sanitizeValue(event.args),
					status: "started",
				};
				toolCalls.set(toolCallId, record);
				log(`tool start: ${record.toolName} (${toolCallId})`);
				return;
			}
			if (event.type === "tool_execution_end") {
				const toolCallId = String(event.toolCallId ?? "unknown");
				const record = toolCalls.get(toolCallId);
				if (record) {
					record.status = event.isError ? "error" : "completed";
					record.isError = event.isError === true;
				}
				log(`tool end: ${String(event.toolName ?? "unknown")} (${toolCallId}) isError=${String(event.isError === true)}`);
			}
		});

		// ── Fresh-delta boundary BEFORE prompting ────────────────────────────
		const initialMessageCount = session.messages.length;

		// `prompt()` reports DISPATCH, not turn success. Do not treat true as success.
		const dispatched = await session.prompt(briefContent);
		if (dispatched === false) {
			fail(
				"brief was handled locally by the session; no model turn was dispatched (prompt() === false is a dispatch status, not a result)",
			);
		}

		const freshMessages = (session.messages as SessionMessage[]).slice(initialMessageCount);
		const assistant = lastAssistantMessage(freshMessages);
		const sessionIdentity = `${session.sessionId}${session.sessionFile ? ` (${session.sessionFile})` : ""}`;

		if (!assistant) {
			fail(`no assistant message in the fresh delta; session ${sessionIdentity}`);
		}

		const stopReason = assistant.stopReason;
		if (stopReason === "error") {
			const detail = bounded(assistant.errorMessage) ?? "no error message reported";
			fail(`reviewer turn failed (stopReason=error): ${detail}; session ${sessionIdentity}`);
		}
		if (stopReason === "aborted") {
			fail(`reviewer turn was aborted before a result; session ${sessionIdentity}`);
		}
		if (stopReason === "length") {
			fail(`reviewer turn hit the output/context length limit; session ${sessionIdentity}`);
		}
		if (stopReason !== "stop" && stopReason !== "end_turn") {
			fail(
				`reviewer turn ended without a successful stopReason (got ${JSON.stringify(stopReason)}); session ${sessionIdentity}`,
			);
		}

		const finalText = messageText(assistant);
		if (finalText.trim().length === 0) {
			fail(`assistant result is empty; session ${sessionIdentity}`);
		}

		const envelope = {
			backend: "native",
			roleSource: realAgentFilePath,
			provider: session.model?.provider,
			model: session.model?.id,
			activeTools: session.getActiveToolNames(),
			sessionId: session.sessionId,
			sessionFile: session.sessionFile,
			toolCalls: [...toolCalls.values()],
			finalText,
		};

		process.stdout.write(`${JSON.stringify(envelope)}\n`);
	} finally {
		// SDK dispose() returns a Promise (agent-session.ts) — awaiting it is required.
		await session.dispose();
	}
}

try {
	await main();
	process.exit(0);
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	if (error instanceof Fatal) {
		console.error(`[review-native] ERROR: ${message}`);
	} else {
		console.error(`[review-native] FATAL: ${message}`);
		if (error instanceof Error && error.stack) console.error(error.stack);
	}
	process.exit(1);
}
