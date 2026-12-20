import type { SlackEnvelope } from "./client";
import { createLogger } from "../logger";
import {
  resolveStatusEmoji,
  type RequestStatus,
  type StatusReactionOverrides,
} from "./status-reactions";

const log = createLogger("request-status", {}, "info", "slack-bot");

const MAX_RATELIMIT_WAIT_MS = 10_000;
const MAX_TRACKED_MESSAGES = 500;
const PERMANENT_ADD_ERRORS = new Set([
  "message_not_found",
  "channel_not_found",
  "not_in_channel",
  "invalid_name",
]);

export interface StatusTarget {
  channel: string;
  messageTs: string;
  threadParentTs?: string;
  traceId?: string;
  from?: readonly RequestStatus[];
}

export interface StatusState {
  applied: Map<string, string>;
  desired: Map<
    string,
    { channel: string; ts: string; emoji: string; stale: readonly string[]; traceId?: string }
  >;
  running: Map<string, Promise<void>>;
}

export interface StatusDeps {
  state: StatusState;
  add: (channel: string, ts: string, name: string) => Promise<SlackEnvelope>;
  remove: (channel: string, ts: string, name: string) => Promise<SlackEnvelope>;
  wait: (ms: number) => Promise<void>;
}

export function createStatusState(): StatusState {
  return { applied: new Map(), desired: new Map(), running: new Map() };
}

function targetTimestamps(target: StatusTarget): string[] {
  const parent = target.threadParentTs;
  return parent !== undefined && parent !== target.messageTs
    ? [target.messageTs, parent]
    : [target.messageTs];
}

async function attempt(fn: () => Promise<SlackEnvelope>): Promise<SlackEnvelope> {
  try {
    return await fn();
  } catch (error) {
    log.warn("request_status.exception", {
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return { ok: false, error: "exception" };
  }
}

async function drive(deps: StatusDeps, key: string): Promise<void> {
  const { state } = deps;
  let rateWaits = 0;
  for (;;) {
    const want = state.desired.get(key);
    if (want === undefined || state.applied.get(key) === want.emoji) {
      state.desired.delete(key);
      state.running.delete(key);
      return;
    }
    const previous = state.applied.get(key);
    const leftovers = previous === undefined ? want.stale : [previous];
    const added = await attempt(() => deps.add(want.channel, want.ts, want.emoji));
    if (!added.ok && added.error === "ratelimited" && rateWaits === 0) {
      rateWaits += 1;
      await deps.wait(Math.min(added.retryAfter ?? 1, MAX_RATELIMIT_WAIT_MS / 1000) * 1000);
      continue;
    }
    if (!added.ok && added.error !== "already_reacted" && added.error !== "delivery_unknown") {
      log.warn("request_status.add", {
        trace_id: want.traceId,
        channel: want.channel,
        message_ts: want.ts,
        reaction: want.emoji,
        slack_error: added.error,
      });
      if (PERMANENT_ADD_ERRORS.has(added.error)) state.desired.delete(key);
      state.running.delete(key);
      return;
    }
    for (const name of new Set(leftovers)) {
      if (name === want.emoji) continue;
      const removed = await attempt(() => deps.remove(want.channel, want.ts, name));
      if (!removed.ok && removed.error !== "no_reaction") {
        log.warn("request_status.remove", {
          trace_id: want.traceId,
          channel: want.channel,
          message_ts: want.ts,
          reaction: name,
          slack_error: removed.error,
        });
      }
    }
    setApplied(state, key, want.emoji);
  }
}

function setApplied(state: StatusState, key: string, emoji: string): void {
  state.applied.delete(key);
  state.applied.set(key, emoji);
  while (state.applied.size > MAX_TRACKED_MESSAGES) {
    const oldest = state.applied.keys().next().value;
    if (oldest === undefined) break;
    state.applied.delete(oldest);
  }
}

function enqueue(
  deps: StatusDeps,
  channel: string,
  ts: string,
  emoji: string,
  stale: readonly string[],
  traceId?: string
): Promise<void> {
  const key = `${channel}:${ts}`;
  deps.state.desired.set(key, { channel, ts, emoji, stale, traceId });
  const running = deps.state.running.get(key);
  if (running !== undefined) return running;
  const run = drive(deps, key);
  deps.state.running.set(key, run);
  return run;
}

/** Shows a request's status as one emoji on each target message. Never throws. */
export async function setRequestStatus(
  deps: StatusDeps,
  target: StatusTarget,
  status: RequestStatus,
  overrides?: StatusReactionOverrides
): Promise<void> {
  const emoji = resolveStatusEmoji(status, overrides);
  const stale = (target.from ?? []).map((from) => resolveStatusEmoji(from, overrides));
  await Promise.all(
    targetTimestamps(target).map((ts) =>
      enqueue(deps, target.channel, ts, emoji, stale, target.traceId)
    )
  );
}

/** Removes the applied status reaction from each target message. Never throws. */
export async function clearRequestStatus(deps: StatusDeps, target: StatusTarget): Promise<void> {
  for (const ts of targetTimestamps(target)) {
    const key = `${target.channel}:${ts}`;
    deps.state.desired.delete(key);
    await deps.state.running.get(key);
    const previous = deps.state.applied.get(key);
    deps.state.applied.delete(key);
    if (previous === undefined) continue;
    const removed = await attempt(() => deps.remove(target.channel, ts, previous));
    if (!removed.ok && removed.error !== "no_reaction") {
      log.warn("request_status.remove", {
        trace_id: target.traceId,
        channel: target.channel,
        message_ts: ts,
        reaction: previous,
        slack_error: removed.error,
      });
    }
  }
}
