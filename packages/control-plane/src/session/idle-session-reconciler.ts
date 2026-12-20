import type { SandboxStatus, SessionStatus } from "@open-inspect/shared/types/sessions";
import { SessionInternalPaths } from "./contracts";
import type { Logger } from "../logger";
import type { SessionRuntimeClient } from "./runtime-client";

export const IDLE_SESSION_WINDOW_MS = 15 * 60 * 1000;

export const IDLE_NO_SANDBOX_REASON = "idle_no_sandbox";

export const IDLE_SESSION_SWEEP_CRON = "*/5 * * * *";

export const IDLE_SESSION_SWEEP_LIMIT = 100;

export const IDLE_SESSION_SWEEP_PAGES = 3;

const IDLE_SESSION_RECONCILE_TIMEOUT_MS = 10_000;

const LIVE_SANDBOX_STATUSES: ReadonlySet<SandboxStatus> = new Set([
  "spawning",
  "connecting",
  "warming",
  "ready",
  "snapshotting",
]);

export interface IdleJudgementInput {
  status: SessionStatus;
  updatedAt: number;
  sandbox: { status: SandboxStatus; lastHeartbeat: number | null } | null;
  socketAttached: boolean;
  processingStartedAt: number | null;
  held: boolean;
  pendingEnqueuedAt: number | null;
}

export type IdleJudgement = "end" | "not_active" | "held" | "live_sandbox" | "recent_activity";

export function judgeIdleSession(
  input: IdleJudgementInput,
  now: number,
  windowMs: number = IDLE_SESSION_WINDOW_MS
): IdleJudgement {
  if (input.status !== "active") return "not_active";
  if (input.held) return "held";

  const heartbeatFresh =
    input.sandbox?.lastHeartbeat != null && now - input.sandbox.lastHeartbeat <= windowMs;
  if (
    input.sandbox &&
    LIVE_SANDBOX_STATUSES.has(input.sandbox.status) &&
    (input.socketAttached || heartbeatFresh)
  ) {
    return "live_sandbox";
  }

  const lastActivity = Math.max(
    input.updatedAt,
    input.sandbox?.lastHeartbeat ?? 0,
    input.processingStartedAt ?? 0,
    input.pendingEnqueuedAt ?? 0
  );
  if (now - lastActivity <= windowMs) return "recent_activity";

  return "end";
}

export type IdleReconcileOutcome =
  "ended" | "would_end" | "held" | "live_sandbox" | "recent_activity" | "not_active";

export interface IdleReconcileResult {
  outcome: IdleReconcileOutcome;
  status: SessionStatus | null;
}

export interface IdleReconcileDeps {
  getSession(): { status: SessionStatus; updated_at: number } | null;
  getSandbox(): { status: SandboxStatus; lastHeartbeat: number | null } | null;
  getProcessingStartedAt(): number | null;
  getPendingMessageIds(): string[];
  getShutdownHold(): string | null;
  getPendingEnqueuedAt(): number | null;
  stopSandbox(): Promise<void>;
  hasProcessingMessage(): boolean;
  isSocketAttached(): boolean;
  failProcessingMessage(reason: string): Promise<void>;
  failPendingMessage(messageId: string, reason: string): Promise<void>;
  transitionToFailed(): Promise<void>;
  currentStatus(): SessionStatus | null;
}

export class IdleSessionReconciler {
  constructor(private readonly deps: IdleReconcileDeps) {}

  async reconcile(now: number, dryRun: boolean): Promise<IdleReconcileResult> {
    const session = this.deps.getSession();
    if (!session) return { outcome: "not_active", status: null };

    const verdict = judgeIdleSession(
      {
        status: session.status,
        updatedAt: session.updated_at,
        sandbox: this.deps.getSandbox(),
        socketAttached: this.deps.isSocketAttached(),
        processingStartedAt: this.deps.getProcessingStartedAt(),
        held: this.deps.getShutdownHold() !== null,
        pendingEnqueuedAt: this.deps.getPendingEnqueuedAt(),
      },
      now
    );

    if (verdict === "not_active") return { outcome: "not_active", status: session.status };
    if (verdict === "held") return { outcome: "held", status: session.status };
    if (verdict === "live_sandbox") return { outcome: "live_sandbox", status: session.status };
    if (verdict === "recent_activity") {
      return { outcome: "recent_activity", status: session.status };
    }
    if (dryRun) return { outcome: "would_end", status: session.status };

    const reason = `Session ended: no sandbox and no activity for ${IDLE_SESSION_WINDOW_MS / 60_000} minutes (${IDLE_NO_SANDBOX_REASON})`;
    if (this.deps.hasProcessingMessage()) await this.deps.failProcessingMessage(reason);
    for (const messageId of this.deps.getPendingMessageIds()) {
      await this.deps.failPendingMessage(messageId, reason);
    }
    await this.deps.stopSandbox();
    if (this.deps.currentStatus() === "active") await this.deps.transitionToFailed();

    return { outcome: "ended", status: this.deps.currentStatus() };
  }
}

export interface IdleSweepCursor {
  updatedAt: number;
  id: string;
}

export type IdleStaleRow = IdleSweepCursor;

