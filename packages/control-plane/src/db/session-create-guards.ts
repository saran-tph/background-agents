import type { SqlDatabase, SqlStatement } from "./sql-database";

export const SESSION_CREATE_GUARD_WINDOW_MS = 10 * 60 * 1000;
export const SESSION_CREATE_PENDING_LEASE_MS = 30 * 1000;
export const SESSION_CREATE_GUARD_RETENTION_MS = 24 * 60 * 60 * 1000;
const PURGE_BATCH_SIZE = 100;
const RESERVE_ATTEMPTS = 5;
const LIVE_SESSION_STATUSES = new Set(["created", "active"]);

export type SessionCreateClaim =
  | { kind: "claimed" }
  | { kind: "deduplicated"; sessionId: string }
  | { kind: "thread_active"; sessionId: string };

export interface SessionCreateGuardRequest {
  idempotencyKey?: string;
  threadKey?: string;
  forceNew?: boolean;
  sessionId: string;
  now: number;
}

export interface SessionCreateGuardRelease {
  idempotencyKey?: string;
  threadKey?: string;
  sessionId: string;
}

function idempotencyGuardKey(key: string): string {
  return `idem:${key}`;
}

function threadGuardKey(key: string): string {
  return `thread:${key}`;
}

function insertGuardStatement(
  db: SqlDatabase,
  guardKey: string,
  sessionId: string,
  now: number
): SqlStatement {
  return db
    .prepare(
      `INSERT INTO session_create_guards (guard_key, session_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guard_key) DO NOTHING`
    )
    .bind(guardKey, sessionId, now);
}

async function holderIsLive(
  db: SqlDatabase,
  holderSessionId: string,
  reservedAt: number,
  now: number
): Promise<boolean> {
  const session = await db
    .prepare("SELECT status FROM sessions WHERE id = ?")
    .bind(holderSessionId)
    .first<{ status: string }>();
  if (!session) return now - reservedAt < SESSION_CREATE_PENDING_LEASE_MS;
  return LIVE_SESSION_STATUSES.has(session.status);
}

async function reserveGuard(
  db: SqlDatabase,
  guardKey: string,
  sessionId: string,
  now: number
): Promise<{ claimed: true } | { claimed: false; sessionId: string }> {
  for (let attempt = 0; attempt < RESERVE_ATTEMPTS; attempt++) {
    await db
      .prepare("DELETE FROM session_create_guards WHERE guard_key = ? AND created_at <= ?")
      .bind(guardKey, now - SESSION_CREATE_GUARD_WINDOW_MS)
      .run();
    const inserted = await insertGuardStatement(db, guardKey, sessionId, now).run();
    if (inserted.meta.changes > 0) return { claimed: true };
    const holder = await db
      .prepare("SELECT session_id, created_at FROM session_create_guards WHERE guard_key = ?")
      .bind(guardKey)
      .first<{ session_id: string; created_at: number }>();
    if (!holder) continue;
    if (await holderIsLive(db, holder.session_id, holder.created_at, now)) {
      return { claimed: false, sessionId: holder.session_id };
    }
    const [, reclaimed] = await db.batch([
      db
        .prepare("DELETE FROM session_create_guards WHERE guard_key = ? AND session_id = ?")
        .bind(guardKey, holder.session_id),
      insertGuardStatement(db, guardKey, sessionId, now),
    ]);
    if (reclaimed.meta.changes > 0) return { claimed: true };
  }
  throw new Error("Session create guard could not be reserved");
}

async function replaceGuard(
  db: SqlDatabase,
  guardKey: string,
  sessionId: string,
  now: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO session_create_guards (guard_key, session_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guard_key) DO UPDATE SET session_id = excluded.session_id,
         created_at = excluded.created_at`
    )
    .bind(guardKey, sessionId, now)
    .run();
}

async function purgeRetiredGuards(db: SqlDatabase, now: number): Promise<void> {
  await db
    .prepare(
      `DELETE FROM session_create_guards WHERE guard_key IN (
         SELECT guard_key FROM session_create_guards WHERE created_at <= ? LIMIT ?
       )`
    )
    .bind(now - SESSION_CREATE_GUARD_RETENTION_MS, PURGE_BATCH_SIZE)
    .run();
}

export async function claimSessionCreate(
  db: SqlDatabase,
  request: SessionCreateGuardRequest
): Promise<SessionCreateClaim> {
  const { idempotencyKey, threadKey, forceNew, sessionId, now } = request;
  await purgeRetiredGuards(db, now);
  if (idempotencyKey) {
    const reserved = await reserveGuard(db, idempotencyGuardKey(idempotencyKey), sessionId, now);
    if (!reserved.claimed) return { kind: "deduplicated", sessionId: reserved.sessionId };
  }
  if (threadKey) {
    const guardKey = threadGuardKey(threadKey);
    if (forceNew) {
      await replaceGuard(db, guardKey, sessionId, now);
    } else {
      const reserved = await reserveGuard(db, guardKey, sessionId, now);
      if (!reserved.claimed) {
        await releaseSessionCreate(db, { idempotencyKey, sessionId });
        return { kind: "thread_active", sessionId: reserved.sessionId };
      }
    }
  }
  return { kind: "claimed" };
}

export async function releaseSessionCreate(
  db: SqlDatabase,
  release: SessionCreateGuardRelease
): Promise<void> {
  const { idempotencyKey, threadKey, sessionId } = release;
  if (idempotencyKey) {
    await db
      .prepare("DELETE FROM session_create_guards WHERE guard_key = ? AND session_id = ?")
      .bind(idempotencyGuardKey(idempotencyKey), sessionId)
      .run();
  }
  if (threadKey) {
    await db
      .prepare("DELETE FROM session_create_guards WHERE guard_key = ? AND session_id = ?")
      .bind(threadGuardKey(threadKey), sessionId)
      .run();
  }
}
