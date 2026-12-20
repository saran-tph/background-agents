import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxLedgerRow, SandboxLedgerRead } from "../sessions/control-plane-client";
import type { Env } from "../types";

const { postMessage, readSandboxLedger } = vi.hoisted(() => ({
  postMessage: vi.fn(async () => ({ ok: true })),
  readSandboxLedger: vi.fn(),
}));

vi.mock("@open-inspect/shared/slack", () => ({ postMessage }));
vi.mock("../sessions/control-plane-client", () => ({ readSandboxLedger }));

import {
  formatSandboxStatus,
  handleSandboxStatusCommand,
  parseSandboxStatusCommand,
} from "./sandbox-status";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const MIN = 60_000;

function row(overrides: Partial<SandboxLedgerRow> = {}): SandboxLedgerRow {
  return {
    id: "sandbox-acme-web-1",
    session_id: "a1b2c3d4-0000-0000-0000-000000000000",
    repo: "acme/web",
    started_at: NOW - 30 * MIN,
    ready_at: NOW - 29 * MIN,
    ended_at: null,
    end_reason: null,
    ended_by: null,
    last_activity_at: NOW - 3 * MIN,
    ...overrides,
  };
}

function endedRow(i: number): SandboxLedgerRow {
  return row({
    id: `sandbox-ended-${i}`,
    started_at: NOW - (60 + i) * MIN,
    ended_at: NOW - (50 + i) * MIN,
    end_reason: "done_idle_timeout",
    last_activity_at: null,
  });
}

const totals = {
  openCount: 1,
  startedToday: 4,
  endedToday: 3,
  averageDurationMsEndedToday: 12 * MIN,
};

describe("parseSandboxStatusCommand", () => {
  it.each([
    "sandboxes",
    "  Sandboxes  ",
    "sandbox status",
    "SANDBOX   STATUS",
    "<@U0BOT> sandboxes",
    "<@U0BOT>   sandbox status",
    "@Pit sandboxes",
  ])("accepts %j", (text) => {
    expect(parseSandboxStatusCommand(text)).toBe(true);
  });

  it.each(["", "sandboxes please", "start sandboxes", "sandbox", "run a session", "<@U0BOT>"])(
    "rejects %j, which is left to the normal prompt path",
    (text) => {
      expect(parseSandboxStatusCommand(text)).toBe(false);
    }
  );
});

describe("formatSandboxStatus", () => {
  it("fits in ten lines even with many live and ended sandboxes", () => {
    const live = Array.from({ length: 4 }, (_, i) => row({ id: `live-${i}` }));
    const ended = Array.from({ length: 8 }, (_, i) => endedRow(i));
    const text = formatSandboxStatus({
      live,
      ended,
      totals: { ...totals, openCount: 6 },
      now: NOW,
    });
    const lines = text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines[0]).toBe("Sandboxes: 6 live · 4 started today · 3 ended today · avg 12 min");
    expect(lines).toContain("…and 3 more live");
    expect(lines.filter((line) => line.startsWith("ended ·"))).toHaveLength(5);
  });

  it("shows the age since start, and the ended reason and duration", () => {
    const text = formatSandboxStatus({
      live: [row()],
      ended: [endedRow(0)],
      totals,
      now: NOW,
    });
    expect(text).toContain("live · acme/web · session a1b2c3d4 · started 11:30 UTC · age 30 min");
    expect(text).toContain("ended · acme/web · done_idle_timeout · 10 min · 11:10 UTC");
  });

  it("says plainly when nothing is live or has ended", () => {
    const text = formatSandboxStatus({
      live: [],
      ended: [],
      totals: { openCount: 0, startedToday: 0, endedToday: 0, averageDurationMsEndedToday: null },
      now: NOW,
    });
    expect(text.split("\n")).toEqual([
      "Sandboxes: 0 live · 0 started today · 0 ended today",
      "No live sandboxes.",
      "No ended sandboxes yet.",
    ]);
  });
});

describe("handleSandboxStatusCommand", () => {
  const env = { SLACK_BOT_TOKEN: "bot-token-test" } as unknown as Env;
  const event = { channel: "D1", user: "U1", threadTs: "1700.1" };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("replies in the thread with the owner-only notice for a non-owner", async () => {
    readSandboxLedger.mockResolvedValue({
      ok: false,
      reason: "owner_only",
    } satisfies SandboxLedgerRead);

    await handleSandboxStatusCommand(event, env, "trace-1", NOW);

    expect(readSandboxLedger).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith("bot-token-test", "D1", "owner only", {
      thread_ts: "1700.1",
    });
  });

  it("replies with one compact list for the owner", async () => {
    readSandboxLedger
      .mockResolvedValueOnce({ ok: true, report: { rows: [row()], totals } })
      .mockResolvedValueOnce({ ok: true, report: { rows: [endedRow(0)], totals } });

    await handleSandboxStatusCommand(event, env, "trace-1", NOW);

    expect(postMessage).toHaveBeenCalledTimes(1);
    const [, , text] = postMessage.mock.calls[0] as unknown as [string, string, string];
    expect(text.split("\n").length).toBeLessThanOrEqual(10);
    expect(text).toContain("live · acme/web");
    expect(text).toContain("ended · acme/web");
  });

  it("reports unavailability instead of guessing when the control plane fails", async () => {
    readSandboxLedger.mockResolvedValue({ ok: false, reason: "unavailable" });

    await handleSandboxStatusCommand(event, env, undefined, NOW);

    expect(postMessage).toHaveBeenCalledWith(
      "bot-token-test",
      "D1",
      "Sandbox status is unavailable right now.",
      {
        thread_ts: "1700.1",
      }
    );
  });
});
