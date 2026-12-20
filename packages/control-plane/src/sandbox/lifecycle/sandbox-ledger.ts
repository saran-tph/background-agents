import type { SqlDatabase } from "../../db/sql-database";
import type { Logger } from "../../logger";

export const SANDBOX_END_REASONS = [
  "done_idle_timeout",
  "stop_requested",
  "session_ended",
  "spawn_failed",
  "error",
  "ttl",
  "reconciler_idle",
  "restored_replaced",
  "unknown",
] as const;

export type SandboxEndReason = (typeof SANDBOX_END_REASONS)[number];

export type SandboxEndedBy = "engine" | "modal" | `slack:${string}`;

export const LEDGER_WRITE_TIMEOUT_MS = 2_000;

export interface SandboxStartRecord {
  id: string;
  sessionId: string;
  repo: string | null;
  provider: string;
  startedAt: number;
}

export interface SandboxLedger {
  recordStart(record: SandboxStartRecord): Promise<void>;
  recordReady(id: string | null, readyAt: number): Promise<void>;
  recordEnd(
    id: string | null,
    reason: SandboxEndReason,
    endedAt: number,
    endedBy?: SandboxEndedBy
  ): Promise<void>;
  recordStopFailed(id: string | null, at: number): Promise<void>;
}

export const NOOP_SANDBOX_LEDGER: SandboxLedger = {
  async recordStart() {},
  async recordReady() {},
  async recordEnd() {},
  async recordStopFailed() {},
};

export function boundedSandboxLedger(
  inner: SandboxLedger,
  timeoutMs: number,
  log: Pick<Logger, "warn">
): SandboxLedger {
  const bound = (operation: string, id: string | null, write: () => Promise<void>) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        log.warn("Sandbox ledger write timed out; continuing", {
          event: "sandbox.ledger_write_timeout",
          operation,
          sandbox_id: id,
          timeout_ms: timeoutMs,
        });
        resolve();
      }, timeoutMs);
      Promise.resolve()
        .then(write)
        .catch(() => undefined)
        .then(() => {
          clearTimeout(timer);
          resolve();
        });
    });
  return {
    recordStart: (record) => bound("start", record.id, () => inner.recordStart(record)),
    recordReady: (id, readyAt) => bound("ready", id, () => inner.recordReady(id, readyAt)),
    recordEnd: (id, reason, endedAt, endedBy) =>
      bound("end", id, () =>
        endedBy === undefined
          ? inner.recordEnd(id, reason, endedAt)
          : inner.recordEnd(id, reason, endedAt, endedBy)
      ),
    recordStopFailed: (id, at) => bound("stop_failed", id, () => inner.recordStopFailed(id, at)),
  };
}

export class D1SandboxLedger implements SandboxLedger {
  constructor(
    private readonly db: SqlDatabase,
    private readonly log: Pick<Logger, "warn">
  ) {}

  async recordStart(record: SandboxStartRecord): Promise<void> {
    await this.write("start", record.id, () =>
      this.db
        .prepare(
          `INSERT INTO sandbox_ledger (id, session_id, repo, provider, started_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`
        )
        .bind(
          record.id,
          record.sessionId,
          record.repo,
          record.provider,
          record.startedAt,
          record.startedAt
        )
        .run()
    );
  }

  async recordReady(id: string | null, readyAt: number): Promise<void> {
    if (id === null) return;
    await this.write("ready", id, () =>
      this.db
        .prepare(
          `UPDATE sandbox_ledger
           SET ready_at = COALESCE(ready_at, ?), updated_at = ?
           WHERE id = ? AND ended_at IS NULL`
        )
        .bind(readyAt, readyAt, id)
        .run()
    );
  }

  async recordEnd(
    id: string | null,
    reason: SandboxEndReason,
    endedAt: number,
    endedBy: SandboxEndedBy = "engine"
  ): Promise<void> {
    if (id === null) return;
    await this.write("end", id, () =>
      this.db
        .prepare(
          `UPDATE sandbox_ledger
           SET ended_at = ?, end_reason = ?, ended_by = ?, updated_at = ?
           WHERE id = ? AND ended_at IS NULL`
        )
        .bind(endedAt, reason, endedBy, endedAt, id)
        .run()
    );
  }

  async recordStopFailed(id: string | null, at: number): Promise<void> {
    if (id === null) return;
    await this.write("stop_failed", id, () =>
      this.db
        .prepare(
          `UPDATE sandbox_ledger
           SET stop_failed = 1, updated_at = ?
           WHERE id = ? AND ended_at IS NULL`
        )
        .bind(at, id)
        .run()
    );
  }

  private async write(operation: string, id: string, statement: () => Promise<unknown>) {
    try {
      await statement();
    } catch (error) {
      this.log.warn("Sandbox ledger write failed", {
        event: "sandbox.ledger_write_failed",
        operation,
        sandbox_id: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function sandboxEndReasonForShutdown(reason: string | null | undefined): SandboxEndReason {
  switch (reason) {
    case "inactivity_timeout":
      return "done_idle_timeout";
    case "session_archived":
      return "session_ended";
    case "sandbox_lifetime_expiring":
      return "ttl";
    case "heartbeat_timeout":
    case "fatal_runtime_error":
    case "prompt_dispatch_send_failed":
    case "stop_send_failed":
    case "stop_alarm_failed":
    case "stop_confirmation_timeout":
      return "error";
    default:
      return "unknown";
  }
}
