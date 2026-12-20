import { describe, expect, it, vi } from "vitest";
import { sqliteSandboxLedgerDb } from "../../test/support/sqlite-sandbox-ledger";
import {
  D1SandboxOrphanIndex,
  judgeOpenSandbox,
  SandboxOrphanSweep,
  SANDBOX_LEDGER_RETENTION_MS,
  SANDBOX_ORPHAN_IDLE_MS,
  type OpenSandboxRow,
  type SandboxOrphanIndex,
  type SandboxOrphanTerminator,
} from "./sandbox-orphan-sweep";

const NOW = 10_000_000_000;
const MIN = 60_000;

function row(overrides: Partial<OpenSandboxRow> = {}): OpenSandboxRow {
  return {
    id: "sandbox-acme-web-1",
    session_id: "s-live",
    started_at: NOW - 60_000,
    last_activity_at: NOW - 60_000,
    session_updated_at: NOW - 60_000,
    stop_failed: 0,
    ...overrides,
  };
}

function silentLog() {
  return { info: vi.fn(), warn: vi.fn() };
}

function indexOf(pages: OpenSandboxRow[][]) {
  const listOpen = vi.fn(async () => pages.shift() ?? []);
  const pruneEnded = vi.fn(async () => 0);
  const index: SandboxOrphanIndex & { listOpen: typeof listOpen; pruneEnded: typeof pruneEnded } = {
    listOpen,
    pruneEnded,
  };
  return index;
}

function terminatorOf(
  impl: (sessionId: string) => Promise<"requested" | "kept" | "missing"> = async () => "requested"
) {
  return { stop: vi.fn(impl) } as SandboxOrphanTerminator & { stop: ReturnType<typeof vi.fn> };
}

describe("judgeOpenSandbox", () => {
  it("keeps a row live while its session or sandbox showed activity inside the 15-minute window", () => {
    expect(judgeOpenSandbox(row(), NOW)).toBe("live");
  });

  it("suspects a row with no activity past the window, whatever the D1 session status says", () => {
    const idle = row({
      started_at: NOW - SANDBOX_ORPHAN_IDLE_MS - 2 * MIN,
      last_activity_at: null,
      session_updated_at: NOW - SANDBOX_ORPHAN_IDLE_MS - 1,
    });
    expect(judgeOpenSandbox(idle, NOW)).toBe("idle");
  });

  it("uses the freshest of start, sandbox activity and session update", () => {
    const fresh = row({
      started_at: NOW - SANDBOX_ORPHAN_IDLE_MS - 2 * MIN,
      last_activity_at: NOW - 1000,
      session_updated_at: NOW - SANDBOX_ORPHAN_IDLE_MS - 2 * MIN,
    });
    expect(judgeOpenSandbox(fresh, NOW)).toBe("live");
  });

  it("marks a row whose stop was never confirmed as unconfirmed even when recent", () => {
    expect(judgeOpenSandbox(row({ stop_failed: 1 }), NOW)).toBe("unconfirmed");
  });

  it("uses the same window as the idle session reconciler", () => {
    expect(SANDBOX_ORPHAN_IDLE_MS).toBe(15 * MIN);
  });
});

