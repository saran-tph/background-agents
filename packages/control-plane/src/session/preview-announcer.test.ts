import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrPreviewWatchStore, type PreviewWatchInput } from "../db/pr-preview-watch-store";
import type { OpenPullRequestHead } from "../db/session-pull-request-store";
import type { SqlDatabase } from "../db/sql-database";
import { createNodeSqlDatabase } from "../node/sqlite-database";
import type { Logger } from "@open-inspect/shared/logger";
import type { CredentialScope } from "../source-control/credential-scope";
import {
  PREVIEW_SWEEP_LIMIT,
  PREVIEW_WATCH_WINDOW_MS,
  PreviewAnnouncer,
  type PreviewPost,
  type PreviewReader,
} from "./preview-announcer";

const MIGRATION = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../terraform/d1/migrations/0117_pr_preview_watch.sql"
);
const T0 = 1_785_000_000_000;
const HEAD = ["9f3c2ab4", "1d7e8c05", "b6a1f2e3", "d4c5b6a7", "f8e9d0c1"].join("");
const PREVIEW = "https://pr-12.d1abc123.amplifyapp.com/";
const SCOPE: CredentialScope = { kind: "all" };
const silent: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silent,
};

const OTHER_HEAD = ["0a1b2c3d", "4e5f6a7b", "8c9d0e1f", "2a3b4c5d", "6e7f8a9b"].join("");

const PR: OpenPullRequestHead = {
  prNumber: 12,
  repoOwner: "saran-tph",
  repoName: "pit-scratch",
  headSha: HEAD,
};

function watchInput(sessionId: string, prNumber = PR.prNumber): PreviewWatchInput {
  return {
    sessionId,
    prNumber,
    repoOwner: PR.repoOwner,
    repoName: PR.repoName,
    headSha: HEAD,
    channel: "C1",
    threadTs: "1700000000.000100",
  };
}

interface Harness {
  sqlite: DatabaseSync;
  db: SqlDatabase;
  watches: PrPreviewWatchStore;
  posts: PreviewPost[];
  readerCalls: { count: number };
  setPreview(url: string | null): void;
  setPrs(prs: OpenPullRequestHead[]): void;
  setPostOk(ok: boolean): void;
  setPostThrows(throws: boolean): void;
  announcer(now: () => number): PreviewAnnouncer;
}

function harness(): Harness {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(MIGRATION, "utf8"));
  const db = createNodeSqlDatabase(sqlite);
  const watches = new PrPreviewWatchStore(db);
  const posts: PreviewPost[] = [];
  const readerCalls = { count: 0 };
  let preview: string | null = null;
  let prs: OpenPullRequestHead[] = [];
  let postOk = true;
  let postThrows = false;

  const reader: PreviewReader = {
    listIssueComments: async () => {
      readerCalls.count++;
      return [];
    },
    listCheckRuns: async () =>
      preview === null
        ? []
        : [{ name: "Amplify Hosting", appSlug: "aws-amplify", detailsUrl: preview }],
  };

  return {
    sqlite,
    db,
    watches,
    posts,
    readerCalls,
    setPreview(url) {
      preview = url;
    },
    setPrs(next) {
      prs = next;
    },
    setPostOk(ok) {
      postOk = ok;
    },
    setPostThrows(throws) {
      postThrows = throws;
    },
    announcer(now) {
      return new PreviewAnnouncer({
        watches,
        pullRequests: { listOpenWithHeadForSession: async () => prs },
        reader,
        resolveScope: async () => SCOPE,
        post: async (input) => {
          posts.push(input);
          if (postThrows) throw new Error("slack down");
          return postOk;
        },
        log: silent,
        now,
      });
    },
  };
}

function statusOf(h: Harness, sessionId: string): string | undefined {
  const row = h.sqlite
    .prepare("SELECT status FROM pr_preview_watch WHERE session_id = ?")
    .get(sessionId) as { status: string } | undefined;
  return row?.status;
}

