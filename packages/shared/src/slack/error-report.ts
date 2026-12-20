import { redactFailureText } from "./failure-redaction";
import type { FailureDescription, FailureInput } from "./failure-messages";

export const DEBUG_REPORT_MAX_BYTES = 64 * 1024;
const MAX_REASON_CHARS = 300;
export const DEBUG_REPORT_MAX_FRAMES = 30;
export const DEBUG_REPORT_MAX_LOG_LINES = 40;
const REQUEST_TEXT_MAX_CHARS = 200;
const PACKAGE_MARKER = "packages/";
const ABSOLUTE_PACKAGE_PATH = /\/[^\s()]*?\/packages\//g;

export interface DebugReportContext {
  repo?: string;
  baseBranch?: string;
  harness?: string;
  model?: string;
  requesterId?: string;
  requestText?: string;
  sessionId?: string;
}

export interface DebugReportInput {
  failure: FailureDescription;
  error: FailureInput;
  component: string;
  deployment: string;
  pitCommit?: string;
  forkCommit?: string;
  context?: DebugReportContext;
  stack?: string;
  logLines?: readonly string[];
  secretValues?: readonly string[];
}

export function sanitiseStack(stack: string, secretValues: readonly string[] = []): string {
  return redactFailureText(stack, secretValues)
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .slice(0, DEBUG_REPORT_MAX_FRAMES)
    .map((line) => line.replace(ABSOLUTE_PACKAGE_PATH, "packages/"))
    .join("\n");
}

function oneLine(value: string | undefined, fallback = "unknown"): string {
  return value && value.trim().length > 0 ? value.replace(/[\r\n]+/g, " ").trim() : fallback;
}

export function buildFixPrompt(input: {
  headline: string;
  component: string;
  likelyFile?: string;
  traceId?: string;
  reproduce?: string;
}): string {
  return [
    "You are fixing a Pit deployment error. Repo: saran-tph/pit (engine fork in vendor/open-inspect).",
    `Error: ${oneLine(input.headline)}`,
    `Where: ${oneLine(input.component)}${input.likelyFile ? `, likely ${oneLine(input.likelyFile)}` : ""}`,
    `Trace: ${oneLine(input.traceId)}`,
    `Reproduce: ${oneLine(input.reproduce, "see the context in this report")}`,
    "Acceptance: the failing path returns the expected user-facing message and the trace id is logged.",
    "Run bash scripts/gates.sh.",
  ].join("\n");
}

function likelyFileOf(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const frame = stack.split("\n").find((line) => line.includes(PACKAGE_MARKER));
  return frame?.match(/packages\/[^\s:)]+/)?.[0];
}

export function buildDebugReport(input: DebugReportInput): string {
  const secrets = input.secretValues ?? [];
  const context = input.context ?? {};
  const reason = input.error.message
    ? truncateChars(
        redactFailureText(input.error.message, secrets).replace(/\s+/g, " ").trim(),
        MAX_REASON_CHARS
      )
    : "none";
  const requestText = context.requestText
    ? truncateChars(redactFailureText(context.requestText, secrets), REQUEST_TEXT_MAX_CHARS)
    : "none";
  const logs = redactFailureText(
    (input.logLines ?? []).slice(-DEBUG_REPORT_MAX_LOG_LINES).join("\n"),
    secrets
  );
  const fixPrompt = buildFixPrompt({
    headline: input.failure.headline,
    component: input.component,
    likelyFile: likelyFileOf(input.stack),
    traceId: input.error.traceId,
    reproduce: context.requestText
      ? `send this request in the same repo: ${requestText}`
      : undefined,
  });
  const report = [
    "# Pit debug report",
    "",
    `**What failed:** ${oneLine(input.failure.headline)}`,
    `**What to do:** ${oneLine(input.failure.whatToDo)}`,
    "",
    "## Error",
    `- code: ${oneLine(input.error.code, "none")}`,
    `- http status: ${input.error.httpStatus ?? "none"}`,
    `- component: ${oneLine(input.component)}`,
    `- reason: ${reason}`,
    "",
    "## Identifiers",
    `- trace id: ${oneLine(input.error.traceId)}`,
    `- session id: ${oneLine(context.sessionId)}`,
    `- deployment: ${oneLine(input.deployment)}`,
    `- pit commit: ${oneLine(input.pitCommit)}`,
    `- fork commit: ${oneLine(input.forkCommit)}`,
    "",
    "## Context",
    `- repo: ${oneLine(context.repo)}`,
    `- base branch: ${oneLine(context.baseBranch)}`,
    `- harness: ${oneLine(context.harness)}`,
    `- model: ${oneLine(context.model)}`,
    `- requester (opaque id): ${oneLine(context.requesterId)}`,
    `- request text (first 200 chars, redacted): ${requestText}`,
    "",
    "## Stack trace",
    "```",
    input.stack ? sanitiseStack(input.stack, secrets) : "not available",
    "```",
    "",
    `## Last ${DEBUG_REPORT_MAX_LOG_LINES} log lines`,
    "```",
    logs.length > 0 ? logs : "not available",
    "```",
    "",
    "## Fix prompt for a coding agent",
    "```",
    fixPrompt,
    "```",
    "",
  ].join("\n");
  if (new TextEncoder().encode(report).byteLength <= DEBUG_REPORT_MAX_BYTES) return report;
  return `${truncateUtf8(report, DEBUG_REPORT_MAX_BYTES - 64)}\n\n[report truncated at 64 KB]\n`;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function truncateChars(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, maxChars).join("");
}

function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return decoder.decode(bytes.subarray(0, end));
}
