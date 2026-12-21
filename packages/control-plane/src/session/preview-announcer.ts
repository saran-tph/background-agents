import { computeHmacHex } from "@open-inspect/shared/auth";
import { callbackSigningSecret } from "../auth/service/callback-signing";
import { PrPreviewWatchStore, type PreviewWatchInput } from "../db/pr-preview-watch-store";
import {
  SessionPullRequestStore,
  type OpenPullRequestHead,
} from "../db/session-pull-request-store";
import type { SqlDatabase } from "../db/sql-database";
import { resolveAppName } from "@open-inspect/shared/app-name";
import { getGitHubAppConfig } from "../auth/github-app";
import type { Logger } from "../logger";
import { resolvePreviewUrl, type PreviewResolution } from "../pit/preview-url";
import { readCachedInstallationRepositories } from "../repos/cache";
import type { CredentialScope } from "../source-control/credential-scope";
import { GitHubSourceControlProvider } from "../source-control/providers/github-provider";
import { resolveSessionCredentialScope } from "../source-control/session-scope";
import type { FetchClient } from "../platform-ports";
import type { Env } from "../types";

export const PREVIEW_WATCH_WINDOW_MS = 30 * 60 * 1000;
export const PREVIEW_SWEEP_LIMIT = 2;
export const PREVIEW_LOOKUP_PR_LIMIT = 3;
const SLACK_PREVIEW_PATH = "https://internal/callbacks/preview";
const PREVIEW_READY_KIND = "slack.preview_ready";

export type PreviewReader = Pick<
  GitHubSourceControlProvider,
  "listIssueComments" | "listCheckRuns"
>;

export interface PreviewThread {
  channel: string;
  threadTs: string;
}

export interface PreviewPost extends PreviewThread {
  sessionId: string;
  prNumber: number;
  previewUrl: string;
}

export interface PreviewAnnouncerDeps {
  watches: PrPreviewWatchStore;
  pullRequests: Pick<SessionPullRequestStore, "listOpenWithHeadForSession">;
  reader: PreviewReader;
  resolveScope: (sessionId: string) => Promise<CredentialScope>;
  post: (input: PreviewPost) => Promise<boolean>;
  log: Logger;
  now: () => number;
}

async function resolveForPullRequest(
  reader: PreviewReader,
  scope: CredentialScope,
  pr: OpenPullRequestHead
): Promise<PreviewResolution | null> {
  const target = { owner: pr.repoOwner, name: pr.repoName, sha: pr.headSha };
  const [comments, checkRuns] = await Promise.all([
    reader.listIssueComments({ ...target, number: pr.prNumber }, scope),
    reader.listCheckRuns(target, scope),
  ]);
  return resolvePreviewUrl({ headSha: pr.headSha, comments, checkRuns });
}

export class PreviewAnnouncer {
  constructor(private readonly deps: PreviewAnnouncerDeps) {}

  async previewForCompletion(
    sessionId: string,
    thread: PreviewThread
  ): Promise<string | undefined> {
    const pullRequests = await this.deps.pullRequests.listOpenWithHeadForSession(sessionId);
    const candidates = pullRequests.slice(0, PREVIEW_LOOKUP_PR_LIMIT);
    if (candidates.length === 0) return undefined;

    const unresolved: OpenPullRequestHead[] = [];
    const scope = await this.deps.resolveScope(sessionId).catch((error: unknown) => {
      this.deps.log.warn("preview.scope", { session_id: sessionId, error: asError(error) });
      return null;
    });
    for (const pr of candidates) {
      if (scope === null) {
        unresolved.push(pr);
        continue;
      }
      try {
        const resolved = await resolveForPullRequest(this.deps.reader, scope, pr);
        if (resolved) {
          this.deps.log.info("preview.completion_found", {
            session_id: sessionId,
            pr_number: pr.prNumber,
            provider: resolved.provider,
          });
          return resolved.url;
        }
      } catch (error) {
        this.deps.log.warn("preview.lookup", {
          session_id: sessionId,
          pr_number: pr.prNumber,
          error: asError(error),
        });
      }
      unresolved.push(pr);
    }

    const now = this.deps.now();
    for (const pr of unresolved) {
      await this.deps.watches.schedule(toWatchInput(sessionId, pr, thread), now);
    }
    return undefined;
  }

