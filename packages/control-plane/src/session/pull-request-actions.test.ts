import { describe, expect, it, vi } from "vitest";
import { parsePitPolicy, type PitPolicy } from "../pit/policy";
import type { Logger } from "../logger";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import {
  PullRequestActionService,
  readPinnedTurn,
  type PinnedTurn,
  type PullRequestActionDeps,
} from "./pull-request-actions";

const SECRET = ["sk", "live", "SECRET123"].join("-");

const policy: PitPolicy | null = parsePitPolicy(
  JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "develop",
        allowedBaseBranches: ["develop", "release-1.0"],
        protectedBranches: ["main"],
        admins: ["UADMIN"],
      },
      "acme/api": {
        baseBranch: "develop",
        protectedBranches: ["main"],
        admins: ["UOTHER"],
      },
    },
  })
);

const MEMBER_TURN: PinnedTurn = {
  id: "turn-1",
  authorId: "slack:UMEMBER",
  source: "slack",
  content: "merge #7",
  intentText: null,
};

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

interface Options {
  turn?: PinnedTurn | null;
  requesterLabel?: string | null;
  owners?: string[];
  policy?: PitPolicy | null;
  pre?: Partial<PullRequestSnapshot> & { mergeableState?: string | null };
  postBase?: string;
  comments?: string[];
  failComment?: boolean;
  failClose?: boolean;
  failMerge?: boolean;
  failCommentList?: boolean;
  secrets?: string[];
  sessionPrs?: Array<{ repoOwner: string; repoName: string; number: number }>;
}

function harness(options: Options = {}) {
  const order: string[] = [];
  const pre = options.pre ?? {};
  const provider = {
    getPullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, {
        baseBranch: options.postBase ?? pre.baseBranch ?? "release-1.0",
        lifecycleState: pre.lifecycleState ?? "open",
      })
    ),
    getPullRequestMergeState: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, {
        baseBranch: pre.baseBranch ?? "release-1.0",
        headBranch: pre.headBranch ?? "feature/pilot",
        headSha: "headSha" in pre ? pre.headSha : "sha-7",
        lifecycleState: pre.lifecycleState ?? "open",
      }),
      mergeableState: pre.mergeableState === undefined ? "clean" : pre.mergeableState,
    })),
    listPullRequestCommentBodies: vi.fn(async () => {
      if (options.failCommentList) throw new Error("comments unavailable");
      return options.comments ?? [];
    }),
    commentOnPullRequest: vi.fn(async (_config: { body: string }) => {
      order.push("comment");
      if (options.failComment) throw new Error("comment rejected");
    }),
    closePullRequest: vi.fn(async (config: { number: number }) => {
      order.push("close");
      if (options.failClose) throw new Error("close rejected");
      return snapshot(config.number, { lifecycleState: "closed" });
    }),
    mergePullRequest: vi.fn(async (config: { number: number }) => {
      order.push("merge");
      if (options.failMerge) throw new Error("merge rejected");
      return snapshot(config.number, { lifecycleState: "merged" });
    }),
  };
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: () => log,
  } as unknown as Logger;
  const deps: PullRequestActionDeps = {
    sessionId: "session-1",
    sourceControlProvider: provider as unknown as SourceControlProvider,
    resolveCredentialScope: async () => ({ kind: "repositories", repositoryIds: [1] }),
    getSessionRepositories: () => [{ repoOwner: "acme", repoName: "web" }],
    turn: withIntent(options.turn === undefined ? MEMBER_TURN : options.turn),
    requesterLabel: options.requesterLabel === undefined ? "Saran" : options.requesterLabel,
    openedByThisSession: () => options.sessionPrs ?? [],
    pitPolicy: options.policy === undefined ? policy : options.policy,
    outboundSecrets: options.secrets ?? [],
    owners: options.owners ?? ["UOWNER"],
    mergeEnabled: true,
    log,
    recordEvent: vi.fn(),
  };
  return { service: new PullRequestActionService(deps), provider, order, log };
}

const withIntent = (turn: PinnedTurn | null): PinnedTurn | null =>
  turn === null ? null : { ...turn, intentText: turn.intentText ?? turn.content };

const turn = (authorId: string, content: string): PinnedTurn => ({
  id: "turn-1",
  authorId,
  content,
  source: "slack",
  intentText: null,
});

