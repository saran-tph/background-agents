import { SessionInternalPaths } from "../session/contracts";
import { IDLE_SESSION_WINDOW_MS } from "../session/idle-session-reconciler";
import type { SessionRuntimeClient } from "../session/runtime-client";
import type { SqlDatabase } from "../db/sql-database";
import type { Logger } from "../logger";

export const SANDBOX_ORPHAN_IDLE_MS = IDLE_SESSION_WINDOW_MS;

export const SANDBOX_ORPHAN_SWEEP_LIMIT = 100;

export const SANDBOX_ORPHAN_SWEEP_PAGES = 3;

export const SANDBOX_LEDGER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const SANDBOX_LEDGER_PRUNE_LIMIT = 100;

const ORPHAN_STOP_TIMEOUT_MS = 10_000;

export interface OpenSandboxRow {
  id: string;
  session_id: string;
  started_at: number;
  last_activity_at: number | null;
  session_updated_at: number | null;
  stop_failed: number;
}

export type OrphanVerdict = "live" | "idle" | "unconfirmed";

export function judgeOpenSandbox(row: OpenSandboxRow, now: number): OrphanVerdict {
  if (row.stop_failed === 1) return "unconfirmed";
  const lastActivity = Math.max(
    row.started_at,
    row.last_activity_at ?? 0,
    row.session_updated_at ?? 0
  );
  return now - lastActivity > SANDBOX_ORPHAN_IDLE_MS ? "idle" : "live";
}

export interface SandboxScanCursor {
  startedAt: number;
  id: string;
}

export interface SandboxOrphanIndex {
  listOpen(limit: number, after: SandboxScanCursor | null): Promise<OpenSandboxRow[]>;
  pruneEnded(endedBefore: number, limit: number): Promise<number>;
}

export class D1SandboxOrphanIndex implements SandboxOrphanIndex {
  constructor(private readonly db: SqlDatabase) {}

  async listOpen(limit: number, after: SandboxScanCursor | null): Promise<OpenSandboxRow[]> {
    const select = `SELECT l.id AS id, l.session_id AS session_id, l.started_at AS started_at,
                l.last_activity_at AS last_activity_at, l.stop_failed AS stop_failed,
                s.updated_at AS session_updated_at
         FROM sandbox_ledger l
         LEFT JOIN sessions s ON s.id = l.session_id`;
    const statement = after
      ? this.db
          .prepare(
            `${select}
         WHERE l.ended_at IS NULL AND (l.started_at > ? OR (l.started_at = ? AND l.id > ?))
         ORDER BY l.started_at ASC, l.id ASC
         LIMIT ?`
          )
          .bind(after.startedAt, after.startedAt, after.id, limit)
      : this.db
          .prepare(
            `${select}
         WHERE l.ended_at IS NULL
         ORDER BY l.started_at ASC, l.id ASC
         LIMIT ?`
          )
          .bind(limit);
    const result = await statement.all<OpenSandboxRow>();
    return result.results ?? [];
  }

  async pruneEnded(endedBefore: number, limit: number): Promise<number> {
    const result = await this.db
      .prepare(
        `DELETE FROM sandbox_ledger
         WHERE id IN (
           SELECT id FROM sandbox_ledger
           WHERE ended_at IS NOT NULL AND ended_at < ?
           LIMIT ?
         )`
      )
      .bind(endedBefore, limit)
      .run();
    return result.meta.changes;
  }
}

export type OrphanStopOutcome = "requested" | "kept" | "missing";

export interface SandboxOrphanTerminator {
  stop(sessionId: string): Promise<OrphanStopOutcome>;
}

export class SessionOrphanTerminator implements SandboxOrphanTerminator {
  constructor(private readonly sessions: SessionRuntimeClient) {}

  async stop(sessionId: string): Promise<OrphanStopOutcome> {
    const response = await this.sessions.fetch(
      sessionId,
      SessionInternalPaths.stopOrphanedSandbox,
      {
        method: "POST",
        signal: AbortSignal.timeout(ORPHAN_STOP_TIMEOUT_MS),
      }
    );
    if (response.status === 404) return "missing";
    if (!response.ok) throw new Error(`Orphan stop failed with status ${response.status}`);
    const body = (await response.json()) as { status?: unknown };
    return body.status === "kept" ? "kept" : "requested";
  }
}

