import { describe, expect, it } from "vitest";
import { sqliteSandboxLedgerDb } from "../../test/support/sqlite-sandbox-ledger";
import {
  parseSandboxLedgerLimit,
  readSandboxLedger,
  SANDBOX_LEDGER_DEFAULT_LIMIT,
  SANDBOX_LEDGER_MAX_LIMIT,
  utcDayStart,
} from "./sandbox-ledger-report";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const TODAY = utcDayStart(NOW);
const HOUR = 60 * 60 * 1000;

function insert(
  sql: ReturnType<typeof sqliteSandboxLedgerDb>["sql"],
  row: {
    id: string;
    started_at: number;
    ended_at?: number | null;
    end_reason?: string | null;
  }
) {
  sql
    .prepare(
      `INSERT INTO sandbox_ledger (id, session_id, repo, provider, started_at, ended_at, end_reason, updated_at)
       VALUES (?, 's', 'acme/web', 'modal', ?, ?, ?, ?)`
    )
    .run(row.id, row.started_at, row.ended_at ?? null, row.end_reason ?? null, row.started_at);
}

describe("parseSandboxLedgerLimit", () => {
  it("defaults, floors at one and caps at the maximum", () => {
    expect(parseSandboxLedgerLimit(null)).toBe(SANDBOX_LEDGER_DEFAULT_LIMIT);
    expect(parseSandboxLedgerLimit("abc")).toBe(SANDBOX_LEDGER_DEFAULT_LIMIT);
    expect(parseSandboxLedgerLimit("0")).toBe(1);
    expect(parseSandboxLedgerLimit("5000")).toBe(SANDBOX_LEDGER_MAX_LIMIT);
  });
});

describe("readSandboxLedger", () => {
  it("returns open rows only when asked, newest first, with today's totals", async () => {
    const { db, sql } = sqliteSandboxLedgerDb();
    insert(sql, { id: "old-open", started_at: TODAY - HOUR });
    insert(sql, { id: "today-open", started_at: TODAY + HOUR });
    insert(sql, {
      id: "today-ended",
      started_at: TODAY + HOUR,
      ended_at: TODAY + 3 * HOUR,
      end_reason: "done_idle_timeout",
    });
    insert(sql, {
      id: "yesterday-ended",
      started_at: TODAY - 5 * HOUR,
      ended_at: TODAY - 4 * HOUR,
      end_reason: "error",
    });

    const open = await readSandboxLedger(db, { limit: 10, openOnly: true, now: NOW });
    expect(open.rows.map((row) => row.id)).toEqual(["today-open", "old-open"]);

    const all = await readSandboxLedger(db, { limit: 2, openOnly: false, now: NOW });
    expect(all.rows).toHaveLength(2);

    expect(open.totals).toEqual({
      openCount: 2,
      startedToday: 2,
      endedToday: 1,
      averageDurationMsEndedToday: 2 * HOUR,
    });
  });

  it("reports a null average when nothing ended today", async () => {
    const { db, sql } = sqliteSandboxLedgerDb();
    insert(sql, { id: "a", started_at: TODAY - HOUR });
    const report = await readSandboxLedger(db, { limit: 10, openOnly: false, now: NOW });
    expect(report.totals).toEqual({
      openCount: 1,
      startedToday: 0,
      endedToday: 0,
      averageDurationMsEndedToday: null,
    });
  });

  it("returns zero totals for an empty ledger", async () => {
    const { db } = sqliteSandboxLedgerDb();
    const report = await readSandboxLedger(db, { limit: 10, openOnly: false, now: NOW });
    expect(report).toEqual({
      rows: [],
      totals: { openCount: 0, startedToday: 0, endedToday: 0, averageDurationMsEndedToday: null },
    });
  });
});
