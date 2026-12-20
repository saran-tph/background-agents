import { describe, expect, it, vi } from "vitest";
import type { SandboxStatus, SessionStatus } from "@open-inspect/shared/types/sessions";
import type { Logger } from "../logger";
import {
  IDLE_NO_SANDBOX_REASON,
  IDLE_SESSION_WINDOW_MS,
  IdleSessionReconciler,
  IdleSessionSweep,
  judgeIdleSession,
  type IdleReconcileDeps,
} from "./idle-session-reconciler";

function createLog(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
}

const NOW = 10_000_000_000;
const MINUTE = 60_000;

interface FakeSession {
  id: string;
  status: SessionStatus;
  updatedAt: number;
  sandbox: { status: SandboxStatus; lastHeartbeat: number | null } | null;
  socketAttached: boolean;
  processing: { id: string; startedAt: number } | null;
  pending: string[];
  failed: Array<{ id: string; reason: string }>;
  hold: string | null;
  pendingEnqueuedAt: number | null;
  stopped: number;
}

function fakeSession(overrides: Partial<FakeSession> = {}): FakeSession {
  return {
    id: "stuck",
    status: "active",
    updatedAt: NOW - 60 * MINUTE,
    sandbox: { status: "failed", lastHeartbeat: null },
    socketAttached: false,
    processing: null,
    pending: ["msg-1"],
    failed: [],
    hold: null,
    pendingEnqueuedAt: null,
    stopped: 0,
    ...overrides,
  };
}

function depsFor(state: FakeSession): IdleReconcileDeps {
  return {
    getSession: () => ({ status: state.status, updated_at: state.updatedAt }),
    getSandbox: () => state.sandbox,
    getProcessingStartedAt: () => state.processing?.startedAt ?? null,
    getPendingMessageIds: () => [...state.pending],
    getShutdownHold: () => state.hold,
    getPendingEnqueuedAt: () => state.pendingEnqueuedAt,
    stopSandbox: vi.fn(async () => {
      state.stopped += 1;
    }),
    hasProcessingMessage: () => state.processing !== null,
    isSocketAttached: () => state.socketAttached,
    failProcessingMessage: vi.fn(async (reason: string) => {
      if (state.processing) state.failed.push({ id: state.processing.id, reason });
      state.processing = null;
    }),
    failPendingMessage: vi.fn(async (messageId: string, reason: string) => {
      state.pending = state.pending.filter((id) => id !== messageId);
      state.failed.push({ id: messageId, reason });
    }),
    transitionToFailed: vi.fn(async () => {
      state.status = "failed";
    }),
    currentStatus: () => state.status,
  };
}

describe("judgeIdleSession", () => {
  const base = {
    status: "active" as SessionStatus,
    updatedAt: NOW,
    sandbox: null,
    socketAttached: false,
    processingStartedAt: null,
    held: false,
    pendingEnqueuedAt: null,
  };

  it("keeps a session whose sandbox shutdown is held, however old", () => {
    const judged = judgeIdleSession(
      {
        ...base,
        held: true,
        updatedAt: NOW - 60 * MINUTE,
        sandbox: { status: "failed", lastHeartbeat: null },
      },
      NOW
    );
    expect(judged).toBe("held");
  });

  it("keeps a session with a live sandbox whatever its age", () => {
    const judged = judgeIdleSession(
      {
        ...base,
        updatedAt: NOW - 3 * 60 * MINUTE,
        sandbox: { status: "ready", lastHeartbeat: null },
        socketAttached: true,
      },
      NOW
    );
    expect(judged).toBe("live_sandbox");
  });

  it("keeps a session whose sandbox heartbeat is inside the window", () => {
    const judged = judgeIdleSession(
      {
        ...base,
        updatedAt: NOW - 3 * 60 * MINUTE,
        sandbox: { status: "ready", lastHeartbeat: NOW - 2 * MINUTE },
      },
      NOW
    );
    expect(judged).toBe("live_sandbox");
  });

  it("does not count a failed or stopped sandbox as live", () => {
    for (const status of ["failed", "stopped", "stale"] as const) {
      const judged = judgeIdleSession(
        {
          ...base,
          updatedAt: NOW - 60 * MINUTE,
          sandbox: { status, lastHeartbeat: NOW - 60 * MINUTE },
          socketAttached: true,
        },
        NOW
      );
      expect(judged).toBe("end");
    }
  });

  it("keeps a session with activity 14 minutes ago and ends one 16 minutes ago", () => {
    expect(judgeIdleSession({ ...base, updatedAt: NOW - 14 * MINUTE }, NOW)).toBe(
      "recent_activity"
    );
    expect(judgeIdleSession({ ...base, updatedAt: NOW - 16 * MINUTE }, NOW)).toBe("end");
  });

  it("treats a session exactly at the window as still active", () => {
    expect(judgeIdleSession({ ...base, updatedAt: NOW - IDLE_SESSION_WINDOW_MS }, NOW)).toBe(
      "recent_activity"
    );
  });

  it("counts a recent processing start as activity", () => {
    const judged = judgeIdleSession(
      { ...base, updatedAt: NOW - 60 * MINUTE, processingStartedAt: NOW - MINUTE },
      NOW
    );
    expect(judged).toBe("recent_activity");
  });

  it("never judges a session that is not active", () => {
    for (const status of ["failed", "completed", "cancelled", "archived", "created"] as const) {
      expect(judgeIdleSession({ ...base, status, updatedAt: NOW - 90 * MINUTE }, NOW)).toBe(
        "not_active"
      );
    }
  });
});

