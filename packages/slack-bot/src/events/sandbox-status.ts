import { postMessage } from "@open-inspect/shared/slack";
import {
  readSandboxLedger,
  type SandboxLedgerRow,
  type SandboxLedgerTotals,
} from "../sessions/control-plane-client";
import type { Env } from "../types";

const LIVE_LINES = 3;
const ENDED_LINES = 5;
const LIVE_FETCH_LIMIT = LIVE_LINES + 1;
const ENDED_FETCH_LIMIT = 20;

export function parseSandboxStatusCommand(text: string): boolean {
  const normalized = text
    .trim()
    .replace(/^<@[A-Z0-9]+>\s*/i, "")
    .replace(/^@pit\s+/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  return normalized === "sandboxes" || normalized === "sandbox status";
}

function utcClock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

function minutes(ms: number): string {
  return `${Math.floor(ms / 60_000)} min`;
}

function duration(ms: number): string {
  return ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))}s` : minutes(ms);
}

export function formatSandboxStatus(input: {
  live: SandboxLedgerRow[];
  ended: SandboxLedgerRow[];
  totals: SandboxLedgerTotals;
  now: number;
}): string {
  const { live, ended, totals, now } = input;
  const average =
    totals.averageDurationMsEndedToday === null
      ? ""
      : ` · avg ${duration(totals.averageDurationMsEndedToday)}`;
  const lines = [
    `Sandboxes: ${totals.openCount} live · ${totals.startedToday} started today · ${totals.endedToday} ended today${average}`,
  ];

  if (live.length === 0) lines.push("No live sandboxes.");
  for (const row of live.slice(0, LIVE_LINES)) {
    lines.push(
      `live · ${row.repo ?? "no repo"} · session ${row.session_id.slice(0, 8)} · started ${utcClock(row.started_at)} UTC · age ${minutes(now - row.started_at)}`
    );
  }
  const hiddenLive = totals.openCount - Math.min(live.length, LIVE_LINES);
  if (hiddenLive > 0) lines.push(`…and ${hiddenLive} more live`);

  const endedRows = ended.filter((row) => row.ended_at !== null).slice(0, ENDED_LINES);
  if (endedRows.length === 0) lines.push("No ended sandboxes yet.");
  for (const row of endedRows) {
    const endedAt = row.ended_at ?? row.started_at;
    lines.push(
      `ended · ${row.repo ?? "no repo"} · ${row.end_reason ?? "unknown"} · ${duration(endedAt - row.started_at)} · ${utcClock(endedAt)} UTC`
    );
  }
  return lines.join("\n");
}

const REPLY_UNAVAILABLE = "Sandbox status is unavailable right now.";
const REPLY_OWNER_ONLY = "owner only";

export async function handleSandboxStatusCommand(
  event: { channel: string; user: string; threadTs: string },
  env: Env,
  traceId: string | undefined,
  now: number = Date.now()
): Promise<void> {
  const reply = (text: string) =>
    postMessage(env.SLACK_BOT_TOKEN, event.channel, text, { thread_ts: event.threadTs });

  const live = await readSandboxLedger(
    env,
    event.user,
    { limit: LIVE_FETCH_LIMIT, openOnly: true },
    traceId
  );
  if (!live.ok) {
    await reply(live.reason === "owner_only" ? REPLY_OWNER_ONLY : REPLY_UNAVAILABLE);
    return;
  }
  const ended = await readSandboxLedger(
    env,
    event.user,
    { limit: ENDED_FETCH_LIMIT, openOnly: false },
    traceId
  );
  if (!ended.ok) {
    await reply(REPLY_UNAVAILABLE);
    return;
  }
  await reply(
    formatSandboxStatus({
      live: live.report.rows,
      ended: ended.report.rows,
      totals: live.report.totals,
      now,
    })
  );
}
