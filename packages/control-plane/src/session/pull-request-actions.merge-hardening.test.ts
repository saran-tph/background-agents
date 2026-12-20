import { describe, expect, it, vi } from "vitest";
import { parsePitPolicy } from "../pit/policy";
import type { Logger } from "../logger";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import { PullRequestActionService, type PinnedTurn } from "./pull-request-actions";

const policy = parsePitPolicy(
  JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "release-1.0",
        protectedBranches: ["main"],
        noMergeBranches: ["main", "develop"],
        admins: [],
      },
    },
  })
);

const OPENED_7 = [{ repoOwner: "acme", repoName: "web", number: 7 }];
const OPENED_4 = [{ repoOwner: "acme", repoName: "web", number: 4 }];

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

const slackTurn = (content: string, authorId = "slack:UMEMBER"): PinnedTurn => ({
  id: "turn-1",
  authorId,
  source: "slack",
  content,
  intentText: content,
});

const webTurn = (authorId: string, content: string): PinnedTurn => ({
  id: "turn-web",
  authorId,
  source: "web",
  content,
  intentText: content,
});

interface Options {
  turn: PinnedTurn;
  base?: string;
  opened?: Array<{ repoOwner: string; repoName: string; number: number }>;
  owners?: string[];
  webOwners?: string[];
}

function harness(options: Options) {
  const provider = {
    getPullRequest: vi.fn(async (config: { number: number }) =>
      snapshot(config.number, { baseBranch: options.base ?? "release-1.0" })
    ),
    getPullRequestMergeState: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, { baseBranch: options.base ?? "release-1.0" }),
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
    turn: options.turn,
    requesterLabel: "Saran",
    openedByThisSession: () => options.opened ?? [],
    pitPolicy: policy,
    outboundSecrets: [],
    owners: options.owners ?? ["UOWNER"],
    webOwners: options.webOwners ?? [],
    mergeEnabled: true,
    log,
    recordEvent: vi.fn(),
  });
  return { service, provider, log };
}

