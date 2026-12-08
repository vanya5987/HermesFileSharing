#!/usr/bin/env bun
// Append one review-gate telemetry row to the shared JSONL log.
//
//   bun log-run.ts --gate <checkpoint|correction|final|spec-gate> \
//     --lane <profile-or-route> --model <resolved-pin> --verdict <token> \
//     --run-id <id> [--round n] [--findings n] [--critical n] [--major n] \
//     [--minor n] [--files n] [--lines n] [--spec-sha sha] [--snapshot id] \
//     [--cwd path] [--session id] [--evidence ref] [--outcome token] \
//     [--notes text]
//
// Log path: $REVIEW_GATE_LOG or ~/.ai/logs/review-gate.jsonl
// One row per lane per rendered verdict; disposition follow-ups reuse
// --run-id/--lane/--gate with --verdict disposition --outcome <token>.

import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const GATES = new Set(["checkpoint", "correction", "final", "spec-gate"]);
const LOG =
  process.env.REVIEW_GATE_LOG ?? join(homedir(), ".ai", "logs", "review-gate.jsonl");

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : undefined;
};
const num = (name: string): number | undefined => {
  const v = arg(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const gate = arg("gate");
const lane = arg("lane");
const model = arg("model");
const verdict = arg("verdict");

if (!gate || !GATES.has(gate) || !lane || !model || !verdict) {
  console.error(
    "usage: log-run.ts --gate <checkpoint|correction|final|spec-gate> " +
      "--lane <profile-or-route> --model <pin> --verdict <token> --run-id <id> " +
      "[--round n] [--findings n] [--critical n] [--major n] [--minor n] " +
      "[--files n] [--lines n] [--spec-sha sha] [--snapshot id] [--cwd path] " +
      "[--session id] [--evidence ref] [--outcome token] [--notes text]",
  );
  process.exit(2);
}

const cwd = arg("cwd");
const project = cwd ? (cwd.split("/").filter(Boolean).pop() ?? "unknown") : undefined;
const notes = arg("notes")?.slice(0, 200);

const row: Record<string, unknown> = {
  ts: new Date().toISOString(),
  gate,
  lane,
  model,
  verdict,
};
const set = (key: string, v: string | number | undefined) => {
  if (v !== undefined) row[key] = v;
};
set("run_id", arg("run-id"));
set("round", num("round"));
set("findings", num("findings"));
set("critical", num("critical"));
set("major", num("major"));
set("minor", num("minor"));
set("files", num("files"));
set("lines", num("lines"));
set("spec_sha", arg("spec-sha"));
set("snapshot", arg("snapshot"));
set("project", project);
set("session", arg("session"));
set("evidence", arg("evidence"));
set("outcome", arg("outcome"));
set("notes", notes);

mkdirSync(dirname(LOG), { recursive: true });
appendFileSync(LOG, `${JSON.stringify(row)}\n`);
console.log(JSON.stringify(row));