export interface IdleSessionIndex {
  listStaleActiveSessions(
    staleBefore: number,
    limit: number,
    after: IdleSweepCursor | null
  ): Promise<IdleStaleRow[]>;
}

export type IdleSessionOutcome = IdleReconcileOutcome | "missing";

export interface IdleSessionClient {
  reconcileIdle(sessionId: string, dryRun: boolean): Promise<IdleSessionOutcome>;
}

const reconcileResponseOutcomes = new Set<string>([
  "ended",
  "would_end",
  "held",
  "live_sandbox",
  "recent_activity",
  "not_active",
]);

export class SessionIdleReconcileClient implements IdleSessionClient {
  constructor(private readonly sessions: SessionRuntimeClient) {}

  async reconcileIdle(sessionId: string, dryRun: boolean): Promise<IdleSessionOutcome> {
    const response = await this.sessions.fetch(
      sessionId,
      SessionInternalPaths.reconcileIdle,
      { method: "POST", signal: AbortSignal.timeout(IDLE_SESSION_RECONCILE_TIMEOUT_MS) },
      dryRun ? "?dryRun=1" : undefined
    );
    if (response.status === 404) return "missing";
    if (!response.ok) throw new Error(`Idle reconcile failed with status ${response.status}`);
    const body = (await response.json()) as { outcome?: unknown };
    if (typeof body.outcome !== "string" || !reconcileResponseOutcomes.has(body.outcome)) {
      throw new Error("Idle reconcile returned an unrecognized outcome");
    }
    return body.outcome as IdleReconcileOutcome;
  }
}

export interface IdleSweepResult {
  candidates: number;
  ended: number;
  wouldEnd: number;
  kept: number;
  missing: number;
  errored: number;
}

export class IdleSessionSweep {
  constructor(
    private readonly index: IdleSessionIndex,
    private readonly client: IdleSessionClient,
    private readonly log: Logger,
    private readonly limit: number = IDLE_SESSION_SWEEP_LIMIT,
    private readonly pages: number = IDLE_SESSION_SWEEP_PAGES
  ) {}

  async run(now: number, dryRun: boolean): Promise<IdleSweepResult> {
    const result: IdleSweepResult = {
      candidates: 0,
      ended: 0,
      wouldEnd: 0,
      kept: 0,
      missing: 0,
      errored: 0,
    };
    let cursor: IdleSweepCursor | null = null;
    for (let page = 0; page < this.pages; page += 1) {
      let rows: IdleStaleRow[];
      try {
        rows = await this.index.listStaleActiveSessions(
          now - IDLE_SESSION_WINDOW_MS,
          this.limit,
          cursor
        );
      } catch (error) {
        this.log.error("Idle session sweep failed to query candidates", {
          event: "scheduler.idle_session_sweep_query_failed",
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      }
      if (rows.length === 0) break;
      result.candidates += rows.length;
      await this.reconcilePage(
        rows.map((row) => row.id),
        dryRun,
        result
      );
      const last = rows[rows.length - 1]!;
      cursor = { updatedAt: last.updatedAt, id: last.id };
      if (rows.length < this.limit) break;
    }

    this.log.info("Idle session sweep completed", {
      event: "scheduler.idle_session_sweep",
      candidates: result.candidates,
      ended: result.ended,
      would_end: result.wouldEnd,
      kept: result.kept,
      missing: result.missing,
      errored: result.errored,
      dry_run: dryRun,
    });
    return result;
  }

  private async reconcilePage(
    candidates: string[],
    dryRun: boolean,
    result: IdleSweepResult
  ): Promise<void> {
    const outcomes = await Promise.allSettled(
      candidates.map((sessionId) => this.client.reconcileIdle(sessionId, dryRun))
    );
    for (const [index, outcome] of outcomes.entries()) {
      const sessionId = candidates[index]!;
      if (outcome.status === "rejected") {
        result.errored += 1;
        this.log.warn("Idle session reconcile failed", {
          event: "scheduler.idle_session_reconcile_failed",
          session_id: sessionId,
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
        continue;
      }
      if (outcome.value === "ended") {
        result.ended += 1;
        this.log.info("Session ended for no sandbox and no activity", {
          event: "session.idle_no_sandbox_ended",
          session_id: sessionId,
          reason: IDLE_NO_SANDBOX_REASON,
          dry_run: false,
        });
      } else if (outcome.value === "would_end") {
        result.wouldEnd += 1;
        this.log.info("Session would be ended for no sandbox and no activity", {
          event: "session.idle_no_sandbox_ended",
          session_id: sessionId,
          reason: IDLE_NO_SANDBOX_REASON,
          dry_run: true,
        });
      } else if (outcome.value === "missing") {
        result.missing += 1;
      } else if (outcome.value === "held") {
        result.kept += 1;
        this.log.info("Idle session kept: sandbox shutdown is held", {
          event: "scheduler.idle_sweep_skipped_hold",
          session_id: sessionId,
        });
      } else {
        result.kept += 1;
      }
    }
  }
}

export function createIdleSessionSweep(
  index: IdleSessionIndex,
  sessions: SessionRuntimeClient,
  log: Logger
): IdleSessionSweep {
  return new IdleSessionSweep(index, new SessionIdleReconcileClient(sessions), log);
}
