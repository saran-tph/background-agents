import type { SqlDatabase } from "../db/sql-database";

export const SANDBOX_LEDGER_DEFAULT_LIMIT = 10;

export const SANDBOX_LEDGER_MAX_LIMIT = 100;

export interface SandboxLedgerRow {
  id: string;
  session_id: string;
  repo: string | null;
  started_at: number;
  ready_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  ended_by: string | null;
  last_activity_at: number | null;
}

export interface SandboxLedgerTotals {
  openCount: number;
  startedToday: number;
  endedToday: number;
  averageDurationMsEndedToday: number | null;
}

export interface SandboxLedgerReport {
  rows: SandboxLedgerRow[];
  totals: SandboxLedgerTotals;
}

export function parseSandboxLedgerLimit(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return SANDBOX_LEDGER_DEFAULT_LIMIT;
  return Math.min(Math.max(parsed, 1), SANDBOX_LEDGER_MAX_LIMIT);
}

export function utcDayStart(nowMs: number): number {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export async function readSandboxLedger(
  db: SqlDatabase,
  options: { limit: number; openOnly: boolean; now: number }
): Promise<SandboxLedgerReport> {
  const dayStart = utcDayStart(options.now);
  const columns = `SELECT id, session_id, repo, started_at, ready_at, ended_at, end_reason, ended_by,
              last_activity_at
       FROM sandbox_ledger`;
  const rows = options.openOnly
    ? await db
        .prepare(`${columns} WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT ?`)
        .bind(options.limit)
        .all<SandboxLedgerRow>()
    : await db
        .prepare(`${columns} ORDER BY started_at DESC LIMIT ?`)
        .bind(options.limit)
        .all<SandboxLedgerRow>();

  const totals = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END), 0) AS openCount,
         COALESCE(SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END), 0) AS startedToday,
         COALESCE(SUM(CASE WHEN ended_at >= ? THEN 1 ELSE 0 END), 0) AS endedToday,
         AVG(CASE WHEN ended_at >= ? THEN ended_at - started_at END) AS averageDurationMsEndedToday
       FROM sandbox_ledger`
    )
    .bind(dayStart, dayStart, dayStart)
    .first<SandboxLedgerTotals>();

  return {
    rows: rows.results ?? [],
    totals: {
      openCount: totals?.openCount ?? 0,
      startedToday: totals?.startedToday ?? 0,
      endedToday: totals?.endedToday ?? 0,
      averageDurationMsEndedToday: totals?.averageDurationMsEndedToday ?? null,
    },
  };
}