describe("IdleSessionReconciler", () => {
  it("ends only the stuck session, fails its queued prompt with the reason, and marks it failed", async () => {
    const state = fakeSession();
    const reconciler = new IdleSessionReconciler(depsFor(state));

    const result = await reconciler.reconcile(NOW, false);

    expect(result).toEqual({ outcome: "ended", status: "failed" });
    expect(state.failed).toEqual([
      {
        id: "msg-1",
        reason: expect.stringContaining(IDLE_NO_SANDBOX_REASON),
      },
    ]);
  });

  it("keeps a session whose sandbox shutdown is held and fails none of its prompts", async () => {
    const state = fakeSession({
      hold: "New prompts are blocked until the sandbox is recovered.",
      updatedAt: NOW - 60 * MINUTE,
    });
    const deps = depsFor(state);
    const result = await new IdleSessionReconciler(deps).reconcile(NOW, false);
    expect(result).toEqual({ outcome: "held", status: "active" });
    expect(state.failed).toEqual([]);
    expect(deps.transitionToFailed).not.toHaveBeenCalled();
  });

  it("does not end a session whose prompt was enqueued recently, whatever its old updated_at", async () => {
    const state = fakeSession({
      updatedAt: NOW - 60 * MINUTE,
      pendingEnqueuedAt: NOW - 2 * MINUTE,
    });
    const result = await new IdleSessionReconciler(depsFor(state)).reconcile(NOW, false);
    expect(result.outcome).toBe("recent_activity");
    expect(state.failed).toEqual([]);
  });

  it("fails a pending prompt enqueued more than 15 minutes ago with no sandbox", async () => {
    const state = fakeSession({
      updatedAt: NOW - 60 * MINUTE,
      pendingEnqueuedAt: NOW - 16 * MINUTE,
    });
    const result = await new IdleSessionReconciler(depsFor(state)).reconcile(NOW, false);
    expect(result.outcome).toBe("ended");
    expect(state.failed.map((entry) => entry.id)).toEqual(["msg-1"]);
  });

  it("stops a stale ready sandbox through the lifecycle when it ends the session", async () => {
    const state = fakeSession({ sandbox: { status: "ready", lastHeartbeat: NOW - 60 * MINUTE } });
    const deps = depsFor(state);
    await new IdleSessionReconciler(deps).reconcile(NOW, false);
    expect(deps.stopSandbox).toHaveBeenCalledTimes(1);
    expect(state.stopped).toBe(1);
  });

  it("does not stop the sandbox on a dry run", async () => {
    const state = fakeSession({ sandbox: { status: "ready", lastHeartbeat: NOW - 60 * MINUTE } });
    const deps = depsFor(state);
    await new IdleSessionReconciler(deps).reconcile(NOW, true);
    expect(deps.stopSandbox).not.toHaveBeenCalled();
  });

  it("leaves a session with a live sandbox alone", async () => {
    const state = fakeSession({
      sandbox: { status: "ready", lastHeartbeat: NOW - MINUTE },
      socketAttached: true,
    });
    const result = await new IdleSessionReconciler(depsFor(state)).reconcile(NOW, false);
    expect(result).toEqual({ outcome: "live_sandbox", status: "active" });
    expect(state.failed).toEqual([]);
  });

  it("leaves a session with recent activity alone at 14 minutes and ends it at 16", async () => {
    const recent = fakeSession({ updatedAt: NOW - 14 * MINUTE });
    expect((await new IdleSessionReconciler(depsFor(recent)).reconcile(NOW, false)).outcome).toBe(
      "recent_activity"
    );
    expect(recent.failed).toEqual([]);

    const stale = fakeSession({ updatedAt: NOW - 16 * MINUTE });
    expect((await new IdleSessionReconciler(depsFor(stale)).reconcile(NOW, false)).outcome).toBe(
      "ended"
    );
  });

  it("does not touch an already terminal session", async () => {
    const state = fakeSession({ status: "failed", pending: [] });
    const deps = depsFor(state);
    const result = await new IdleSessionReconciler(deps).reconcile(NOW, false);
    expect(result).toEqual({ outcome: "not_active", status: "failed" });
    expect(deps.transitionToFailed).not.toHaveBeenCalled();
  });

  it("reports the verdict without changing anything in a dry run", async () => {
    const state = fakeSession();
    const deps = depsFor(state);
    const result = await new IdleSessionReconciler(deps).reconcile(NOW, true);
    expect(result).toEqual({ outcome: "would_end", status: "active" });
    expect(state.failed).toEqual([]);
    expect(deps.transitionToFailed).not.toHaveBeenCalled();
  });

  it("is idempotent: a second run after an end changes nothing", async () => {
    const state = fakeSession();
    const deps = depsFor(state);
    const reconciler = new IdleSessionReconciler(deps);
    await reconciler.reconcile(NOW, false);
    const failedAfterFirst = state.failed.length;

    const second = await reconciler.reconcile(NOW + MINUTE, false);

    expect(second).toEqual({ outcome: "not_active", status: "failed" });
    expect(state.failed).toHaveLength(failedAfterFirst);
    expect(deps.transitionToFailed).toHaveBeenCalledTimes(1);
  });

  it("ends a stuck processing turn as well as queued prompts", async () => {
    const state = fakeSession({
      processing: { id: "msg-run", startedAt: NOW - 60 * MINUTE },
      pending: [],
    });
    await new IdleSessionReconciler(depsFor(state)).reconcile(NOW, false);
    expect(state.failed.map((entry) => entry.id)).toEqual(["msg-run"]);
    expect(state.status).toBe("failed");
  });
});

