import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claimSessionCreate,
  releaseSessionCreate,
  SESSION_CREATE_GUARD_RETENTION_MS,
  SESSION_CREATE_GUARD_WINDOW_MS,
  SESSION_CREATE_PENDING_LEASE_MS,
} from "./session-create-guards";
import type { SqlDatabase, SqlStatement } from "./sql-database";

const MIGRATION = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../terraform/d1/migrations/0115_session_create_guards.sql"
);
const T0 = 1_785_000_000_000;

function sqliteDatabase(raw: DatabaseSync): SqlDatabase {
  const prepare = (query: string): SqlStatement => {
    const statement = raw.prepare(query);
    let params: unknown[] = [];
    const bound: SqlStatement = {
      bind(...values: unknown[]) {
        params = values;
        return bound;
      },
      async first<T>() {
        return (statement.get(...(params as never[])) ?? null) as T | null;
      },
      async run<T>() {
        const info = statement.run(...(params as never[]));
        return { results: [] as T[], meta: { changes: Number(info.changes) } };
      },
      async all<T>() {
        return {
          results: statement.all(...(params as never[])) as T[],
          meta: { changes: 0 },
        };
      },
    };
    return bound;
  };
  return {
    prepare,
    async batch<T>(statements: SqlStatement[]) {
      raw.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run<T>());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function setSession(raw: DatabaseSync, id: string, status: string): void {
  raw.prepare("INSERT INTO sessions (id, status) VALUES (?, ?)").run(id, status);
}

describe("session create guards", () => {
  let raw: DatabaseSync;
  let db: SqlDatabase;

  beforeEach(() => {
    raw = new DatabaseSync(":memory:");
    raw.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL)");
    raw.exec(readFileSync(MIGRATION, "utf8"));
    db = sqliteDatabase(raw);
  });

  afterEach(() => raw.close());

  it("claims a new idempotency key and returns the existing session for a repeat", async () => {
    const first = await claimSessionCreate(db, { idempotencyKey: "k1", sessionId: "s1", now: T0 });
    const second = await claimSessionCreate(db, {
      idempotencyKey: "k1",
      sessionId: "s2",
      now: T0 + 1,
    });
    expect(first).toEqual({ kind: "claimed" });
    expect(second).toEqual({ kind: "deduplicated", sessionId: "s1" });
  });

  it("lets exactly one of many concurrent claims with the same key through", async () => {
    const results = await Promise.all(
      ["a", "b", "c", "d", "e"].map((id) =>
        claimSessionCreate(db, { idempotencyKey: "race", sessionId: id, now: T0 })
      )
    );
    expect(results.filter((r) => r.kind === "claimed")).toHaveLength(1);
    const stored = raw
      .prepare("SELECT session_id FROM session_create_guards WHERE guard_key = ?")
      .get("idem:race") as { session_id: string };
    for (const result of results) {
      if (result.kind === "deduplicated") expect(result.sessionId).toBe(stored.session_id);
    }
  });

  it("treats a key as spent only for the 10 minute window while its session is live", async () => {
    setSession(raw, "s1", "active");
    await claimSessionCreate(db, { idempotencyKey: "k2", sessionId: "s1", now: T0 });
    const within = await claimSessionCreate(db, {
      idempotencyKey: "k2",
      sessionId: "s2",
      now: T0 + SESSION_CREATE_GUARD_WINDOW_MS - 1,
    });
    const after = await claimSessionCreate(db, {
      idempotencyKey: "k2",
      sessionId: "s3",
      now: T0 + SESSION_CREATE_GUARD_WINDOW_MS + 1,
    });
    expect(within).toEqual({ kind: "deduplicated", sessionId: "s1" });
    expect(after).toEqual({ kind: "claimed" });
  });

  it("frees a key when the launch that claimed it is released", async () => {
    await claimSessionCreate(db, { idempotencyKey: "k3", sessionId: "s1", now: T0 });
    await releaseSessionCreate(db, { idempotencyKey: "k3", sessionId: "s1" });
    const retry = await claimSessionCreate(db, {
      idempotencyKey: "k3",
      sessionId: "s2",
      now: T0 + 5,
    });
    expect(retry).toEqual({ kind: "claimed" });
  });

  it("does not let a release for another session free the key", async () => {
    await claimSessionCreate(db, { idempotencyKey: "k4", sessionId: "s1", now: T0 });
    await releaseSessionCreate(db, { idempotencyKey: "k4", sessionId: "other" });
    const repeat = await claimSessionCreate(db, {
      idempotencyKey: "k4",
      sessionId: "s2",
      now: T0 + 5,
    });
    expect(repeat).toEqual({ kind: "deduplicated", sessionId: "s1" });
  });

  it("refuses a second session in the same Slack thread as thread_session_active", async () => {
    const first = await claimSessionCreate(db, {
      threadKey: "slack:C1:100.1",
      sessionId: "s1",
      now: T0,
    });
    const second = await claimSessionCreate(db, {
      idempotencyKey: "sel-2",
      threadKey: "slack:C1:100.1",
      sessionId: "s2",
      now: T0 + 1,
    });
    expect(first).toEqual({ kind: "claimed" });
    expect(second).toEqual({ kind: "thread_active", sessionId: "s1" });
    const idemAfterRefusal = await claimSessionCreate(db, {
      idempotencyKey: "sel-2",
      sessionId: "s3",
      now: T0 + 2,
    });
    expect(idemAfterRefusal).toEqual({ kind: "claimed" });
  });

  it("lets a forced new session through and makes it the thread's guard", async () => {
    await claimSessionCreate(db, { threadKey: "slack:C1:200.1", sessionId: "s1", now: T0 });
    const forced = await claimSessionCreate(db, {
      threadKey: "slack:C1:200.1",
      forceNew: true,
      sessionId: "s2",
      now: T0 + 1,
    });
    const next = await claimSessionCreate(db, {
      threadKey: "slack:C1:200.1",
      sessionId: "s3",
      now: T0 + 2,
    });
    expect(forced).toEqual({ kind: "claimed" });
    expect(next).toEqual({ kind: "thread_active", sessionId: "s2" });
  });

  it("releases the thread guard for a failed launch so a retry can claim it", async () => {
    await claimSessionCreate(db, { threadKey: "slack:C1:300.1", sessionId: "s1", now: T0 });
    await releaseSessionCreate(db, { threadKey: "slack:C1:300.1", sessionId: "s1" });
    const retry = await claimSessionCreate(db, {
      threadKey: "slack:C1:300.1",
      sessionId: "s2",
      now: T0 + 1,
    });
    expect(retry).toEqual({ kind: "claimed" });
  });

  it("ends the thread guard after the 10 minute window", async () => {
    await claimSessionCreate(db, { threadKey: "slack:C1:400.1", sessionId: "s1", now: T0 });
    const later = await claimSessionCreate(db, {
      threadKey: "slack:C1:400.1",
      sessionId: "s2",
      now: T0 + SESSION_CREATE_GUARD_WINDOW_MS,
    });
    expect(later).toEqual({ kind: "claimed" });
  });

  it("answers a repeated idempotency key as deduplicated even when the thread is also active", async () => {
    await claimSessionCreate(db, {
      idempotencyKey: "sel-3",
      threadKey: "slack:C1:500.1",
      sessionId: "s1",
      now: T0,
    });
    const repeat = await claimSessionCreate(db, {
      idempotencyKey: "sel-3",
      threadKey: "slack:C1:500.1",
      sessionId: "s2",
      now: T0 + 1,
    });
    expect(repeat).toEqual({ kind: "deduplicated", sessionId: "s1" });
  });

  it("treats a holder with no session row as in flight until the pending lease ends", async () => {
    await claimSessionCreate(db, { idempotencyKey: "crash", sessionId: "s1", now: T0 });
    const inFlight = await claimSessionCreate(db, {
      idempotencyKey: "crash",
      sessionId: "s2",
      now: T0 + 1,
    });
    const afterLease = await claimSessionCreate(db, {
      idempotencyKey: "crash",
      sessionId: "s3",
      now: T0 + SESSION_CREATE_PENDING_LEASE_MS,
    });
    expect(inFlight).toEqual({ kind: "deduplicated", sessionId: "s1" });
    expect(afterLease).toEqual({ kind: "claimed" });
  });

  it.each(["failed", "cancelled", "completed", "archived"])(
    "reclaims an idempotency key whose holder session is %s and creates a new session",
    async (status) => {
      setSession(raw, "s1", status);
      await claimSessionCreate(db, { idempotencyKey: "dead", sessionId: "s1", now: T0 });
      const retry = await claimSessionCreate(db, {
        idempotencyKey: "dead",
        sessionId: "s2",
        now: T0 + 1,
      });
      expect(retry).toEqual({ kind: "claimed" });
      const next = await claimSessionCreate(db, {
        idempotencyKey: "dead",
        sessionId: "s3",
        now: T0 + 2,
      });
      expect(next).toEqual({ kind: "deduplicated", sessionId: "s2" });
    }
  );

  it("dedupes an idempotency key whose holder session is live", async () => {
    setSession(raw, "s1", "created");
    await claimSessionCreate(db, { idempotencyKey: "live", sessionId: "s1", now: T0 });
    const repeat = await claimSessionCreate(db, {
      idempotencyKey: "live",
      sessionId: "s2",
      now: T0 + SESSION_CREATE_PENDING_LEASE_MS * 4,
    });
    expect(repeat).toEqual({ kind: "deduplicated", sessionId: "s1" });
  });

  it("reclaims a thread guard whose holder session failed, so the thread is not locked out", async () => {
    setSession(raw, "s1", "failed");
    await claimSessionCreate(db, { threadKey: "slack:C1:600.1", sessionId: "s1", now: T0 });
    const retry = await claimSessionCreate(db, {
      threadKey: "slack:C1:600.1",
      sessionId: "s2",
      now: T0 + 1,
    });
    expect(retry).toEqual({ kind: "claimed" });
  });

  it("refuses a thread whose holder session is live", async () => {
    setSession(raw, "s1", "active");
    await claimSessionCreate(db, { threadKey: "slack:C1:700.1", sessionId: "s1", now: T0 });
    const second = await claimSessionCreate(db, {
      threadKey: "slack:C1:700.1",
      sessionId: "s2",
      now: T0 + 1,
    });
    expect(second).toEqual({ kind: "thread_active", sessionId: "s1" });
  });

  it("purges guard rows older than the retention window, a bounded batch per claim", async () => {
    const insert = raw.prepare(
      "INSERT INTO session_create_guards (guard_key, session_id, created_at) VALUES (?, ?, ?)"
    );
    for (let index = 0; index < 150; index++) {
      insert.run(`old:${index}`, `old-${index}`, T0 - SESSION_CREATE_GUARD_RETENTION_MS - 1);
    }
    await claimSessionCreate(db, { idempotencyKey: "fresh", sessionId: "s1", now: T0 });
    const afterFirst = raw
      .prepare("SELECT COUNT(*) AS n FROM session_create_guards WHERE guard_key LIKE 'old:%'")
      .get() as { n: number };
    expect(afterFirst.n).toBe(50);
    await claimSessionCreate(db, { idempotencyKey: "fresh-2", sessionId: "s2", now: T0 });
    const afterSecond = raw
      .prepare("SELECT COUNT(*) AS n FROM session_create_guards WHERE guard_key LIKE 'old:%'")
      .get() as { n: number };
    expect(afterSecond.n).toBe(0);
  });
});