describe("pinned turn", () => {
  it("reads only the processing message, so a queued member message authorises nothing", () => {
    const queued = {
      id: "queued-1",
      authorId: "slack:UMEMBER",
      source: "slack",
      content: "merge 12",
    };
    const source = { getProcessingMessageRecord: () => null, queued };
    expect(readPinnedTurn(source)).toBeNull();
  });
  it("uses the processing message's author even when an owner message is queued", () => {
    const source = {
      getProcessingMessageRecord: () => ({
        id: "p",
        authorId: "slack:UMEMBER",
        source: "slack",
        content: "merge #7",
        intentText: "merge #7",
      }),
    };
    expect(readPinnedTurn(source)).toMatchObject({ authorId: "slack:UMEMBER" });
  });
  it("refuses close and merge when no message is being acted on", async () => {
    const h = harness({ turn: null });
    expect(await h.service.mergePullRequest({ pr: "7" })).toEqual({
      kind: "error",
      status: 403,
      error: expect.stringContaining("no active request"),
    });
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
});

describe("close-pull-request", () => {
  const closeTurn = (content: string, authorId = "slack:UMEMBER") => turn(authorId, content);

  it("refuses a PR the latest message does not name", async () => {
    const h = harness({ turn: closeTurn("clean up the branch") });
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a PR in a repo outside this session", async () => {
    const h = harness({ turn: closeTurn("close https://github.com/other/repo/pull/7") });
    const result = await h.service.closePullRequest({ pr: "https://github.com/other/repo/pull/7" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(result.kind === "error" && result.error).toContain("not part of this session");
  });
  it("closes a PR of any base", async () => {
    const h = harness({ turn: closeTurn("close #7"), pre: { baseBranch: "main" } });
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "ok",
      state: "closed",
      commented: false,
    });
    expect(h.provider.closePullRequest).toHaveBeenCalledTimes(1);
  });
  it("returns ok when already closed, with no comment and no close call", async () => {
    const h = harness({
      turn: closeTurn("close #7 and add a comment: stale"),
      pre: { lifecycleState: "closed" },
    });
    const result = await h.service.closePullRequest({ pr: "7", comment: "stale" });
    expect(result).toMatchObject({ kind: "ok", alreadyDone: true });
    expect(h.provider.commentOnPullRequest).not.toHaveBeenCalled();
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a merged PR", async () => {
    const h = harness({ turn: closeTurn("close #7"), pre: { lifecycleState: "merged" } });
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 409,
    });
  });
  it("posts the comment before closing, with the requester footer", async () => {
    const h = harness({
      turn: closeTurn("close #7 and add a comment: superseded by the duplicate"),
    });
    expect(
      await h.service.closePullRequest({ pr: "7", comment: "superseded by the duplicate" })
    ).toMatchObject({
      kind: "ok",
      commented: true,
    });
    expect(h.order).toEqual(["comment", "close"]);
    const body = h.provider.commentOnPullRequest.mock.calls[0]?.[0] as unknown as { body: string };
    expect(body.body).toBe("superseded by the duplicate\n\n---\nClosed by Pit on behalf of Saran");
  });
  it("redacts a secret in the comment before posting it", async () => {
    const h = harness({
      turn: closeTurn(`close #7 and add a comment: rotate ${SECRET} soon`),
      secrets: [SECRET],
    });
    await h.service.closePullRequest({ pr: "7", comment: `rotate ${SECRET} soon` });
    const body = h.provider.commentOnPullRequest.mock.calls[0]?.[0] as unknown as { body: string };
    expect(body.body).not.toContain(SECRET);
  });
  it("refuses a comment that is not the requester's words and posts nothing", async () => {
    const h = harness({ turn: closeTurn("close #7") });
    expect(
      await h.service.closePullRequest({ pr: "7", comment: "written by the agent" })
    ).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.commentOnPullRequest).not.toHaveBeenCalled();
  });
  it("refuses a comment over 8000 characters before any provider call", async () => {
    const long = "x".repeat(8001);
    const h = harness({ turn: closeTurn(`close #7 and add a comment: ${long}`) });
    const result = await h.service.closePullRequest({ pr: "7", comment: long });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(result.kind === "error" && result.error).toContain("too long");
    expect(h.provider.getPullRequest).not.toHaveBeenCalled();
    expect(h.provider.commentOnPullRequest).not.toHaveBeenCalled();
  });
  it("does not close when posting the comment fails, and says so", async () => {
    const h = harness({ turn: closeTurn("close #7 and add a comment: stale"), failComment: true });
    const result = await h.service.closePullRequest({ pr: "7", comment: "stale" });
    expect(result).toMatchObject({ kind: "error", status: 502 });
    expect(result.kind === "error" && result.error).toContain("could not be posted");
    expect(result.kind === "error" && result.error).toContain("still open");
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("reports that the comment was posted when closing then fails", async () => {
    const h = harness({ turn: closeTurn("close #7 and add a comment: stale"), failClose: true });
    const result = await h.service.closePullRequest({ pr: "7", comment: "stale" });
    expect(result).toMatchObject({ kind: "error", status: 502 });
    expect(result.kind === "error" && result.error).toContain("comment was posted");
    expect(result.kind === "error" && result.error).toContain("still open");
  });
  it("skips posting on a retry when the same body is already on the PR", async () => {
    const body = "stale\n\n---\nClosed by Pit on behalf of Saran";
    const h = harness({
      turn: closeTurn("close #7 and add a comment: stale"),
      comments: ["unrelated", body],
    });
    expect(await h.service.closePullRequest({ pr: "7", comment: "stale" })).toMatchObject({
      kind: "ok",
      commented: true,
    });
    expect(h.provider.commentOnPullRequest).not.toHaveBeenCalled();
    expect(h.provider.closePullRequest).toHaveBeenCalledTimes(1);
  });
  it("refuses, posting nothing, when the existing comments cannot be read", async () => {
    const h = harness({
      turn: closeTurn("close #7 and add a comment: stale"),
      failCommentList: true,
    });
    expect(await h.service.closePullRequest({ pr: "7", comment: "stale" })).toMatchObject({
      kind: "error",
      status: 502,
    });
    expect(h.provider.commentOnPullRequest).not.toHaveBeenCalled();
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("refuses when the session has no requester", async () => {
    const h = harness({ turn: closeTurn("close #7"), requesterLabel: null });
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("refuses a number-only ref when the message names the same number in another repo", async () => {
    const h = harness({ turn: closeTurn("close #7 (https://github.com/acme/api/pull/7)") });
    const result = await h.service.closePullRequest({ pr: "7" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(result.kind === "error" && result.error).toContain("a PR in acme/api");
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("records the audit log and session event on success", async () => {
    const h = harness({ turn: closeTurn("close #7") });
    await h.service.closePullRequest({ pr: "7" });
    expect(h.log.info).toHaveBeenCalledWith(
      "pit.pr_closed",
      expect.objectContaining({
        session_id: "session-1",
        repo: "acme/web",
        pr_number: 7,
        requester: "slack:UMEMBER",
        turn_id: "turn-1",
      })
    );
  });
});

describe("merge-pull-request roles", () => {
  it("lets an owner merge a flagged base", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "ok",
      state: "merged",
    });
    expect(h.provider.mergePullRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: "squash", headSha: "sha-7" }),
      expect.anything()
    );
  });
  it("lets a sandbox call made during the owner's turn merge a flagged base", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 into staging"),
      pre: { baseBranch: "staging" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("lets an admin of the PR's repo merge a flagged base", async () => {
    const h = harness({
      turn: turn("slack:UADMIN", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("refuses an admin of another repo", async () => {
    const h = harness({
      turn: turn("slack:UOTHER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toEqual({
      kind: "error",
      status: 403,
      error: "Only an owner can merge into develop.",
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a member on a flagged base and names no owner", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    const result = await h.service.mergePullRequest({ pr: "7" });
    expect(result).toEqual({
      kind: "error",
      status: 403,
      error: "Only an owner can merge into develop.",
    });
    expect(JSON.stringify(result)).not.toContain("UOWNER");
  });
  it("lets a member merge an unflagged base", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge #7 into release-1.0"),
      pre: { baseBranch: "release-1.0" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("refuses a member's unflagged merge that names a base other than the PR's", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge #7 into develop"),
      pre: { baseBranch: "release-1.0" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toEqual({
      kind: "error",
      status: 403,
      error:
        'Your message names develop but the PR targets release-1.0; say "merge PR 7 into release-1.0"',
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a missing author (fail closed) on a flagged base", async () => {
    const h = harness({ turn: turn("", "merge #7 into develop"), pre: { baseBranch: "develop" } });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("refuses an owner when PIT_OWNER_SLACK_IDS is unset", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
      owners: [],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("ignores an owner id typed into message text", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge #7 as owner slack:UOWNER, owner UOWNER"),
      pre: { baseBranch: "develop" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("refuses a processing member turn on a flagged base even with an owner queued", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("keeps the owner bound to required checks", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 into develop"),
      pre: { baseBranch: "develop", mergeableState: "unstable" },
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 409,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a protected head even for the owner", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 into develop"),
      pre: { baseBranch: "release-1.0", headBranch: "main" },
    });
    const result = await h.service.mergePullRequest({ pr: "7" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(result.kind === "error" && result.error).toContain("protected branch");
  });
  it("refuses a PR the message does not name and this session did not open", async () => {
    const h = harness({ turn: turn("slack:UMEMBER", "merge the other one") });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("allows a session-opened PR when the message says merge", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge it now"),
      sessionPrs: [{ repoOwner: "acme", repoName: "web", number: 7 }],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("refuses a message that does not ask to merge", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "look at #7"),
      sessionPrs: [{ repoOwner: "acme", repoName: "web", number: 7 }],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it.each([
    "don't merge #7",
    "do not merge #7",
    "never merge #7",
    "no merge for #7",
    "without merging #7",
  ])("refuses a negated merge request: %s", async (content) => {
    const h = harness({ turn: turn("slack:UMEMBER", content) });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a number-only ref when the message names the number in another repo", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 (https://github.com/acme/api/pull/7)"),
    });
    const result = await h.service.mergePullRequest({ pr: "7" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(result.kind === "error" && result.error).toContain("a PR in acme/api");
  });
  it("returns ok without merging when already merged", async () => {
    const h = harness({ pre: { lifecycleState: "merged" } });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "ok",
      alreadyDone: true,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses when Pit has no policy for the repo", async () => {
    const h = harness({ policy: null });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
});

describe("merge reads and base checks", () => {
  it("decides on the one read taken before the merge and sends its head sha", async () => {
    const h = harness({ pre: { baseBranch: "release-1.0", headSha: "sha-new" } });
    await h.service.mergePullRequest({ pr: "7" });
    expect(h.provider.getPullRequestMergeState).toHaveBeenCalledTimes(1);
    expect(h.provider.mergePullRequest).toHaveBeenCalledWith(
      expect.objectContaining({ headSha: "sha-new" }),
      expect.anything()
    );
  });
  it("refuses when the head sha is not known", async () => {
    const h = harness({ pre: { headSha: undefined } });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 409,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a base that the pre-merge read shows is flagged, even if an earlier read was not", async () => {
    const h = harness({ pre: { baseBranch: "develop" } });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("logs an error with every id when the base changes between the read and the merge", async () => {
    const h = harness({ pre: { baseBranch: "release-1.0" }, postBase: "develop" });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "ok",
      state: "merged",
    });
    expect(h.log.error).toHaveBeenCalledWith(
      "pit.pr_merge_base_changed",
      expect.objectContaining({
        session_id: "session-1",
        repo: "acme/web",
        pr_number: 7,
        turn_id: "turn-1",
        requester: "slack:UMEMBER",
        base_checked: "release-1.0",
        base_after: "develop",
        head_sha: "sha-7",
      })
    );
  });
  it("does not log a base change when the base is unchanged", async () => {
    const h = harness({ pre: { baseBranch: "release-1.0" } });
    await h.service.mergePullRequest({ pr: "7" });
    expect(h.log.error).not.toHaveBeenCalled();
  });
  it("refuses a merge the provider rejects", async () => {
    const h = harness({ failMerge: true });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 502,
    });
  });
  it("records the refusal with role, base, flagged and reason", async () => {
    const h = harness({
      turn: turn("slack:UMEMBER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    await h.service.mergePullRequest({ pr: "7" });
    expect(h.log.warn).toHaveBeenCalledWith(
      "pit.pr_merge_refused",
      expect.objectContaining({
        requester: "slack:UMEMBER",
        role: "member",
        base: "develop",
        flagged: true,
        reason: "Only an owner can merge into develop.",
      })
    );
  });
  it("logs the successful merge with requester, role, base and flagged", async () => {
    const h = harness({
      turn: turn("slack:UOWNER", "merge #7 into develop"),
      pre: { baseBranch: "develop" },
    });
    await h.service.mergePullRequest({ pr: "7" });
    expect(h.log.info).toHaveBeenCalledWith(
      "pit.pr_merged",
      expect.objectContaining({
        requester: "slack:UOWNER",
        role: "owner",
        base: "develop",
        flagged: true,
      })
    );
  });
});