describe("IdleSessionSweep", () => {
  it("asks each stale candidate for a verdict and counts the outcomes", async () => {
    const log = createLog();
    const index = {
      listStaleActiveSessions: vi.fn(async () => [
        { id: "ended", updatedAt: NOW - 60 * MINUTE },
        { id: "live", updatedAt: NOW - 59 * MINUTE },
        { id: "missing", updatedAt: NOW - 58 * MINUTE },
        { id: "broken", updatedAt: NOW - 57 * MINUTE },
      ]),
    };
    const client = {
      reconcileIdle: vi.fn(async (sessionId: string) => {
        if (sessionId === "broken") throw new Error("runtime unavailable");
        if (sessionId === "missing") return "missing" as const;
        if (sessionId === "live") return "live_sandbox" as const;
        return "ended" as const;
      }),
    };

    const result = await new IdleSessionSweep(index, client, log).run(NOW, false);

    expect(index.listStaleActiveSessions).toHaveBeenCalledWith(
      NOW - IDLE_SESSION_WINDOW_MS,
      100,
      null
    );
    expect(client.reconcileIdle).toHaveBeenCalledWith("ended", false);
    expect(result).toEqual({
      candidates: 4,
      ended: 1,
      wouldEnd: 0,
      kept: 1,
      missing: 1,
      errored: 1,
    });
  });

  it("keeps a held candidate and logs that the sweep skipped it", async () => {
    const log = createLog();
    const index = {
      listStaleActiveSessions: vi.fn(async () => [
        { id: "held-one", updatedAt: NOW - 60 * MINUTE },
      ]),
    };
    const client = { reconcileIdle: vi.fn(async () => "held" as const) };

    const result = await new IdleSessionSweep(index, client, log).run(NOW, false);

    expect(result).toMatchObject({ ended: 0, kept: 1 });
    expect(log.info).toHaveBeenCalledWith(
      "Idle session kept: sandbox shutdown is held",
      expect.objectContaining({
        event: "scheduler.idle_sweep_skipped_hold",
        session_id: "held-one",
      })
    );
  });

  it("reaches a stuck session behind 150 live idle sessions within one scan", async () => {
    const log = createLog();
    const rows = [
      ...Array.from({ length: 150 }, (_, n) => ({
        id: `live-${n}`,
        updatedAt: NOW - 90 * MINUTE + n,
      })),
      { id: "stuck", updatedAt: NOW - 80 * MINUTE },
    ];
    const index = {
      listStaleActiveSessions: vi.fn(
        async (
          _staleBefore: number,
          limit: number,
          after: { updatedAt: number; id: string } | null
        ) =>
          rows
            .filter(
              (row) =>
                !after ||
                row.updatedAt > after.updatedAt ||
                (row.updatedAt === after.updatedAt && row.id > after.id)
            )
            .slice(0, limit)
      ),
    };
    const client = {
      reconcileIdle: vi.fn(async (sessionId: string) =>
        sessionId === "stuck" ? ("ended" as const) : ("live_sandbox" as const)
      ),
    };

    const result = await new IdleSessionSweep(index, client, log).run(NOW, false);

    expect(client.reconcileIdle).toHaveBeenCalledWith("stuck", false);
    expect(result.ended).toBe(1);
  });

  it("passes the dry-run flag through to every candidate", async () => {
    const log = createLog();
    const client = { reconcileIdle: vi.fn(async () => "would_end" as const) };
    const index = {
      listStaleActiveSessions: vi.fn(async () => [{ id: "a", updatedAt: NOW - 60 * MINUTE }]),
    };

    const result = await new IdleSessionSweep(index, client, log).run(NOW, true);

    expect(client.reconcileIdle).toHaveBeenCalledWith("a", true);
    expect(result.wouldEnd).toBe(1);
    expect(result.ended).toBe(0);
  });
});
