import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqlDatabase, SqlResult, SqlStatement } from "./sql-database";
import { describe, expect, it } from "vitest";
import { loadFeatureFlagOverrides, writeFeatureFlag, type FeatureFlagWrite } from "./feature-flags";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../../../terraform/d1/migrations/0118_feature_flags.sql"),
  "utf8"
);

const WINDOW = { windowStartMs: 0, maxWrites: 20 };

function sqliteDb(): { db: SqlDatabase; sql: DatabaseSync } {
  const sql = new DatabaseSync(":memory:");
  sql.exec(MIGRATION);
  const statement = (query: string, values: unknown[]): SqlStatement => ({
    bind: (...bound: unknown[]) => statement(query, bound),
    first: async <T>() => (sql.prepare(query).get(...(values as never[])) as T | undefined) ?? null,
    run: async <T>() => {
      const info = sql.prepare(query).run(...(values as never[]));
      return { results: [] as T[], meta: { changes: Number(info.changes) } };
    },
    all: async <T>() => ({
      results: sql.prepare(query).all(...(values as never[])) as T[],
      meta: { changes: 0 },
    }),
  });
  let queue: Promise<unknown> = Promise.resolve();
  const runBatch = async <T>(statements: SqlStatement[]): Promise<SqlResult<T>[]> => {
    sql.exec("BEGIN");
    try {
      const results = await Promise.all(statements.map((item) => item.run<T>()));
      sql.exec("COMMIT");
      return results;
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  };
  const db: SqlDatabase = {
    prepare: (query) => statement(query, []),
    batch: <T = unknown>(statements: SqlStatement[]) => {
      const run = queue.then(() => runBatch<T>(statements));
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return { db, sql };
}

function write(overrides: {
  key: "merge_enabled" | "intent_judge";
  enabled: boolean;
  at: number;
  actor?: string;
  id?: string;
}): FeatureFlagWrite {
  return {
    eventId:
      overrides.id ?? `event-${overrides.key}-${overrides.at}-${overrides.actor ?? "owner-1"}`,
    key: overrides.key,
    previousEnabled: !overrides.enabled,
    enabled: overrides.enabled,
    actorId: overrides.actor ?? "owner-1",
    changedAt: overrides.at,
    via: "web",
    note: null,
  };
}

describe("feature flag store", () => {
  it("writes the override and its event, and reads the override back", async () => {
    const { db, sql } = sqliteDb();
    expect(
      await writeFeatureFlag(db, write({ key: "merge_enabled", enabled: true, at: 100 }), WINDOW)
    ).toBe(true);

    expect((await loadFeatureFlagOverrides(db)).get("merge_enabled")).toEqual({
      enabled: true,
      changedBy: "owner-1",
      changedAt: 100,
      note: null,
    });
    expect(
      sql.prepare("SELECT key, old_enabled, new_enabled, via FROM feature_flag_events").all()
    ).toEqual([{ key: "merge_enabled", old_enabled: 0, new_enabled: 1, via: "web" }]);
  });

  it("replaces an existing override in place", async () => {
    const { db, sql } = sqliteDb();
    await writeFeatureFlag(db, write({ key: "merge_enabled", enabled: true, at: 100 }), WINDOW);
    await writeFeatureFlag(db, write({ key: "merge_enabled", enabled: false, at: 200 }), WINDOW);

    expect((await loadFeatureFlagOverrides(db)).get("merge_enabled")?.enabled).toBe(false);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM feature_flags").get()).toEqual({ n: 1 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM feature_flag_events").get()).toEqual({ n: 2 });
  });

  it("ignores rows whose key is not in the registry", async () => {
    const { db, sql } = sqliteDb();
    sql.exec(
      "INSERT INTO feature_flags (key, enabled, changed_by, changed_at) VALUES ('retired_flag', 1, 'owner-1', 5)"
    );
    expect((await loadFeatureFlagOverrides(db)).size).toBe(0);
  });

  it("refuses the write past the hourly limit, atomically, and changes nothing", async () => {
    const { db, sql } = sqliteDb();
    const limit = { windowStartMs: 0, maxWrites: 2 };
    expect(
      await writeFeatureFlag(db, write({ key: "merge_enabled", enabled: true, at: 1 }), limit)
    ).toBe(true);
    expect(
      await writeFeatureFlag(db, write({ key: "intent_judge", enabled: true, at: 2 }), limit)
    ).toBe(true);
    expect(
      await writeFeatureFlag(db, write({ key: "intent_judge", enabled: false, at: 3 }), limit)
    ).toBe(false);

    expect(sql.prepare("SELECT COUNT(*) AS n FROM feature_flag_events").get()).toEqual({ n: 2 });
    expect((await loadFeatureFlagOverrides(db)).get("intent_judge")?.enabled).toBe(true);
  });

  it("admits exactly the limit when twenty-five writes from one actor race", async () => {
    const { db, sql } = sqliteDb();
    const keys = ["merge_enabled", "intent_judge"] as const;
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        writeFeatureFlag(
          db,
          write({
            key: keys[index % 2] ?? "merge_enabled",
            enabled: index % 2 === 0,
            at: 1_000 + index,
            id: `race-${index}`,
          }),
          WINDOW
        )
      )
    );

    expect(results.filter(Boolean)).toHaveLength(20);
    expect(sql.prepare("SELECT COUNT(*) AS n FROM feature_flag_events").get()).toEqual({ n: 20 });
  });

  it("does not count another actor's writes against this actor", async () => {
    const { db } = sqliteDb();
    const limit = { windowStartMs: 0, maxWrites: 1 };
    expect(
      await writeFeatureFlag(db, write({ key: "merge_enabled", enabled: true, at: 1 }), limit)
    ).toBe(true);
    expect(
      await writeFeatureFlag(
        db,
        write({ key: "merge_enabled", enabled: false, at: 2, actor: "owner-2" }),
        limit
      )
    ).toBe(true);
  });

  it("rejects a row with an out-of-range or missing key, enabled, or event value", () => {
    const { sql } = sqliteDb();
    expect(() =>
      sql.exec(
        "INSERT INTO feature_flags (key, enabled, changed_by, changed_at) VALUES (NULL, 1, 'o', 1)"
      )
    ).toThrow();
    expect(() =>
      sql.exec(
        "INSERT INTO feature_flags (key, enabled, changed_by, changed_at) VALUES ('merge_enabled', 2, 'o', 1)"
      )
    ).toThrow();
    expect(() =>
      sql.exec(
        "INSERT INTO feature_flag_events (id, key, old_enabled, new_enabled, changed_by, changed_at, via) VALUES ('e1', NULL, 0, 1, 'o', 1, 'web')"
      )
    ).toThrow();
    expect(() =>
      sql.exec(
        "INSERT INTO feature_flag_events (id, key, old_enabled, new_enabled, changed_by, changed_at, via) VALUES ('e2', 'merge_enabled', 2, 1, 'o', 1, 'web')"
      )
    ).toThrow();
    expect(() =>
      sql.exec(
        "INSERT INTO feature_flag_events (id, key, old_enabled, new_enabled, changed_by, changed_at, via) VALUES ('e3', 'merge_enabled', NULL, 3, 'o', 1, 'web')"
      )
    ).toThrow();
    expect(() =>
      sql.exec(
        "INSERT INTO feature_flag_events (id, key, old_enabled, new_enabled, changed_by, changed_at, via) VALUES ('e4', 'merge_enabled', NULL, 1, 'o', 1, 'cli')"
      )
    ).toThrow();
  });
});
