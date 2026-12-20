import { describe, expect, it, vi } from "vitest";
import { parsePitPolicy } from "../../../pit/policy";
import type { Logger } from "../../../logger";
import type { PullRequestSnapshot, SourceControlProvider } from "../../../source-control";
import { PullRequestActionService, type PinnedTurn } from "../../pull-request-actions";
import { PullRequestActionHandler } from "./pull-request-action.handler";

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

function handlerWith(
  options: {
    turn?: Omit<PinnedTurn, "intentText"> | null;
    baseBranch?: string;
    mergeableState?: string | null;
  } = {}
) {
  const provider = {
    getPullRequest: vi.fn(async () =>
      snapshot(7, { baseBranch: options.baseBranch ?? "release-1.0" })
    ),
    getPullRequestMergeState: vi.fn(async () => ({
      ...snapshot(7, { baseBranch: options.baseBranch ?? "release-1.0" }),
      mergeableState: options.mergeableState === undefined ? "clean" : options.mergeableState,
    })),
    listPullRequestCommentBodies: vi.fn(async () => []),
    commentOnPullRequest: vi.fn(async () => undefined),
    closePullRequest: vi.fn(async () => snapshot(7, { lifecycleState: "closed" })),
    mergePullRequest: vi.fn(async () => snapshot(7, { lifecycleState: "merged" })),
  };
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: () => log,
  } as unknown as Logger;
  const turn =
    options.turn === undefined
      ? {
          id: "turn-1",
          authorId: "slack:UOWNER",
          source: "slack",
          content: "close #7 and merge it",
        }
      : options.turn;
  const service = new PullRequestActionService({
    sessionId: "session-1",
    sourceControlProvider: provider as unknown as SourceControlProvider,
    resolveCredentialScope: async () => ({ kind: "repositories", repositoryIds: [1] }),
    getSessionRepositories: () => [{ repoOwner: "acme", repoName: "web" }],
    turn: turn === null ? null : { ...turn, intentText: turn.content },
    requesterLabel: "Saran",
    openedByThisSession: () => [],
    pitPolicy: parsePitPolicy(
      JSON.stringify({
        repos: {
          "acme/web": {
            baseBranch: "develop",
            allowedBaseBranches: ["develop"],
            protectedBranches: ["main"],
          },
        },
      })
    ),
    outboundSecrets: [],
    owners: ["UOWNER"],
    mergeEnabled: true,
    log,
    recordEvent: vi.fn(),
  });
  const handler = new PullRequestActionHandler(async () => service);
  return { handler, provider, log };
}

function post(path: "close" | "merge", body: unknown): Request {
  return new Request(`https://control-plane.local/internal/${path}-pr`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("internal close-pr route", () => {
  it("answers 400 for a body that is not JSON", async () => {
    const { handler, provider } = handlerWith();
    const response = await handler.closePr(post("close", "not json"), {} as Logger);
    expect(response.status).toBe(400);
    expect(provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("answers 200 with the closed PR and the comment", async () => {
    const { handler, provider } = handlerWith({
      turn: {
        id: "turn-1",
        authorId: "slack:UMEMBER",
        source: "slack",
        content: "close #7 and add a comment: stale",
      },
    });
    const response = await handler.closePr(
      post("close", { pr: "7", comment: "stale" }),
      {} as Logger
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ prNumber: 7, state: "closed", commented: true });
    expect(provider.commentOnPullRequest).toHaveBeenCalledTimes(1);
  });
  it("answers 403 for a PR the message does not name", async () => {
    const { handler, provider } = handlerWith({
      turn: {
        id: "turn-1",
        authorId: "slack:UMEMBER",
        source: "slack",
        content: "close the old one",
      },
    });
    const response = await handler.closePr(post("close", { pr: "7" }), {} as Logger);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Close refused: your latest message does not ask to close a PR",
    });
    expect(provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("answers 403 when no message is being acted on", async () => {
    const { handler, provider } = handlerWith({ turn: null });
    const response = await handler.closePr(post("close", { pr: "7" }), {} as Logger);
    expect(response.status).toBe(403);
    expect(provider.closePullRequest).not.toHaveBeenCalled();
  });
});

describe("internal merge-pr route", () => {
  it("answers 200 for an unflagged base with checks green", async () => {
    const { handler, provider } = handlerWith({ baseBranch: "release-1.0" });
    const response = await handler.mergePr(
      post("merge", { pr: "7", method: "squash" }),
      {} as Logger
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ prNumber: 7, state: "merged" });
    expect(provider.mergePullRequest).toHaveBeenCalledTimes(1);
  });
  it("answers 403 with the owner message for a member on a flagged base", async () => {
    const { handler, provider } = handlerWith({
      turn: { id: "turn-1", authorId: "slack:UMEMBER", source: "slack", content: "merge #7" },
      baseBranch: "pre-production",
    });
    const response = await handler.mergePr(post("merge", { pr: "7" }), {} as Logger);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Only an owner can merge into pre-production.",
    });
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("answers 409 while checks are pending", async () => {
    const { handler, provider } = handlerWith({
      turn: { id: "turn-1", authorId: "slack:UMEMBER", source: "slack", content: "merge #7" },
      mergeableState: null,
    });
    const response = await handler.mergePr(post("merge", { pr: "7" }), {} as Logger);
    expect(response.status).toBe(409);
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("answers 403 when the message does not ask to merge", async () => {
    const { handler, provider } = handlerWith({
      turn: { id: "turn-1", authorId: "slack:UOWNER", source: "slack", content: "close #7" },
    });
    const response = await handler.mergePr(post("merge", { pr: "7" }), {} as Logger);
    expect(response.status).toBe(403);
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("answers 400 for an unknown merge method", async () => {
    const { handler, provider } = handlerWith();
    const response = await handler.mergePr(
      post("merge", { pr: "7", method: "force" }),
      {} as Logger
    );
    expect(response.status).toBe(400);
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
});