describe("PreviewAnnouncer", () => {
  let h: Harness;
  let clock: number;
  const now = () => clock;

  beforeEach(() => {
    h = harness();
    clock = T0;
  });
  afterEach(() => h.sqlite.close());

  it("returns the preview at completion and schedules nothing", async () => {
    h.setPrs([PR]);
    h.setPreview(PREVIEW);
    const url = await h.announcer(now).previewForCompletion("s1", {
      channel: "C1",
      threadTs: "1700000000.000100",
    });
    expect(url).toBe(PREVIEW);
    expect(statusOf(h, "s1")).toBeUndefined();
  });

  it("schedules one watch when no preview exists yet, and dedupes repeat callbacks", async () => {
    h.setPrs([PR]);
    h.setPreview(null);
    const announcer = h.announcer(now);
    const thread = { channel: "C1", threadTs: "1700000000.000100" };
    expect(await announcer.previewForCompletion("s1", thread)).toBeUndefined();
    expect(await announcer.previewForCompletion("s1", thread)).toBeUndefined();
    const count = h.sqlite.prepare("SELECT COUNT(*) AS n FROM pr_preview_watch").get() as {
      n: number;
    };
    expect(count.n).toBe(1);
    expect(statusOf(h, "s1")).toBe("pending");
  });

  it("announces a late preview once and never again", async () => {
    h.setPrs([PR]);
    h.setPreview(null);
    const thread = { channel: "C1", threadTs: "1700000000.000100" };
    await h.announcer(now).previewForCompletion("s1", thread);

    clock = T0 + 60_000;
    expect((await h.announcer(now).sweep(clock)).announced).toBe(0);
    expect(statusOf(h, "s1")).toBe("pending");

    h.setPreview(PREVIEW);
    clock = T0 + 120_000;
    expect((await h.announcer(now).sweep(clock)).announced).toBe(1);
    expect(h.posts).toEqual([
      {
        sessionId: "s1",
        prNumber: 12,
        channel: "C1",
        threadTs: "1700000000.000100",
        previewUrl: PREVIEW,
      },
    ]);
    expect(statusOf(h, "s1")).toBe("announced");

    clock = T0 + 180_000;
    await h.announcer(now).sweep(clock);
    expect(h.posts).toHaveLength(1);
  });

  it("expires a watch after 30 minutes without announcing", async () => {
    h.setPrs([PR]);
    h.setPreview(null);
    await h.announcer(now).previewForCompletion("s1", {
      channel: "C1",
      threadTs: "1700000000.000100",
    });

    h.setPreview(PREVIEW);
    clock = T0 + PREVIEW_WATCH_WINDOW_MS + 1;
    const result = await h.announcer(now).sweep(clock);
    expect(result.announced).toBe(0);
    expect(h.posts).toHaveLength(0);
    expect(statusOf(h, "s1")).toBe("expired");
  });

  it("caps one tick at 2 rows: 2 rows x (2 GitHub + 1 Slack + 2 D1) = 10, plus 2 tick-level D1 reads, under the 50 free-plan limit", async () => {
    h.setPreview(null);
    for (let i = 0; i < PREVIEW_SWEEP_LIMIT + 1; i++) {
      await h.watches.schedule(watchInput(`s${i}`), T0 + i);
    }
    clock = T0 + 1_000;
    const result = await h.announcer(now).sweep(clock);
    expect(result.checked).toBe(PREVIEW_SWEEP_LIMIT);
    expect(h.readerCalls.count).toBe(PREVIEW_SWEEP_LIMIT);
  });

  it("round-robins: a row skipped by one tick is reached by the next", async () => {
    h.setPreview(null);
    for (let i = 0; i < 3; i++) await h.watches.schedule(watchInput(`s${i}`), T0 + i);
    clock = T0 + 1_000;
    await h.announcer(now).sweep(clock);
    clock = T0 + 2_000;
    const result = await h.announcer(now).sweep(clock);
    expect(result.checked).toBe(PREVIEW_SWEEP_LIMIT);
    const untouched = h.sqlite
      .prepare("SELECT COUNT(*) AS n FROM pr_preview_watch WHERE updated_at <= ?")
      .get(T0 + 2) as { n: number };
    expect(untouched.n).toBe(0);
    expect(h.readerCalls.count).toBe(PREVIEW_SWEEP_LIMIT * 2);
  });

  it("expires a watch after 3 failed Slack posts and never reposts an accepted one", async () => {
    await h.watches.schedule(watchInput("s1"), T0);
    h.setPreview(PREVIEW);
    h.setPostOk(false);
    for (let i = 1; i <= 3; i++) {
      clock = T0 + i * 60_000;
      await h.announcer(now).sweep(clock);
    }
    expect(statusOf(h, "s1")).toBe("expired");
    expect(h.posts).toHaveLength(3);
  });

  it("counts a thrown post as a failed attempt and keeps the row retryable", async () => {
    await h.watches.schedule(watchInput("s1"), T0);
    h.setPreview(PREVIEW);
    h.setPostThrows(true);
    clock = T0 + 60_000;
    expect((await h.announcer(now).sweep(clock)).announced).toBe(0);
    expect(statusOf(h, "s1")).toBe("pending");
  });

  it("re-schedules a pending watch with a new head sha, restarting its window", async () => {
    await h.watches.schedule(watchInput("s1"), T0);
    const moved = { ...watchInput("s1"), headSha: OTHER_HEAD };
    expect(await h.watches.schedule(moved, T0 + 5_000)).toBe(true);
    const row = h.sqlite
      .prepare("SELECT head_sha, attempts, created_at FROM pr_preview_watch WHERE session_id = ?")
      .get("s1") as { head_sha: string; attempts: number; created_at: number };
    expect(row).toEqual({ head_sha: OTHER_HEAD, attempts: 0, created_at: T0 + 5_000 });
    expect(await h.watches.schedule(moved, T0 + 6_000)).toBe(false);
  });

  it("does not re-open an announced watch for a new head sha", async () => {
    await h.watches.schedule(watchInput("s1"), T0);
    expect(await h.watches.claim("s1", PR.prNumber, T0 + 1)).toBe(true);
    expect(await h.watches.schedule({ ...watchInput("s1"), headSha: OTHER_HEAD }, T0 + 2)).toBe(
      false
    );
    expect(statusOf(h, "s1")).toBe("announced");
  });

  it("releases a claimed watch for retry when Slack refuses the post", async () => {
    await h.watches.schedule(watchInput("s1"), T0);
    h.setPreview(PREVIEW);
    h.setPostOk(false);
    clock = T0 + 60_000;
    expect((await h.announcer(now).sweep(clock)).announced).toBe(0);
    expect(statusOf(h, "s1")).toBe("pending");
    const attempts = h.sqlite
      .prepare("SELECT attempts FROM pr_preview_watch WHERE session_id = ?")
      .get("s1") as { attempts: number };
    expect(attempts.attempts).toBe(1);

    h.setPostOk(true);
    clock = T0 + 120_000;
    expect((await h.announcer(now).sweep(clock)).announced).toBe(1);
    expect(statusOf(h, "s1")).toBe("announced");
  });
});
