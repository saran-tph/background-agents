import { describe, expect, it, vi } from "vitest";
import { parsePitPolicy } from "../pit/policy";
import type { Logger } from "../logger";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import { DatabaseSync } from "node:sqlite";
import { createNodeSqlStorage } from "../node/sqlite-storage";
import { EventRepository } from "./event-repository";
import { MessageRepository } from "./message-repository";
import {
  PullRequestActionService,
  readPinnedTurn,
  requesterLabelOf,
  type PinnedTurn,
} from "./pull-request-actions";
import { ParticipantRepository } from "./participant-repository";
import { SessionAttachmentRepository } from "./session-attachment-repository";
import { initSchema } from "./schema";

const policy = parsePitPolicy(
  JSON.stringify({
    repos: { "acme/web": { baseBranch: "develop", protectedBranches: ["main"], admins: [] } },
  })
);

function snapshot(
  number: number,
  overrides: Partial<PullRequestSnapshot> = {}
): PullRequestSnapshot {
  return {
    number,
    url: `https://github.com/acme/web/pull/${number}`,
    lifecycleState: "open",
    isDraft: false,
    headBranch: "feature/pilot",
    baseBranch: "release-1.0",
    headSha: "sha-7",
    repoOwner: "acme",
    repoName: "web",
    ...overrides,
  };
}

function harness(
  turn: PinnedTurn | null,
  pre: { baseBranch?: string } = {},
  requesterLabel: string | null = "Saran"
) {
  const provider = {
    getPullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { baseBranch: pre.baseBranch ?? "release-1.0" })
    ),
    getPullRequestMergeState: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, { baseBranch: pre.baseBranch ?? "release-1.0" }),
      mergeableState: "clean",
    })),
    listPullRequestCommentBodies: vi.fn(async () => []),
    commentOnPullRequest: vi.fn(async (_config: { body: string }) => undefined),
    closePullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { lifecycleState: "closed" })
    ),
    mergePullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { lifecycleState: "merged" })
    ),
  };
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: () => log,
  } as unknown as Logger;
  const service = new PullRequestActionService({
    sessionId: "session-1",
    sourceControlProvider: provider as unknown as SourceControlProvider,
    resolveCredentialScope: async () => ({ kind: "repositories", repositoryIds: [1] }),
    getSessionRepositories: () => [{ repoOwner: "acme", repoName: "web" }],
    turn: turn === null ? null : { ...turn, intentText: turn.intentText ?? turn.content },
    requesterLabel,
    openedByThisSession: () => [],
    pitPolicy: policy,
    outboundSecrets: [],
    owners: ["UOWNER"],
    mergeEnabled: true,
    log,
    recordEvent: vi.fn(),
  });
  return { service, provider, log };
}

const human = (content: string, authorId = "slack:UMEMBER"): PinnedTurn => ({
  id: "turn-1",
  authorId,
  content,
  source: "slack",
  intentText: content,
});
const withSource = (
  content: string,
  source: string | null,
  authorId = "slack:UMEMBER"
): PinnedTurn => ({
  id: "turn-1",
  authorId,
  content,
  source,
  intentText: content,
});

