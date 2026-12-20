import { describe, expect, it, vi } from "vitest";
import { parsePitPolicy } from "../pit/policy";
import type { Logger } from "../logger";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import { PullRequestActionService, type PinnedTurn } from "./pull-request-actions";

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
  options: { opened?: number[]; mergeEnabled?: boolean; baseBranch?: string } = {}
) {
  const provider = {
    getPullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { baseBranch: options.baseBranch ?? "release-1.0" })
    ),
    getPullRequestMergeState: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, { baseBranch: options.baseBranch ?? "release-1.0" }),
      mergeableState: "clean",
    })),
    listPullRequestCommentBodies: vi.fn(async () => []),
    commentOnPullRequest: vi.fn(async () => undefined),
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
    turn,
    requesterLabel: "Saran",
    openedByThisSession: () =>
      (options.opened ?? []).map((number) => ({ repoOwner: "acme", repoName: "web", number })),
    pitPolicy: policy,
    outboundSecrets: [],
    owners: ["UOWNER"],
    mergeEnabled: options.mergeEnabled ?? true,
    log,
    recordEvent: vi.fn(),
  });
  return { service, provider, log };
}

const turnWith = (content: string, authorId = "slack:UOWNER"): PinnedTurn => ({
  id: "turn-1",
  authorId,
  content,
  source: "slack",
  intentText: content,
});

describe("merge target is the PR the text names", () => {
  it("refuses 'merge 99' when the session opened PR 7", async () => {
    const h = harness(turnWith("merge 99"), { opened: [7] });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("refuses 'merge 99 into main' when the session opened PR 7", async () => {
    const h = harness(turnWith("merge 99 into main"), { opened: [7], baseBranch: "main" });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("merges the session PR on the pronoun 'it'", async () => {
    const h = harness(turnWith("merge it"), { opened: [7] });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("merges the session PR on 'the PR' with no number", async () => {
    const h = harness(turnWith("merge the PR"), { opened: [7] });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("refuses the pronoun when this session did not open the PR", async () => {
    const h = harness(turnWith("merge it"), { opened: [] });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });
  it("merges a PR the text names even when another PR was opened", async () => {
    const h = harness(turnWith("merge 7"), { opened: [9] });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
});

describe("merge master switch", () => {
  it("refuses every merge while merging is not enabled, before any GitHub call", async () => {
    const h = harness(turnWith("merge 7"), { mergeEnabled: false });
    const result = await h.service.mergePullRequest({ pr: "7" });
    expect(result).toEqual({ kind: "error", status: 403, error: "Merging is not enabled yet" });
    expect(h.provider.getPullRequestMergeState).not.toHaveBeenCalled();
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    expect(h.log.warn).toHaveBeenCalledWith(
      "pit.pr_merge_refused",
      expect.objectContaining({ reason_code: "merge_disabled" })
    );
  });
  it("merges when enabled", async () => {
    const h = harness(turnWith("merge 7"), { mergeEnabled: true });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
  });
  it("leaves close unaffected while merging is off", async () => {
    const h = harness(turnWith("close 7"), { mergeEnabled: false });
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "ok",
      state: "closed",
    });
  });
});

describe("two PRs in one request", () => {
  it("refuses a close that names a second PR outside its comment", async () => {
    const h = harness(turnWith("close 7 then 8"));
    expect(await h.service.closePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.closePullRequest).not.toHaveBeenCalled();
  });
  it("refuses a merge that names two PRs", async () => {
    const h = harness(turnWith("merge 7 8"));
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
});
