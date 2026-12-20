import {
  addReaction,
  DEFAULT_STATUS_EMOJI,
  removeReaction,
  type RequestStatus,
  type StatusReactionOverrides,
} from "@open-inspect/shared/slack";
import {
  clearRequestStatus,
  createStatusState,
  setRequestStatus,
  type StatusDeps,
  type StatusTarget,
} from "@open-inspect/shared/slack/request-status";
import type { Env } from "./types";

const statusState = createStatusState();

function statusDeps(env: Env): StatusDeps {
  return {
    state: statusState,
    add: (channel, ts, name) => addReaction(env.SLACK_BOT_TOKEN, channel, ts, name),
    remove: (channel, ts, name) => removeReaction(env.SLACK_BOT_TOKEN, channel, ts, name),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** React to a request the bot took on. Returns whether the reaction is there. Never throws. */
export async function addWorkingReaction(
  env: Env,
  channel: string,
  messageTs: string,
  traceId?: string
): Promise<boolean> {
  await setRequestStatus(statusDeps(env), { channel, messageTs, traceId }, "received");
  return statusState.applied.get(`${channel}:${messageTs}`) === DEFAULT_STATUS_EMOJI.received;
}

export interface StatusReactionOptions {
  from?: readonly RequestStatus[];
  overrides?: StatusReactionOverrides;
}

export async function setStatusReaction(
  env: Env,
  target: StatusTarget,
  status: RequestStatus,
  options: StatusReactionOptions = {}
): Promise<void> {
  await setRequestStatus(
    statusDeps(env),
    { ...target, from: options.from },
    status,
    options.overrides
  );
}

/** Take back the reaction from a request that never started a turn. Never throws. */
export async function removeWorkingReaction(
  env: Env,
  channel: string,
  messageTs: string,
  traceId?: string
): Promise<void> {
  await clearRequestStatus(statusDeps(env), { channel, messageTs, traceId });
}

/** Forgets every applied status so tests that reuse message timestamps start clean. */
export function resetWorkingStatusForTests(): void {
  statusState.applied.clear();
  statusState.desired.clear();
  statusState.running.clear();
}