describe("human-only turns", () => {
  it.each(["automation", "github", "linear", "scheduler", "unknown", null])(
    "refuses merge and close from a %s processing message that says merge 12",
    async (source) => {
      const h = harness(withSource("merge 12 and close 12", source, "slack:UOWNER"));
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({
        kind: "error",
        status: 403,
      });
      expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({
        kind: "error",
        status: 403,
      });
      expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
      expect(h.provider.closePullRequest).not.toHaveBeenCalled();
    }
  );
  it("names the person requirement in the refusal", async () => {
    const h = harness(withSource("merge 12", "automation"));
    expect(await h.service.mergePullRequest({ pr: "12" })).toEqual({
      kind: "error",
      status: 403,
      error: "This action needs a request from a person, not an automation.",
    });
  });
  it("refuses a slack-continuation author on an automation source", async () => {
    const h = harness(withSource("merge 12", "automation", "slack:UOWNER"));
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("allows a slack human to merge an unflagged base", async () => {
    const h = harness(human("merge 12"), { baseBranch: "release-1.0" });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
  it("allows a web human to merge an unflagged base", async () => {
    const h = harness(withSource("merge 12", "web", "web-user-1"), { baseBranch: "release-1.0" });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
  it("allows a slack human to close", async () => {
    const h = harness(human("close 12"));
    expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
});

describe("close intent", () => {
  it('does not close on "don\'t close 12"', async () => {
    const h = harness(human("don't close 12"));
    expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("does not close on a question about closing 12", async () => {
    const h = harness(human("should I close 12?"));
    expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("closes on a plain imperative naming the PR", async () => {
    const h = harness(human("close PR #12"));
    expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
  it("refuses a close when the message names the PR but asks for nothing", async () => {
    const h = harness(human("the #12 looks fine"));
    expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
});

describe("cross-repo mentions", () => {
  it("refuses a short other/repo#n mention in a single-repo session", async () => {
    const h = harness(human("merge 12 and look at other/repo#7"));
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(result.kind === "error" && result.error).toContain("other/repo");
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a scheme-less owner/repo/pull/n mention of another repo", async () => {
    const h = harness(human("merge 12 with acme/api/pull/12 in mind"));
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("allows a short mention of the session repo itself", async () => {
    const h = harness(human("merge acme/web#12"));
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
});

describe("audit", () => {
  it("records base_pinned false on a successful merge", async () => {
    const h = harness(human("merge 12"), { baseBranch: "release-1.0" });
    await h.service.mergePullRequest({ pr: "12" });
    expect(h.log.info).toHaveBeenCalledWith(
      "pit.pr_merged",
      expect.objectContaining({ base_pinned: false })
    );
  });
});

describe("stored processing message through merge and close", () => {
  const SLACK_ROW_ID = ["b1c46016a9a71267", "735100ae644bd411"].join("");
  const SLACK_OWNER = ["slack", ["U", "OWNER"].join("")].join(":");

  function storedTurn(
    participantUserId: string,
    source: string,
    content: string
  ): { turn: PinnedTurn | null; requester: string | null } {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = createNodeSqlStorage(db).sql;
      initSchema(sql);
      sql.exec(
        "INSERT INTO participants (id, user_id, scm_name, joined_at) VALUES (?, ?, 'Owner Name', 1)",
        SLACK_ROW_ID,
        participantUserId
      );
      sql.exec(
        `INSERT INTO messages (id, author_id, content, source, status, created_at, author_text)
         VALUES ('msg-1', ?, ?, ?, 'processing', 5000, ?)`,
        SLACK_ROW_ID,
        content,
        source,
        content
      );
      const repository = new MessageRepository(
        sql,
        (closure) => closure(),
        new SessionAttachmentRepository(sql),
        new EventRepository(sql, (closure) => closure())
      );
      const turn = readPinnedTurn(repository);
      const author = turn
        ? new ParticipantRepository(sql).getParticipantByUserId(turn.authorId)
        : null;
      return { turn, requester: requesterLabelOf(author) };
    } finally {
      db.close();
    }
  }

  it("closes with a requester label when the stored Slack owner row is the author", async () => {
    const { turn, requester } = storedTurn(SLACK_OWNER, "slack", "close 12 done");
    expect(turn?.authorId).toBe(SLACK_OWNER);
    expect(requester).toBe("Owner Name");
    const h = harness(turn, { baseBranch: "release-1.0" }, requester);
    expect(await h.service.closePullRequest({ pr: "12", comment: "done" })).toMatchObject({
      kind: "ok",
    });
    expect(h.provider.closePullRequest).toHaveBeenCalledTimes(1);
    expect(h.provider.commentOnPullRequest.mock.calls[0][0].body).toContain(
      "Closed by Pit on behalf of Owner Name"
    );
  });

  it("merges when the stored Slack owner row is the author", async () => {
    const { turn, requester } = storedTurn(SLACK_OWNER, "slack", "merge 12");
    const h = harness(turn, { baseBranch: "release-1.0" }, requester);
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });

  it("refuses close when the stored author is a bot participant", async () => {
    const { turn, requester } = storedTurn("slack-bot", "slack", "close 12");
    const h = harness(turn, { baseBranch: "release-1.0" }, requester);
    expect(await h.service.closePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
});
