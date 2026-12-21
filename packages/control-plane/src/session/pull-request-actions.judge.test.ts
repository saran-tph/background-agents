import { describe, expect, it, vi } from "vitest";
import { parsePitPolicy } from "../pit/policy";
import { IntentJudge, NO_CHANNEL_CONTEXT } from "../pit/intent-judge";
import type { JudgeBudget } from "../pit/intent-judge";
import type { Logger } from "../logger";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import type { TextCompletion } from "../llm/text-completion";
import {
  PullRequestActionService,
  type PinnedTurn,
  type PullRequestActionDeps,
} from "./pull-request-actions";

const NOW = Date.parse("2026-05-01T12:00:00Z");

const policy = parsePitPolicy(
  JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "develop",
        protectedBranches: ["release"],
        noMergeBranches: ["main"],
        admins: [],
      },
    },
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
    baseBranch: "main",
    headSha: "sha-7",
    repoOwner: "acme",
    repoName: "web",
    ...overrides,
  };
}

const ownerTurn = (content: string, overrides: Partial<PinnedTurn> = {}): PinnedTurn => ({
  id: "turn-now",
  authorId: "slack:UOWNER",
  content,
  source: "slack",
  intentText: content,
  ...overrides,
});

const approval = JSON.stringify({
  asksToMerge: true,
  prNumber: 12,
  baseNamed: null,
  quote: "ship it to main",
  baseQuote: "ship it to main",
  confidence: "high",
  clarification: null,
});

const allowAll: JudgeBudget = { admit: () => "ok" };

function judgeFor(complete: TextCompletion): IntentJudge {
  return new IntentJudge({ complete, budget: allowAll, channelContext: NO_CHANNEL_CONTEXT });
}

function harness(options: {
  turn: PinnedTurn | null;
  judge?: IntentJudge;
  mergeEnabled?: boolean;
  opened?: Array<{ repoOwner: string; repoName: string; number: number; openedAt?: number }>;
  baseBranch?: string;
}) {
  const base = { baseBranch: options.baseBranch ?? "main" };
  const provider = {
    getPullRequest: vi.fn(async (config: { number: number }) => snapshot(config.number, base)),
    getPullRequestMergeState: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, base),
      mergeableState: "clean",
    })),
    listPullRequestCommentBodies: vi.fn(async () => []),
    commentOnPullRequest: vi.fn(async () => undefined),
    closePullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { ...base, lifecycleState: "closed" })
    ),
    mergePullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { ...base, lifecycleState: "merged" })
    ),
  };
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: () => log,
  } as unknown as Logger;
  const recordEvent = vi.fn();
  const openedSpy = vi.fn(() => options.opened ?? []);
  const deps: PullRequestActionDeps = {
    sessionId: "session-1",
    sourceControlProvider: provider as unknown as SourceControlProvider,
    resolveCredentialScope: async () => ({ kind: "repositories", repositoryIds: [1] }),
    getSessionRepositories: () => [{ repoOwner: "acme", repoName: "web" }],
    turn: options.turn,
    requesterLabel: "Saran",
    openedByThisSession: openedSpy,
    now: () => NOW,
    pitPolicy: policy,
    outboundSecrets: [],
    owners: ["UOWNER"],
    mergeEnabled: options.mergeEnabled ?? true,
    log,
    recordEvent,
    intentJudge: options.judge,
  };
  return { service: new PullRequestActionService(deps), provider, recordEvent, openedSpy };
}

describe("judge approves a soft refusal from the current message", () => {
  it("merges an owner's PR is good to go, ship it to main on the flagged base", async () => {
    const complete = vi.fn(async () => approval);
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: judgeFor(complete),
    });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({ kind: "ok", state: "merged", prNumber: 12 });
    expect(h.provider.mergePullRequest).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(h.recordEvent).toHaveBeenCalledWith(
      "pit.judge_used",
      expect.objectContaining({ decision: "approved", prNumber: 12 })
    );
  });

  it("closes a PR named in the same message", async () => {
    const complete = vi.fn(async () =>
      JSON.stringify({
        asksToClose: true,
        prNumber: 12,
        baseNamed: null,
        quote: "close it",
        baseQuote: null,
        confidence: "high",
        clarification: null,
      })
    );
    const h = harness({
      turn: ownerTurn("PR 12 is a dead end, close it"),
      judge: judgeFor(complete),
    });
    const result = await h.service.closePullRequest({ pr: "12" });
    expect(result).toMatchObject({ kind: "ok", state: "closed" });
    expect(h.provider.closePullRequest).toHaveBeenCalledTimes(1);
  });
});