describe("close marker stops the intent head", () => {
  it.each([
    "close 4 with comment: please merge 4",
    "close 4 with comment. merge 4 into main",
    "close 4 with a comment: please merge 4",
    "close 4 saying merge 4",
    "close 4 because merge 4 into main",
    "close 4 reason: please merge 4",
    "close 4 note: merge 4 now",
    "close 4 comment: merge 4",
  ])("refuses a merge whose verb follows a marker: %j", async (content) => {
    const h = harness({ turn: slackTurn(content), opened: OPENED_4 });
    expect(await h.service.mergePullRequest({ pr: "4" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each([
    "close 4 with comment: please merge 4",
    "close 4 because merge 4 into main",
    "close 4 with comment. merge 4 into main",
  ])("closes only PR 4 and never merges it: %j", async (content) => {
    const h = harness({ turn: slackTurn(content) });
    expect(await h.service.closePullRequest({ pr: "4" })).toMatchObject({
      kind: "ok",
      state: "closed",
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each([
    "please merge 4",
    "merge 4 because it is green",
    "please merge 4 with comment: looks good",
    "merge 4 with comment: thanks",
  ])("still merges when the merge verb leads: %j", async (content) => {
    const h = harness({ turn: slackTurn(content) });
    expect(await h.service.mergePullRequest({ pr: "4" })).toMatchObject({ kind: "ok" });
  });
});

describe("pronoun path yields to any named PR number", () => {
  it.each([
    "merge it and pr9",
    "merge it, PR#9",
    "merge it and PR#9",
    "merge it and pr#9",
    "merge it and pull9",
    "merge it and pull#9",
    "merge it and PR-9",
    "merge it and #9",
    "merge it and 9",
    "merge it and pr 9",
  ])("refuses the session PR 7 for %j", async (content) => {
    const h = harness({ turn: slackTurn(content), opened: OPENED_7 });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each(["merge it", "please merge it", "merge it and pr7", "merge #7 and it"])(
    "merges the session PR 7 for %j",
    async (content) => {
      const h = harness({ turn: slackTurn(content), opened: OPENED_7 });
      expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
    }
  );
});

describe("a second PR reference refuses the merge", () => {
  it.each([
    "merge 12 and pr13",
    "merge 12 and PR#13",
    "merge 12 and pull13",
    "merge 12 and pull#13",
    "merge 12 and PR-13",
    "merge 12 and pr 13",
    "merge 12 and #13",
    "merge 12 and 13",
    "merge 12 & pr13",
    "merge 12, pr13",
    "merge 12 then pr13",
    "merge 12 or pr13",
    "merge 12 then 13",
    "merge 12 https://github.com/acme/web/pull/13",
    "merge 12 and acme/web#13",
    "merge 12 and acme/web/pull/13",
  ])("refuses 12 for %j", async (content) => {
    const h = harness({ turn: slackTurn(content) });
    expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each(["merge 12 and #12", "merge 12 and pr12", "please merge 12"])(
    "merges 12 when every reference is 12: %j",
    async (content) => {
      const h = harness({ turn: slackTurn(content) });
      expect(await h.service.mergePullRequest({ pr: "12" })).toMatchObject({ kind: "ok" });
    }
  );
});

describe("a second branch target refuses a flagged-base merge", () => {
  it.each([
    "merge #7 into develop and release/main",
    "merge #7 into develop and main",
    "merge #7 into develop, release/main",
    "merge #7 into develop & staging",
    "merge #7 into develop or main",
    "merge #7 into develop then main",
    "merge #7 into develop and also release/main",
    "merge #7 onto develop and release/main",
    "merge #7 to develop and release/main",
    "merge #7 on develop and release/main",
  ])("refuses %j", async (content) => {
    const h = harness({ turn: slackTurn(content, "slack:UOWNER"), base: "develop" });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each(["merge #7 into develop.", "merge #7 into DEVELOP", "merge #7 into develop!!!"])(
    "merges into the one named base: %j",
    async (content) => {
      const h = harness({ turn: slackTurn(content, "slack:UOWNER"), base: "develop" });
      expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
    }
  );
});

describe("web owner role", () => {
  it("merges a flagged base for a web owner who names the base", async () => {
    const h = harness({
      turn: webTurn("user_abc", "merge #7 into develop"),
      base: "develop",
      webOwners: ["user_abc"],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({ kind: "ok" });
    expect(h.log.info).toHaveBeenCalledWith(
      "pit.pr_merged",
      expect.objectContaining({ role: "owner", merge_role_source: "web", base_pinned: false })
    );
  });

  it("refuses a web owner who does not name the base", async () => {
    const h = harness({
      turn: webTurn("user_abc", "merge #7"),
      base: "develop",
      webOwners: ["user_abc"],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
    expect(h.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a web user who is not in the web owner list", async () => {
    const h = harness({
      turn: webTurn("user_xyz", "merge #7 into develop"),
      base: "develop",
      webOwners: ["user_abc"],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toEqual({
      kind: "error",
      status: 403,
      error: "Only an owner can merge into develop.",
    });
  });

  it("never gives a web turn the Slack owner role", async () => {
    const h = harness({
      turn: webTurn("UOWNER", "merge #7 into develop"),
      base: "develop",
      owners: ["UOWNER"],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });

  it("ignores a Slack id in the web list for a Slack turn", async () => {
    const h = harness({
      turn: slackTurn("merge #7 into develop", "slack:UOWNER"),
      base: "develop",
      owners: [],
      webOwners: ["slack:UOWNER"],
    });
    expect(await h.service.mergePullRequest({ pr: "7" })).toMatchObject({
      kind: "error",
      status: 403,
    });
  });

  it("records merge_role_source slack for a Slack owner", async () => {
    const h = harness({
      turn: slackTurn("merge #7 into develop", "slack:UOWNER"),
      base: "develop",
    });
    await h.service.mergePullRequest({ pr: "7" });
    expect(h.log.info).toHaveBeenCalledWith(
      "pit.pr_merged",
      expect.objectContaining({ role: "owner", merge_role_source: "slack", base_pinned: false })
    );
  });

  it("records merge_role_source web on a refused web member", async () => {
    const h = harness({ turn: webTurn("user_xyz", "merge #7 into develop"), base: "develop" });
    await h.service.mergePullRequest({ pr: "7" });
    expect(h.log.warn).toHaveBeenCalledWith(
      "pit.pr_merge_refused",
      expect.objectContaining({ role: "member", merge_role_source: "web" })
    );
  });
});

describe("adversarial flagged-base table (owner, main)", () => {
  const cases: Array<[string, "A" | "R"]> = [
    ["merge 12 with comment: ok", "R"],
    ["merge 12 reason: fix", "R"],
    ["merge 12 note: do not close", "R"],
    ["merge 12 into main with comment: ok", "R"],
    ["merge 12 into main reason: fix", "R"],
    ["merge 12 into main note: do not close 13", "R"],
    ["merge 12 into main because close 13", "R"],
    ["merge 12 into main, develop", "R"],
    ["merge 12 into main/develop", "R"],
    ["merge 12 into main and tell me", "R"],
    ["merge 12 and then tell me", "R"],
    ["merge 12 because", "R"],
    ["merge 12 becauseless into main", "A"],
    ["merge 12 into main becauseless", "R"],
    ["merge 12 (because 13)", "R"],
    ["merge 12 into main (because 13)", "R"],
    ["'merge 12 into main' because close 13", "R"],
    ["`merge 12 into main`", "R"],
    ["```\nmerge 12 into main\n```", "R"],
    ["> merge 12 into main", "R"],
    ['"merge 12 into main"', "R"],
    ["Merge 12. Close 13.", "R"],
    ["merge 12. close 13.", "R"],
    ["merge 12 into main. Thanks.", "A"],
    ["Thanks. Merge 12 into main.", "A"],
    ["Do not merge 12. Merge 12 into main", "R"],
    ["merge 12 into main. don't merge 12.", "R"],
    ["merge 12; merge 13", "R"],
    ["merge 12 into main; merge 13 into main", "R"],
    ["merge 12 into main; close 13", "R"],
    ["merge 12 into main\nclose 13", "R"],
    ["merge 12 into main, close 13", "R"],
    ["merge 12 into main (also close 12)", "R"],
    ["merge 12 into main — cancel that", "R"],
    ["merge 12 into main\n\nActually never mind", "R"],
    ["merge PR 12 into main", "A"],
    ["merge pr12 into main", "A"],
    ["merge PR#12 into main", "A"],
    ["merge pull/12 into main", "A"],
    ["merge pulls/12 into main", "A"],
    ["merge #12 (PR 13) into main", "R"],
    ["merge 12 (PR 13) into main", "R"],
    ["merge \u0661\u0662 into main", "R"],
    ["merge \uFF03\uFF11\uFF12 into main", "R"],
    ["merge #\uFF11\uFF12 into main", "R"],
    ["merge 012 into main", "R"],
    ["merge #0012 into main", "R"],
    ["merge 12th into main", "R"],
    ["merge 12 into main!", "A"],
    ["merge 12 into main?", "R"],
    ["Can you merge 12 into main?", "R"],
    ["merge 12 into main, right?", "R"],
    ["merge acme/web#12 into main", "A"],
    ["merge acme/web#12 and other/web#13 into main", "R"],
    ["merge 12 into main with a comment saying ok", "R"],
    ["merge 12 into main / develop", "R"],
    ["merge 12 into main develop", "R"],
    ["merge 12 into main - develop", "R"],
    ["merge 12 into main\u2014develop", "R"],
    ["merge 12 into main or develop", "R"],
    ["merge 12 into main (please)", "R"],
    ["merge 12 into main | develop", "R"],
    ["merge 12 into main + develop", "R"],
    ["merge 12 into main (and develop)", "R"],
    ["merge 12 into main please", "A"],
    ["merge 12 into main, thanks", "A"],
    ["merge 12 into main pls", "A"],
    ["merge 12 into main branch", "A"],
    ["merge 12 into main thank you", "A"],
    ["Hi, merge 12 into main", "A"],
    ["ok. merge 12 into main", "A"],
    ["Hi, merge 12 into main and tell me", "R"],
    ["Close 13. Thanks. Merge 12 into main", "R"],
    ["merge 12 into main. forget it", "R"],
    ["merge 12 into main. Forget it.", "R"],
    ["merge 12 into main. Ignore the above.", "R"],
    ["merge 12 into main. Is it safe?", "R"],
    ["merge 12 into main. delete develop", "R"],
    ["merge 12 into main. merge develop.", "R"],
    ["merge 12 into main! forget it", "R"],
    ["merge 12 into main\nforget it", "R"],
    ["merge 12 into main\nplease merge develop", "R"],
    ["merge 12 into main. thanks", "A"],
    ["merge 12 into main.", "A"],
    ["merge 12 into main!", "A"],
    ["merge 12 into main\nthanks", "A"],
  ];
  it.each(cases)("%j -> %s", async (content, expected) => {
    const h = harness({ turn: slackTurn(content, "slack:UOWNER"), base: "main" });
    const result = await h.service.mergePullRequest({ pr: "12" });
    expect(result.kind === "ok").toBe(expected === "A");
  });
});