export interface SandboxOrphanSweepResult {
  scanned: number;
  live: number;
  suspected: number;
  unconfirmed: number;
  requested: number;
  kept: number;
  missing: number;
  errored: number;
  pruned: number;
  suspectedIds: string[];
  dryRun: boolean;
  providerListing: "unsupported";
}

export class SandboxOrphanSweep {
  constructor(
    private readonly index: SandboxOrphanIndex,
    private readonly terminator: SandboxOrphanTerminator,
    private readonly log: Pick<Logger, "info" | "warn">,
    private readonly limit: number = SANDBOX_ORPHAN_SWEEP_LIMIT,
    private readonly pages: number = SANDBOX_ORPHAN_SWEEP_PAGES
  ) {}

  async run(now: number, enforce: boolean): Promise<SandboxOrphanSweepResult> {
    const dryRun = !enforce;
    const result: SandboxOrphanSweepResult = {
      scanned: 0,
      live: 0,
      suspected: 0,
      unconfirmed: 0,
      requested: 0,
      kept: 0,
      missing: 0,
      errored: 0,
      pruned: 0,
      suspectedIds: [],
      dryRun,
      providerListing: "unsupported",
    };

    try {
      result.pruned = await this.index.pruneEnded(
        now - SANDBOX_LEDGER_RETENTION_MS,
        SANDBOX_LEDGER_PRUNE_LIMIT
      );
    } catch (error) {
      this.log.warn("Sandbox ledger retention prune failed", {
        event: "scheduler.sandbox_ledger_prune_failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const suspectedSessions = new Set<string>();
    let cursor: SandboxScanCursor | null = null;
    for (let page = 0; page < this.pages; page += 1) {
      let rows: OpenSandboxRow[];
      try {
        rows = await this.index.listOpen(this.limit, cursor);
      } catch (error) {
        this.log.warn("Sandbox orphan sweep failed to query open rows", {
          event: "scheduler.sandbox_orphan_sweep_query_failed",
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      }
      if (rows.length === 0) break;
      result.scanned += rows.length;
      for (const row of rows) {
        const verdict = judgeOpenSandbox(row, now);
        if (verdict === "live") {
          result.live += 1;
          continue;
        }
        result.suspected += 1;
        if (verdict === "unconfirmed") result.unconfirmed += 1;
        result.suspectedIds.push(row.id);
        suspectedSessions.add(row.session_id);
      }
      const last = rows[rows.length - 1]!;
      cursor = { startedAt: last.started_at, id: last.id };
      if (rows.length < this.limit) break;
    }

    if (!dryRun) {
      for (const sessionId of suspectedSessions) {
        try {
          const outcome = await this.terminator.stop(sessionId);
          if (outcome === "requested") result.requested += 1;
          else if (outcome === "kept") result.kept += 1;
          else result.missing += 1;
        } catch (error) {
          result.errored += 1;
          this.log.warn("Sandbox orphan stop request failed", {
            event: "scheduler.sandbox_orphan_stop_failed",
            session_id: sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    this.log.info("Sandbox orphan sweep completed", {
      event: "scheduler.sandbox_orphan_sweep",
      scanned: result.scanned,
      live: result.live,
      suspected: result.suspected,
      unconfirmed: result.unconfirmed,
      requested: result.requested,
      kept: result.kept,
      missing: result.missing,
      errored: result.errored,
      pruned: result.pruned,
      suspected_ids: result.suspectedIds,
      dry_run: dryRun,
      provider_listing: result.providerListing,
    });
    return result;
  }
}

export function createSandboxOrphanSweep(
  db: SqlDatabase,
  sessions: SessionRuntimeClient,
  log: Pick<Logger, "info" | "warn">
): SandboxOrphanSweep {
  return new SandboxOrphanSweep(
    new D1SandboxOrphanIndex(db),
    new SessionOrphanTerminator(sessions),
    log
  );
}
