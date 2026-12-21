import { z } from "zod";
import type { SqlDatabase } from "./sql-database";

export const MAX_POST_ATTEMPTS = 3;

export interface PreviewWatchRow {
  sessionId: string;
  prNumber: number;
  repoOwner: string;
  repoName: string;
  headSha: string;
  channel: string;
  threadTs: string;
  attempts: number;
  createdAt: number;
}

export interface PreviewWatchInput {
  sessionId: string;
  prNumber: number;
  repoOwner: string;
  repoName: string;
  headSha: string;
  channel: string;
  threadTs: string;
}

const previewWatchRowSchema = z.object({
  session_id: z.string(),
  pr_number: z.number(),
  repo_owner: z.string(),
  repo_name: z.string(),
  head_sha: z.string(),
  channel: z.string(),
  thread_ts: z.string(),
  attempts: z.number(),
  created_at: z.number(),
});

function toRow(raw: unknown): PreviewWatchRow {
  const row = previewWatchRowSchema.parse(raw);
  return {
    sessionId: row.session_id,
    prNumber: row.pr_number,
    repoOwner: row.repo_owner,
    repoName: row.repo_name,
    headSha: row.head_sha,
    channel: row.channel,
    threadTs: row.thread_ts,
    attempts: row.attempts,
    createdAt: row.created_at,
  };
}

export class PrPreviewWatchStore {
  constructor(private readonly db: SqlDatabase) {}

  async schedule(input: PreviewWatchInput, now: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT OR IGNORE INTO pr_preview_watch
           (session_id, pr_number, repo_owner, repo_name, head_sha, channel, thread_ts,
            status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
         ON CONFLICT (session_id, pr_number) DO UPDATE SET
           head_sha = excluded.head_sha,
           channel = excluded.channel,
           thread_ts = excluded.thread_ts,
           attempts = 0,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at
         WHERE pr_preview_watch.status = 'pending' AND pr_preview_watch.head_sha <> excluded.head_sha`
      )
      .bind(
        input.sessionId,
        input.prNumber,
        input.repoOwner,
        input.repoName,
        input.headSha,
        input.channel,
        input.threadTs,
        now,
        now
      )
      .run();
    return result.meta.changes > 0;
  }

  async expireBefore(cutoff: number, now: number): Promise<number> {
    const result = await this.db
      .prepare(
        `UPDATE pr_preview_watch SET status = 'expired', updated_at = ?
         WHERE status = 'pending' AND created_at < ?`
      )
      .bind(now, cutoff)
      .run();
    return result.meta.changes;
  }

  async listPending(since: number, limit: number): Promise<PreviewWatchRow[]> {
    const result = await this.db
      .prepare(
        `SELECT session_id, pr_number, repo_owner, repo_name, head_sha, channel, thread_ts,
                attempts, created_at
         FROM pr_preview_watch
         WHERE status = 'pending' AND created_at >= ?
         ORDER BY updated_at ASC
         LIMIT ?`
      )
      .bind(since, limit)
      .all<unknown>();
    return (result.results ?? []).map(toRow);
  }

  async claim(sessionId: string, prNumber: number, now: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE pr_preview_watch SET status = 'announced', updated_at = ?
         WHERE session_id = ? AND pr_number = ? AND status = 'pending'`
      )
      .bind(now, sessionId, prNumber)
      .run();
    return result.meta.changes > 0;
  }

  async release(sessionId: string, prNumber: number, now: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE pr_preview_watch SET status = 'pending', updated_at = ?
         WHERE session_id = ? AND pr_number = ? AND status = 'announced'`
      )
      .bind(now, sessionId, prNumber)
      .run();
  }

  async recordFailedPost(sessionId: string, prNumber: number, now: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE pr_preview_watch
         SET attempts = attempts + 1,
             status = CASE WHEN attempts + 1 >= ? THEN 'expired' ELSE 'pending' END,
             updated_at = ?
         WHERE session_id = ? AND pr_number = ? AND status = 'announced'`
      )
      .bind(MAX_POST_ATTEMPTS, now, sessionId, prNumber)
      .run();
  }
}