describe("SandboxOrphanSweep", () => {
  it("never treats a completed session as an orphan on D1 status alone", async () => {
    const index = indexOf([[row({ id: "a", session_updated_at: NOW - 1000 })]]);
    const terminator = terminatorOf();
    const result = await new SandboxOrphanSweep(index, terminator, silentLog()).run(NOW, true);
    expect(terminator.stop).not.toHaveBeenCalled();
    expect(result).toMatchObject({ live: 1, suspected: 0 });
  });

  it("dry run by default: reports suspects and never requests a stop", async () => {
    const index = indexOf([
      [
        row({
          id: "a",
          session_id: "s-idle",
          session_updated_at: NOW - SANDBOX_ORPHAN_IDLE_MS - MIN,
          last_activity_at: null,
          started_at: NOW - SANDBOX_ORPHAN_IDLE_MS - MIN,
        }),
        row({ id: "b", session_id: "s-ok" }),
      ],
    ]);
    const terminator = terminatorOf();
    const log = silentLog();
    const result = await new SandboxOrphanSweep(index, terminator, log).run(NOW, false);

    expect(terminator.stop).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      scanned: 2,
      live: 1,
      suspected: 1,
      requested: 0,
      dryRun: true,
      suspectedIds: ["a"],
      providerListing: "unsupported",
    });
    expect(log.info).toHaveBeenCalledWith(
      "Sandbox orphan sweep completed",
      expect.objectContaining({
        event: "scheduler.sandbox_orphan_sweep",
        dry_run: true,
        suspected_ids: ["a"],
      })
    );
  });

  it("enforce asks the session once per session and counts its answer", async () => {
    const idle = NOW - SANDBOX_ORPHAN_IDLE_MS - MIN;
    const index = indexOf([
      [
        row({
          id: "a",
          session_id: "s-idle",
          started_at: idle,
          last_activity_at: null,
          session_updated_at: idle,
        }),
        row({
          id: "b",
          session_id: "s-idle",
          started_at: idle,
          last_activity_at: null,
          session_updated_at: idle,
        }),
        row({
          id: "c",
          session_id: "s-kept",
          started_at: idle,
          last_activity_at: null,
          session_updated_at: idle,
        }),
      ],
    ]);
    const terminator = terminatorOf(async (sessionId) =>
      sessionId === "s-kept" ? "kept" : "requested"
    );
    const result = await new SandboxOrphanSweep(index, terminator, silentLog()).run(NOW, true);

    expect(terminator.stop.mock.calls.map((call) => call[0])).toEqual(["s-idle", "s-kept"]);
    expect(result).toMatchObject({ suspected: 3, requested: 1, kept: 1, dryRun: false });
  });

  it("counts a session that is already gone as missing", async () => {
    const idle = NOW - SANDBOX_ORPHAN_IDLE_MS - MIN;
    const index = indexOf([
      [
        row({
          id: "a",
          session_id: "s-gone",
          started_at: idle,
          last_activity_at: null,
          session_updated_at: null,
        }),
      ],
    ]);
    const result = await new SandboxOrphanSweep(
      index,
      terminatorOf(async () => "missing"),
      silentLog()
    ).run(NOW, true);
    expect(result).toMatchObject({ missing: 1, requested: 0, errored: 0 });
  });

  it("counts a failing stop request and keeps sweeping the rest", async () => {
    const idle = NOW - SANDBOX_ORPHAN_IDLE_MS - MIN;
    const index = indexOf([
      [
        row({
          id: "a",
          session_id: "s-bad",
          started_at: idle,
          last_activity_at: null,
          session_updated_at: idle,
        }),
        row({
          id: "b",
          session_id: "s-good",
          started_at: idle,
          last_activity_at: null,
          session_updated_at: idle,
        }),
      ],
    ]);
    const terminator = terminatorOf(async (sessionId) => {
      if (sessionId === "s-bad") throw new Error("boom");
      return "requested";
    });
    const log = silentLog();
    const result = await new SandboxOrphanSweep(index, terminator, log).run(NOW, true);
    expect(result).toMatchObject({ errored: 1, requested: 1 });
    expect(log.warn).toHaveBeenCalledWith(
      "Sandbox orphan stop request failed",
      expect.objectContaining({ session_id: "s-bad" })
    );
  });

  it("pages with a keyset cursor, up to the page cap, so live rows cannot starve the scan", async () => {
    const full = (start: number) =>
      Array.from({ length: 2 }, (_, i) => row({ id: `live-${start}-${i}`, started_at: start + i }));
    const index = indexOf([
      full(1),
      full(3),
      full(5),
      [row({ id: "never-reached", started_at: 99 })],
    ]);
    const sweep = new SandboxOrphanSweep(index, terminatorOf(), silentLog(), 2, 3);
    const result = await sweep.run(NOW, false);

    expect(index.listOpen).toHaveBeenCalledTimes(3);
    expect(index.listOpen).toHaveBeenNthCalledWith(1, 2, null);
    expect(index.listOpen).toHaveBeenNthCalledWith(2, 2, { startedAt: 2, id: "live-1-1" });
    expect(index.listOpen).toHaveBeenNthCalledWith(3, 2, { startedAt: 4, id: "live-3-1" });
    expect(result.scanned).toBe(6);
  });

  it("prunes ended rows older than the retention window once per run", async () => {
    const index = indexOf([[]]);
    index.pruneEnded.mockResolvedValueOnce(7);
    const result = await new SandboxOrphanSweep(index, terminatorOf(), silentLog(), 100, 3).run(
      NOW,
      false
    );
    expect(index.pruneEnded).toHaveBeenCalledWith(NOW - SANDBOX_LEDGER_RETENTION_MS, 100);
    expect(result.pruned).toBe(7);
  });

  it("swallows a failed query, logs it, and reports nothing", async () => {
    const index: SandboxOrphanIndex = {
      listOpen: async () => {
        throw new Error("D1 down");
      },
      pruneEnded: async () => 0,
    };
    const terminator = terminatorOf();
    const log = silentLog();
    const result = await new SandboxOrphanSweep(index, terminator, log).run(NOW, true);
    expect(result).toMatchObject({ scanned: 0, suspected: 0, requested: 0 });
    expect(terminator.stop).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      "Sandbox orphan sweep failed to query open rows",
      expect.objectContaining({ event: "scheduler.sandbox_orphan_sweep_query_failed" })
    );
  });
});

describe("D1SandboxOrphanIndex", () => {
  function seeded() {
    const { db, sql } = sqliteSandboxLedgerDb();
    sql.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL)");
    sql.prepare("INSERT INTO sessions (id, updated_at) VALUES ('s1', 500)").run();
    const insert = (id: string, startedAt: number, endedAt: number | null = null) =>
      sql
        .prepare(
          `INSERT INTO sandbox_ledger (id, session_id, provider, started_at, ended_at, updated_at)
           VALUES (?, 's1', 'modal', ?, ?, ?)`
        )
        .run(id, startedAt, endedAt, startedAt);
    return { db, sql, insert };
  }

  it("pages open rows by (started_at, id) and skips ended rows", async () => {
    const { db, insert } = seeded();
    insert("b", 20);
    insert("a", 10);
    insert("c", 30);
    insert("done", 5, 6);
    const index = new D1SandboxOrphanIndex(db);
    const first = await index.listOpen(2, null);
    expect(first.map((r) => r.id)).toEqual(["a", "b"]);
    const second = await index.listOpen(2, { startedAt: 20, id: "b" });
    expect(second.map((r) => r.id)).toEqual(["c"]);
    expect(first[0]).toMatchObject({ session_updated_at: 500, stop_failed: 0 });
  });

  it("prunes only ended rows older than the cutoff, bounded by the limit", async () => {
    const { db, sql, insert } = seeded();
    insert("old-1", 1, 2);
    insert("old-2", 3, 4);
    insert("recent", 5, 100);
    insert("open", 6);
    const index = new D1SandboxOrphanIndex(db);
    expect(await index.pruneEnded(50, 1)).toBe(1);
    const left = sql.prepare("SELECT id FROM sandbox_ledger ORDER BY id").all() as { id: string }[];
    expect(left.map((r) => r.id)).toEqual(["old-2", "open", "recent"]);
    expect(await index.pruneEnded(50, 100)).toBe(1);
  });
});