describe("hard refusals never reach the judge", () => {
  const cases: Array<{
    name: string;
    turn: PinnedTurn;
    mergeEnabled?: boolean;
  }> = [
    { name: "negation", turn: ownerTurn("don't merge it") },
    { name: "question", turn: ownerTurn("merge it?") },
    {
      name: "label refusal",
      turn: ownerTurn("merge it <https://example.com|don't>"),
    },
    {
      name: "member on a flagged base",
      turn: ownerTurn("yeah ship PR 12 to main please", { authorId: "slack:UMEMBER" }),
    },
    { name: "merge disabled", turn: ownerTurn("merge it"), mergeEnabled: false },
    {
      name: "non-human turn",
      turn: ownerTurn("merge it", { source: "github", authorId: "github-bot" }),
    },
    { name: "conditional", turn: ownerTurn("merge it if CI passes") },
  ];

  it.each(cases)("does not consult the judge for $name", async (testCase) => {
    const complete = vi.fn(async () => approval);
    const h = harness({
      turn: testCase.turn,
      judge: judgeFor(complete),
      mergeEnabled: testCase.mergeEnabled,
    });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({ kind: "error" });
    expect(complete).not.toHaveBeenCalled();
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a 100k-character message before any model call, quickly", async () => {
    const complete = vi.fn(async () => approval);
    const h = harness({ turn: ownerTurn("merge it ".repeat(12_500)), judge: judgeFor(complete) });
    const started = performance.now();
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(performance.now() - started).toBeLessThan(50);
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("judge decides base mismatch and multiple bases", () => {
  it("refuses merge PR 12 into develop for real base main through the judge", async () => {
    const complete = vi.fn(async () =>
      JSON.stringify({
        asksToMerge: true,
        prNumber: 12,
        baseNamed: "develop",
        quote: "merge PR 12 into develop",
        baseQuote: null,
        confidence: "high",
        clarification: null,
      })
    );
    const h = harness({ turn: ownerTurn("merge PR 12 into develop"), judge: judgeFor(complete) });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({
      kind: "error",
      error: expect.stringMatching(/^Hint: /),
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

describe("judge refusal keeps the original refusal as a hint", () => {
  it("returns the original refusal with a Hint prefix when the judge does not approve", async () => {
    const complete = vi.fn(async () => approval.replace('"high"', '"low"'));
    const h = harness({ turn: ownerTurn("merge it"), judge: judgeFor(complete) });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toEqual({
      kind: "error",
      status: 403,
      error: expect.stringMatching(/^Hint: Merge refused: your message does not name this PR/),
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    expect(h.recordEvent).toHaveBeenCalledWith(
      "pit.judge_used",
      expect.objectContaining({ decision: "refused", reason: "low_confidence" })
    );
  });

  it("keeps the original refusal text with no judge configured", async () => {
    const h = harness({ turn: ownerTurn("merge it") });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({
      kind: "error",
      error: expect.stringMatching(
        /^Merge refused: your message does not name this PR, and this session did not open it/
      ),
    });
    expect(h.recordEvent).not.toHaveBeenCalledWith("pit.judge_used", expect.anything());
  });

  it("does not let an approval skip the checks gate", async () => {
    const complete = vi.fn(async () => approval);
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: judgeFor(complete),
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12),
      mergeableState: "blocked",
    });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({ kind: "error", status: 409 });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

describe("merge naming read stays identical on the flag-unset path", () => {
  it("does not read the session's opened PRs when the ask check already refused", async () => {
    const h = harness({ turn: ownerTurn("don't merge it") });
    await h.service.mergePullRequest({ pr: "12" });
    expect(h.openedSpy).not.toHaveBeenCalled();
  });
});

const WORDS = [
  "scrap",
  "forget",
  "standby",
  "pause",
  "defer",
  "deferred",
  "abort",
  "revert",
  "rollback",
  "undo",
  "avoid",
  "instead",
  "rather",
  "alternatively",
  "prefer",
  "except",
  "besides",
  "excluding",
  "apart",
  "nvm",
];

describe("strict gate refuses hold and retraction words for owner and member", () => {
  const roles = [
    { role: "owner", authorId: "slack:UOWNER" },
    { role: "member", authorId: "slack:UMEMBER" },
  ];
  it.each(roles.flatMap((r) => WORDS.map((word) => ({ ...r, word }))))(
    "refuses merge PR 12 $word it for $role",
    async ({ authorId, word }) => {
      const h = harness({ turn: ownerTurn(`merge PR 12 ${word} it`, { authorId }) });
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
      expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );
  it.each([
    ["merge PR 12. Scrap that.", "slack:UOWNER"],
    ["merge PR 12. Scrap that.", "slack:UMEMBER"],
    ["merge PR 12 or keep it open", "slack:UOWNER"],
    ["merge PR 12 or keep it open", "slack:UMEMBER"],
  ])("refuses %j for %s without the judge", async (text, authorId) => {
    const h = harness({ turn: ownerTurn(text, { authorId }) });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
  it("keeps merge PR 12 into main please merging for the owner", async () => {
    const h = harness({ turn: ownerTurn("merge PR 12 into main please") });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
});

describe("judge exact strings on the real merge path", () => {
  const approving = (quote: string, baseQuote: string | null, baseNamed: string | null = null) =>
    vi.fn(async () =>
      JSON.stringify({
        asksToMerge: true,
        prNumber: 12,
        baseNamed,
        quote,
        baseQuote,
        confidence: "high",
        clarification: null,
      })
    );

  it.each(["slack:UOWNER", "slack:UMEMBER"])(
    "refuses PR 12 is blocked. merge it on develop for %s even when the judge approves",
    async (authorId) => {
      const complete = approving("merge it", null);
      const h = harness({
        turn: ownerTurn("PR 12 is blocked. merge it", { authorId }),
        judge: judgeFor(complete),
        baseBranch: "develop",
      });
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
      expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );

  it.each(["slack:UOWNER", "slack:UMEMBER"])(
    "refuses merge PR 12. Main is green. for %s with a judge that quotes Main",
    async (authorId) => {
      const complete = approving("merge PR 12", "Main");
      const h = harness({
        turn: ownerTurn("merge PR 12. Main is green.", { authorId }),
        judge: judgeFor(complete),
      });
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
      expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );

  it.each(["slack:UOWNER", "slack:UMEMBER"])(
    "refuses merge PR 12. Main is blocked on review. for %s with a judge that quotes Main",
    async (authorId) => {
      const complete = approving("merge PR 12", "Main");
      const h = harness({
        turn: ownerTurn("merge PR 12. Main is blocked on review.", { authorId }),
        judge: judgeFor(complete),
      });
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
      expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );
});

describe("judge drift check before the merge", () => {
  it("refuses when the PR is retargeted between validation and merge", async () => {
    const complete = vi.fn(async () =>
      JSON.stringify({
        asksToMerge: true,
        prNumber: 12,
        baseNamed: null,
        quote: "ship it to main",
        baseQuote: "ship it to main",
        confidence: "high",
        clarification: null,
      })
    );
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: judgeFor(complete),
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12),
      mergeableState: "clean",
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12, { baseBranch: "develop" }),
      mergeableState: "clean",
    });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result).toMatchObject({
      kind: "error",
      status: 409,
      error: expect.stringMatching(/^Hint: PR #12 changed while the judge ran/),
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

const HOLD_PHRASE_CASES = [
  "stand by",
  "standby",
  "second thought",
  "keep it open",
  "keep open",
  "or keep",
  "scrap that",
  "scrap it",
  "scrap this",
  "forget it",
  "forget that",
  "forget about it",
  "never mind",
  "hold on",
  "hold off",
  "on hold",
  "hang on",
  "ask me first",
  "ask me before",
  "next week",
  "this evening",
  "in an hour",
  "after lunch",
  "when i say",
  "wait for me",
  "tomorrow",
  "tonight",
  "soon",
  "later",
  "instead",
  "rather",
  "alternatively",
  "avoid",
  "forget",
  "nvm",
  "undo it",
  "undo this",
  "undo that",
  "undo the merge",
  "abort it",
  "abort this",
  "abort that",
  "abort the merge",
  "revert it",
  "revert this",
  "revert that",
  "revert the merge",
  "rollback it",
  "rollback this",
  "rollback that",
  "rollback the merge",
  "pause it",
  "pause this",
  "pause that",
  "pause the merge",
  "cancel it",
  "cancel this",
  "cancel that",
  "cancel the merge",
  "stop it",
  "stop this",
  "stop that",
  "stop the merge",
];

describe("strict gate refuses each hold phrase for owner and member", () => {
  const roles = [
    { role: "owner", authorId: "slack:UOWNER" },
    { role: "member", authorId: "slack:UMEMBER" },
  ];
  it.each(roles.flatMap((r) => HOLD_PHRASE_CASES.map((phrase) => ({ ...r, phrase }))))(
    "refuses merge PR 12 $phrase for $role",
    async ({ authorId, phrase }) => {
      const h = harness({ turn: ownerTurn(`merge PR 12 ${phrase}`, { authorId }) });
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
      expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );
});

describe("benign sentences still merge on a non-flagged base", () => {
  it.each([
    "merge PR 12 into develop, the revert is fixed now",
    "merge PR 12 into develop, the rollback plan is in the PR",
    "merge PR 12 into develop. Except for the flaky test, all green.",
    "merge PR 12 into develop, the abort path is covered by tests",
    "merge PR 12 into develop, the scrap was already removed",
    "merge PR 12 into develop, the prefer-rebase option is fine",
  ])("merges %j", async (text) => {
    const h = harness({ turn: ownerTurn(text), baseBranch: "develop" });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
  });
});

describe("judge drift check covers state and checks", () => {
  const approvingJudge = () =>
    judgeFor(
      vi.fn(async () =>
        JSON.stringify({
          asksToMerge: true,
          prNumber: 12,
          baseNamed: null,
          quote: "ship it to main",
          baseQuote: "ship it to main",
          confidence: "high",
          clarification: null,
        })
      )
    );

  it("refuses when the checks turn blocked while the judge runs", async () => {
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: approvingJudge(),
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12),
      mergeableState: "clean",
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12),
      mergeableState: "blocked",
    });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      error: expect.stringMatching(/^Hint: PR #12 changed while the judge ran/),
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses when the PR is closed while the judge runs", async () => {
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: approvingJudge(),
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12),
      mergeableState: "clean",
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12, { lifecycleState: "closed" }),
      mergeableState: "clean",
    });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses when the PR becomes a draft while the judge runs", async () => {
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: approvingJudge(),
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12),
      mergeableState: "clean",
    });
    h.provider.getPullRequestMergeState.mockResolvedValueOnce({
      ...snapshot(12, { isDraft: true }),
      mergeableState: "clean",
    });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "error" });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("answers a 403 original refusal when recording the judge outcome throws", async () => {
    const h = harness({
      turn: ownerTurn("PR 12 is good to go, ship it to main"),
      judge: approvingJudge(),
    });
    h.recordEvent.mockImplementation(() => {
      throw new Error("event store down");
    });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

describe("judge refusals before the model keep the original text", () => {
  const naming =
    /^Merge refused: your message does not name this PR, and this session did not open it/;

  it("returns the original text when the budget throws", async () => {
    const judge = new IntentJudge({
      complete: vi.fn(async () => "{}"),
      budget: {
        admit: () => {
          throw new Error("storage");
        },
      },
      channelContext: NO_CHANNEL_CONTEXT,
    });
    const h = harness({ turn: ownerTurn("merge it"), judge });
    expect(await h.service.mergePullRequest({ pr: "12" })).toEqual({
      kind: "error",
      status: 403,
      error: expect.stringMatching(naming),
    });
  });

  it("returns the original text when the channel context throws", async () => {
    const judge = new IntentJudge({
      complete: vi.fn(async () => "{}"),
      budget: allowAll,
      channelContext: {
        contextFor: async () => {
          throw new Error("store down");
        },
      },
    });
    const h = harness({ turn: ownerTurn("merge it"), judge });
    expect(await h.service.mergePullRequest({ pr: "12" })).toEqual({
      kind: "error",
      status: 403,
      error: expect.stringMatching(naming),
    });
  });

  it("returns the original text when the budget refuses", async () => {
    const judge = new IntentJudge({
      complete: vi.fn(async () => "{}"),
      budget: { admit: () => "session_hour_limit" },
      channelContext: NO_CHANNEL_CONTEXT,
    });
    const h = harness({ turn: ownerTurn("merge it"), judge });
    expect(await h.service.mergePullRequest({ pr: "12" })).toEqual({
      kind: "error",
      status: 403,
      error: expect.stringMatching(naming),
    });
  });
});
