import {
  buildDebugReport,
  completeExternalUpload,
  createFailureThrottle,
  describeFailure,
  ERROR_INGEST_HEADERS,
  formatFailureMessage,
  getExternalUploadUrl,
  postMessage,
  secretValuesFromEnv,
  signErrorIngest,
  uploadToExternalUrl,
  type DebugReportContext,
  type FailureDescription,
  type FailureInput,
} from "@open-inspect/shared/slack";
import { setStatusReaction } from "./reactions";
import { createLogger } from "./logger";
import type { Env } from "./types";

const log = createLogger("error-messages");
let throttle = createFailureThrottle(60_000);

export function resetErrorReportThrottleForTests(): void {
  throttle = createFailureThrottle(60_000);
}
const DEFAULT_MODE = "snippet";
const MODES = ["off", "snippet", "link", "both"] as const;
type ReportMode = (typeof MODES)[number];

export function resolveReportMode(raw: string | undefined): ReportMode {
  const value = raw?.trim().toLowerCase();
  return (MODES as readonly string[]).includes(value ?? "") ? (value as ReportMode) : DEFAULT_MODE;
}

export interface ReportFailureOptions {
  channel: string;
  threadTs: string;
  error: FailureInput;
  component: string;
  statusTarget?: { messageTs: string; threadParentTs?: string };
  context?: DebugReportContext;
  stack?: string;
  logLines?: readonly string[];
  footer?: string;
}

function fileSafe(value: string | undefined): string {
  return (value ?? "unknown").replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80) || "unknown";
}

async function uploadDebugReport(
  env: Env,
  options: ReportFailureOptions,
  body: string
): Promise<void> {
  const token = env.SLACK_BOT_TOKEN;
  const traceId = options.error.traceId;
  const bytes = new TextEncoder().encode(body);
  const target = await getExternalUploadUrl(token, {
    filename: `pit-debug-${fileSafe(traceId)}.md`,
    length: bytes.byteLength,
  });
  if (!target.ok) {
    log.warn("error_report.upload_url", { trace_id: traceId, slack_error: target.error });
    return;
  }
  const sent = await uploadToExternalUrl(target.upload_url, bytes, "text/markdown");
  if (!sent.ok) {
    log.warn("error_report.upload", { trace_id: traceId, slack_error: sent.error });
    return;
  }
  const done = await completeExternalUpload(token, {
    files: [{ id: target.file_id, title: `Pit debug report ${traceId ?? "unknown"}` }],
    channelId: options.channel,
    threadTs: options.threadTs,
  });
  if (!done.ok) log.warn("error_report.complete", { trace_id: traceId, slack_error: done.error });
}

async function ingestReport(
  env: Env,
  failure: FailureDescription,
  options: ReportFailureOptions,
  body: string
): Promise<string | null> {
  const url = env.PIT_ERROR_INGEST_URL;
  const secret = env.PIT_ERROR_INGEST_SECRET;
  if (!url || !secret || !env.PIT_PORTAL_URL) return null;
  const traceId = options.error.traceId ?? null;
  const payload = JSON.stringify({
    id: crypto.randomUUID(),
    project: null,
    traceId,
    sessionId: options.context?.sessionId ?? null,
    component: options.component,
    headline: failure.headline,
    body,
  });
  const timestamp = Date.now();
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [ERROR_INGEST_HEADERS.timestamp]: String(timestamp),
      [ERROR_INGEST_HEADERS.signature]: await signErrorIngest(secret, timestamp, payload),
    },
    body: payload,
  });
  if (!response.ok) {
    log.warn("error_report.ingest", { trace_id: traceId, http_status: response.status });
    return null;
  }
  const result = (await response.json()) as { id?: unknown };
  return typeof result.id === "string" ? result.id : null;
}

export async function reportFailure(env: Env, options: ReportFailureOptions): Promise<void> {
  try {
    const failure = describeFailure(options.error);
    const traceId = options.error.traceId;
    const secretValues = secretValuesFromEnv(env as unknown as Record<string, unknown>);
    const throttleKey = `${options.channel}:${options.threadTs}:${options.error.code ?? failure.headline}`;
    const allowed = throttle.allow(throttleKey);
    const mode = resolveReportMode(env.ERROR_REPORTS_MODE);
    const body =
      mode === "off" || !allowed
        ? null
        : buildDebugReport({
            failure,
            error: options.error,
            component: options.component,
            deployment: env.DEPLOYMENT_NAME,
            context: options.context,
            stack: options.stack,
            logLines: options.logLines,
            secretValues,
          });
    const wantsLink = mode === "link" || mode === "both";
    let reportId: string | null = null;
    if (body !== null && wantsLink) {
      try {
        reportId = await ingestReport(env, failure, options, body);
      } catch (error) {
        log.warn("error_report.ingest_failed", {
          trace_id: traceId,
          error: error instanceof Error ? error : new Error(String(error)),
        });
      }
    }
    if (allowed) {
      const link =
        reportId && env.PIT_PORTAL_URL
          ? `\nDebug report: ${env.PIT_PORTAL_URL}/errors/${reportId}`
          : "";
      const footer = options.footer ? `\n${options.footer}` : "";
      await postMessage(
        env.SLACK_BOT_TOKEN,
        options.channel,
        `${formatFailureMessage(failure, { traceId, reason: options.error.message, secretValues })}${link}${footer}`,
        { thread_ts: options.threadTs }
      );
    } else {
      log.info("error_report.throttled", { trace_id: traceId, code: options.error.code });
    }
    if (options.statusTarget) {
      await setStatusReaction(
        env,
        { channel: options.channel, ...options.statusTarget, traceId },
        failure.status
      );
    }
    if (body === null) return;
    const wantsSnippet = mode === "snippet" || mode === "both" || (wantsLink && reportId === null);
    if (wantsSnippet) await uploadDebugReport(env, options, body);
  } catch (error) {
    log.error("error_report.failed", {
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
}
