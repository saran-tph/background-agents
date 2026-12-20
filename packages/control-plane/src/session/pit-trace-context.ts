import { parseSlackOrigin } from "../routes/pit-slack-thread";

export const PIT_TRACE_CONTEXT_ENV = "PIT_TRACE_CONTEXT";
export const TRACE_MARKER_PREFIX = "pit-trace: ";
const GROUP = /^[A-Z0-9]{1,20}:\d{1,12}\.\d{1,9}$/;

export interface TraceContextInput {
  callbackContext: string | null;
  firstMessage: string | null;
  githubReview: boolean;
  repoOwner: string | null;
  repoName: string | null;
  branch: string | null;
}

export function parseTraceMarker(content: string | null): { group?: string; pr?: string; part?: string } {
  const line = content?.split("\n").find((l) => l.startsWith(TRACE_MARKER_PREFIX));
  if (!line) return {};
  try {
    const raw = JSON.parse(line.slice(TRACE_MARKER_PREFIX.length)) as Record<string, unknown>;
    const out: { group?: string; pr?: string; part?: string } = {};
    if (typeof raw.group === "string" && GROUP.test(raw.group)) out.group = raw.group;
    for (const key of ["pr", "part"] as const) {
      const v = raw[key];
      if (typeof v === "number" && Number.isInteger(v) && v >= 0) out[key] = String(v);
    }
    return out;
  } catch {
    return {};
  }
}

export function buildTraceContext(i: TraceContextInput): Record<string, string> {
  const ctx: Record<string, string> = { role: i.githubReview ? "reviewer" : "fixer" };
  const origin = parseSlackOrigin(i.callbackContext);
  const marker = i.githubReview ? parseTraceMarker(i.firstMessage) : {};
  const group = origin ? `${origin.channel}:${origin.threadTs}` : marker.group;
  if (group) ctx.group = group;
  if (marker.pr) ctx.pr = marker.pr;
  if (marker.part) ctx.part = marker.part;
  if (i.repoOwner && i.repoName) ctx.repo = `${i.repoOwner}/${i.repoName}`;
  if (i.branch) ctx.branch = i.branch;
  return ctx;
}
