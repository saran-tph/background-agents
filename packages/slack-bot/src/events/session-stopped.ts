/**
 * Slack's native stop button. While a thread's session is `processing`, Slack
 * shows a stop button and sends `agent_session_stopped` when someone clicks it.
 * The bot stops the thread's session as that person, and moves the session
 * out of `processing`, which Slack leaves to the app.
 *
 * https://docs.slack.dev/ai/agent-sessions#stopping
 * https://docs.slack.dev/reference/events/agent_session_stopped
 */

import { postEphemeral, postMessage } from "@open-inspect/shared/slack";
import { setAgentSessionStatusBestEffort } from "../activity-status";
import { createLogger } from "../logger";
import { setStatusReaction } from "../reactions";
import { enrollActor, readSessionWork, stopSession } from "../sessions/control-plane-client";
import { lookupThreadSession } from "../sessions/thread-session-store";
import type { Env } from "../types";
import { resolveSlackActorIdentity } from "../user-identity";

const log = createLogger("session-stopped");

export const AGENT_SESSION_STOPPED_EVENT = "agent_session_stopped";

const STOP_VIA = "slack_stop_button";
const STOP_ANNOUNCE_INTERVAL_MS = 60_000;
const lastStopAnnouncement = new Map<string, number>();

function shouldAnnounceStop(sessionId: string, now: number): boolean {
  for (const [id, at] of lastStopAnnouncement) {
    if (now - at >= STOP_ANNOUNCE_INTERVAL_MS) lastStopAnnouncement.delete(id);
  }
  if (lastStopAnnouncement.has(sessionId)) return false;
  lastStopAnnouncement.set(sessionId, now);
  return true;
}

const FORBIDDEN_NOTICE = "You don't have permission to stop this session.";
const ERROR_NOTICE = "I couldn't stop the session. Try again, or stop it from the web app.";
const NO_SESSION_NOTICE =
  "I couldn't find a running session for this thread, so there was nothing to stop.";
const QUEUED_NOTICE =
  "Anything that was running has stopped, but another request is queued or already running. Use Stop again if you want to stop that one too.";

export async function handleAgentSessionStopped(
  event: { channel: string; thread_ts: string; user: string },
  env: Env,
  traceId: string | undefined
): Promise<void> {
  const { channel, thread_ts: threadTs, user } = event;
  const base = { trace_id: traceId, channel, thread_ts: threadTs, slack_user_id: user };
  const notify = async (notice: string) => {
    const posted = await postEphemeral(env.SLACK_BOT_TOKEN, channel, user, notice, {
      thread_ts: threadTs,
    }).catch(() => null);
    if (!posted?.ok) {
      log.warn("slack.agent_session_stopped.notice", { ...base, slack_error: posted?.error });
    }
  };
  const setStatus = (status: "active" | "closed", sessionId?: string) =>
    setAgentSessionStatusBestEffort(env, channel, threadTs, status, {
      event: "stopped",
      traceId,
      sessionId,
    });

  const mapping = await lookupThreadSession(env, channel, threadTs);
  if (mapping?.closed) {
    // The thread's session is finished; only the indicator is left to clear.
    // `closed` is the one status a closed thread still takes.
    log.info("slack.agent_session_stopped", { ...base, outcome: "closed" });
    await setStatus("closed");
    return;
  }
  if (!mapping) {
    // No session yet: a launch failed, or one is still starting and can't be
    // stopped. Clear the indicator either way, so a failed launch can't leave it
    // stuck; a launch that does start shows `processing` again with its first
    // activity refresh.
    log.info("slack.agent_session_stopped", { ...base, outcome: "no_session" });
    await setStatus("active");
    await notify(NO_SESSION_NOTICE);
    return;
  }

  const actor = await resolveSlackActorIdentity(env.SLACK_BOT_TOKEN, user);
  const enrollment = await enrollActor(env, actor, traceId);
  const result =
    enrollment === "enrolled"
      ? await stopSession(env, mapping.sessionId, user, traceId, {
          displayName: actor.displayName,
          via: STOP_VIA,
        })
      : enrollment === "unavailable"
        ? "error"
        : "forbidden";
  log.info("slack.agent_session_stopped", {
    ...base,
    session_id: mapping.sessionId,
    outcome: result,
  });

  if (result === "stopped") {
    log.info("slack.session_stopped_by", {
      ...base,
      session_id: mapping.sessionId,
      stopped_by: user,
      display_name: actor.displayName,
      via: STOP_VIA,
    });
    await setStatusReaction(
      env,
      { channel, messageTs: threadTs, threadParentTs: threadTs, traceId },
      "stopped"
    );
    if (shouldAnnounceStop(mapping.sessionId, Date.now())) {
      try {
        await postMessage(env.SLACK_BOT_TOKEN, channel, `Stopped by <@${user}>`, {
          thread_ts: threadTs,
        });
      } catch (error) {
        log.warn("slack.session_stopped_by.announce", {
          ...base,
          error: error instanceof Error ? error : new Error(String(error)),
        });
      }
    }
    // Stop ends the running turn only; a queued prompt still runs after it.
    if ((await readSessionWork(env, mapping.sessionId, channel, traceId)) === "busy") {
      await notify(QUEUED_NOTICE);
      return;
    }
    // The turn's completion settles its progress message as stopped.
    await setStatus("active", mapping.sessionId);
    return;
  }
  // The session keeps running, so it stays `processing`. The control plane
  // answers 404 to someone who may not read the session, so that is a refusal.
  await notify(result === "error" ? ERROR_NOTICE : FORBIDDEN_NOTICE);
}