  async sweep(nowMs: number): Promise<{ announced: number; checked: number }> {
    const since = nowMs - PREVIEW_WATCH_WINDOW_MS;
    await this.deps.watches.expireBefore(since, nowMs);
    const rows = await this.deps.watches.listPending(since, PREVIEW_SWEEP_LIMIT);
    let announced = 0;
    for (const row of rows) {
      const claimed = await this.deps.watches.claim(row.sessionId, row.prNumber, nowMs);
      if (!claimed) continue;
      let resolved: PreviewResolution | null;
      try {
        const scope = await this.deps.resolveScope(row.sessionId);
        resolved = await resolveForPullRequest(this.deps.reader, scope, {
          prNumber: row.prNumber,
          repoOwner: row.repoOwner,
          repoName: row.repoName,
          headSha: row.headSha,
        });
      } catch (error) {
        this.deps.log.warn("preview.sweep", {
          session_id: row.sessionId,
          pr_number: row.prNumber,
          error: asError(error),
        });
        await this.deps.watches.release(row.sessionId, row.prNumber, this.deps.now());
        continue;
      }
      if (!resolved) {
        await this.deps.watches.release(row.sessionId, row.prNumber, this.deps.now());
        continue;
      }
      let accepted = false;
      try {
        accepted = await this.deps.post({
          sessionId: row.sessionId,
          prNumber: row.prNumber,
          channel: row.channel,
          threadTs: row.threadTs,
          previewUrl: resolved.url,
        });
      } catch (error) {
        this.deps.log.warn("preview.post", {
          session_id: row.sessionId,
          pr_number: row.prNumber,
          error: asError(error),
        });
      }
      if (accepted) {
        announced++;
        this.deps.log.info("preview.announced", {
          session_id: row.sessionId,
          pr_number: row.prNumber,
          provider: resolved.provider,
        });
        continue;
      }
      await this.deps.watches.recordFailedPost(row.sessionId, row.prNumber, this.deps.now());
    }
    return { announced, checked: rows.length };
  }
}

function toWatchInput(
  sessionId: string,
  pr: OpenPullRequestHead,
  thread: PreviewThread
): PreviewWatchInput {
  return {
    sessionId,
    prNumber: pr.prNumber,
    repoOwner: pr.repoOwner,
    repoName: pr.repoName,
    headSha: pr.headSha,
    channel: thread.channel,
    threadTs: thread.threadTs,
  };
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

async function postPreviewToSlack(env: Env, input: PreviewPost, now: number): Promise<boolean> {
  const binding: FetchClient | undefined = env.SLACK_BOT;
  const secret = callbackSigningSecret(env, "slack-bot");
  if (!binding || !secret) return false;
  const unsigned = {
    kind: PREVIEW_READY_KIND,
    sessionId: input.sessionId,
    prNumber: input.prNumber,
    previewUrl: input.previewUrl,
    timestamp: now,
    context: { channel: input.channel, threadTs: input.threadTs },
  };
  const signature = await computeHmacHex(JSON.stringify(unsigned), secret);
  const response = await binding.fetch(SLACK_PREVIEW_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...unsigned, signature }),
  });
  return response.ok;
}

export function createPreviewAnnouncer(input: {
  env: Env;
  db: SqlDatabase;
  log: Logger;
}): PreviewAnnouncer {
  const { env, db, log } = input;
  const appConfig = getGitHubAppConfig(env);
  return new PreviewAnnouncer({
    watches: new PrPreviewWatchStore(db),
    pullRequests: new SessionPullRequestStore(db),
    reader: new GitHubSourceControlProvider({
      appConfig: appConfig ?? undefined,
      cacheStore: env.REPOS_CACHE,
      userAgent: resolveAppName(env),
    }),
    resolveScope: (sessionId) =>
      resolveSessionCredentialScope(db, sessionId, () => readCachedInstallationRepositories(env)),
    post: (post) => postPreviewToSlack(env, post, Date.now()),
    log,
    now: () => Date.now(),
  });
}
