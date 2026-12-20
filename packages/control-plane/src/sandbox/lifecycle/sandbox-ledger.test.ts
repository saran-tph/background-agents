import { describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { SqlDatabase } from "../../db/sql-database";
import {
  boundedSandboxLedger,
  D1SandboxLedger,
  sandboxEndReasonForShutdown,
  type SandboxLedger,
} from "./sandbox-ledger";
import { sqliteSandboxLedgerDb as sqliteDb } from "../../../test/support/sqlite-sandbox-ledger";

function silentLog() {
  return { warn: vi.fn() };
}

function rowOf(sql: DatabaseSync, id: string) {
  return sql.prepare("SELECT * FROM sandbox_ledger WHERE id = ?").get(id) as Record<
    string,
    unknown
  >;
}

describe("D1SandboxLedger", () => {
  it("records a start that stays open until an end is recorded", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "sandbox-acme-web-1",
      sessionId: "s1",
      repo: "acme/web",
      provider: "modal",
      startedAt: 1000,
    });
    expect(rowOf(sql, "sandbox-acme-web-1")).toMatchObject({
      session_id: "s1",
      repo: "acme/web",
      provider: "modal",
      started_at: 1000,
      ended_at: null,
      end_reason: null,
    });
  });

  it("keeps the first ready time and ignores ready after the end", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    await ledger.recordReady("a", 5);
    await ledger.recordReady("a", 9);
    expect(rowOf(sql, "a").ready_at).toBe(5);
    await ledger.recordEnd("a", "done_idle_timeout", 20);
    await ledger.recordReady("a", 30);
    expect(rowOf(sql, "a").ready_at).toBe(5);
  });

  it("closes a row once; a second end does not overwrite the first reason", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    await ledger.recordEnd("a", "error", 10);
    await ledger.recordEnd("a", "done_idle_timeout", 20, "modal");
    expect(rowOf(sql, "a")).toMatchObject({
      ended_at: 10,
      end_reason: "error",
      ended_by: "engine",
    });
  });

  it("records the actor that ended the sandbox", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    await ledger.recordEnd("a", "stop_requested", 10, "slack:U123");
    expect(rowOf(sql, "a").ended_by).toBe("slack:U123");
  });

  it("does not re-open or duplicate a row when the same start is recorded twice", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    const record = { id: "a", sessionId: "s", repo: null, provider: "modal", startedAt: 1 };
    await ledger.recordStart(record);
    await ledger.recordEnd("a", "error", 10);
    await ledger.recordStart({ ...record, startedAt: 99 });
    const count = sql.prepare("SELECT COUNT(*) AS n FROM sandbox_ledger").get() as { n: number };
    expect(count.n).toBe(1);
    expect(rowOf(sql, "a")).toMatchObject({ started_at: 1, ended_at: 10 });
  });

  it("rejects an end reason outside the ledger vocabulary", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    const log = silentLog();
    const guarded = new D1SandboxLedger(db, log);
    await guarded.recordEnd("a", "bogus" as never, 10);
    expect(rowOf(sql, "a").ended_at).toBeNull();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("logs and swallows a failing write instead of throwing into the lifecycle", async () => {
    const failing: SqlDatabase = {
      prepare() {
        throw new Error("D1 unavailable");
      },
      async batch() {
        throw new Error("unused");
      },
    };
    const log = silentLog();
    const ledger = new D1SandboxLedger(failing, log);
    await expect(
      ledger.recordStart({ id: "a", sessionId: "s", repo: null, provider: "modal", startedAt: 1 })
    ).resolves.toBeUndefined();
    await expect(ledger.recordEnd("a", "error", 2)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      "Sandbox ledger write failed",
      expect.objectContaining({ event: "sandbox.ledger_write_failed", operation: "start" })
    );
  });
});

describe("stop_failed and bounded writes", () => {
  it("flags a row whose provider stop was not confirmed, and keeps it open", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    await ledger.recordStopFailed("a", 9);
    expect(rowOf(sql, "a")).toMatchObject({ stop_failed: 1, ended_at: null });
  });

  it("does not flag an already ended row", async () => {
    const { db, sql } = sqliteDb();
    const ledger = new D1SandboxLedger(db, silentLog());
    await ledger.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    await ledger.recordEnd("a", "error", 5);
    await ledger.recordStopFailed("a", 9);
    expect(rowOf(sql, "a").stop_failed).toBe(0);
  });

  it("returns after the timeout when the inner write never resolves", async () => {
    vi.useFakeTimers();
    try {
      const never: SandboxLedger = {
        recordStart: () => new Promise<void>(() => {}),
        recordReady: () => new Promise<void>(() => {}),
        recordEnd: () => new Promise<void>(() => {}),
        recordStopFailed: () => new Promise<void>(() => {}),
      };
      const log = silentLog();
      const bounded = boundedSandboxLedger(never, 2_000, log);
      const pending = bounded.recordEnd("a", "error", 1);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(pending).resolves.toBeUndefined();
      expect(log.warn).toHaveBeenCalledWith(
        "Sandbox ledger write timed out; continuing",
        expect.objectContaining({ event: "sandbox.ledger_write_timeout", operation: "end" })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns at once when the inner write settles inside the timeout", async () => {
    const calls: string[] = [];
    const inner: SandboxLedger = {
      recordStart: async () => void calls.push("start"),
      recordReady: async () => void calls.push("ready"),
      recordEnd: async () => void calls.push("end"),
      recordStopFailed: async () => void calls.push("stop_failed"),
    };
    const bounded = boundedSandboxLedger(inner, 2_000, silentLog());
    await bounded.recordStart({
      id: "a",
      sessionId: "s",
      repo: null,
      provider: "modal",
      startedAt: 1,
    });
    await bounded.recordReady("a", 2);
    await bounded.recordEnd("a", "error", 3);
    await bounded.recordStopFailed("a", 4);
    expect(calls).toEqual(["start", "ready", "end", "stop_failed"]);
  });

  it("swallows an inner rejection", async () => {
    const inner: SandboxLedger = {
      recordStart: async () => {
        throw new Error("nope");
      },
      recordReady: async () => {},
      recordEnd: async () => {},
      recordStopFailed: async () => {},
    };
    const bounded = boundedSandboxLedger(inner, 2_000, silentLog());
    await expect(
      bounded.recordStart({ id: "a", sessionId: "s", repo: null, provider: "modal", startedAt: 1 })
    ).resolves.toBeUndefined();
  });

  it.each([
    ["inactivity_timeout", "done_idle_timeout"],
    ["session_archived", "session_ended"],
    ["sandbox_lifetime_expiring", "ttl"],
    ["heartbeat_timeout", "error"],
    ["something_new", "unknown"],
    [undefined, "unknown"],
  ])("maps shutdown reason %s to %s", (reason, expected) => {
    expect(sandboxEndReasonForShutdown(reason)).toBe(expected);
  });
});
