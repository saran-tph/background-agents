import { describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { Logger } from "../logger";
import { parsePitPolicy } from "../pit/policy";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import { createNodeSqlStorage } from "../node/sqlite-storage";
import { EventRepository } from "./event-repository";
import { MessageRepository } from "./message-repository";
import { PullRequestActionService, readPinnedTurn } from "./pull-request-actions";
import { SessionAttachmentRepository } from "./session-attachment-repository";
import { initSchema } from "./schema";

const OWNER = "slack:UOWNER";
const MEMBER = "slack:UMEMBER";
const NOW = 10_000_000_000;
const HOUR = 60 * 60 * 1000;
const PRONOUN_NO_PR =
  "Merge refused: your message does not name this PR, and this session did not open it for a pronoun";

const policy = parsePitPolicy(
  JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "develop",
        protectedBranches: ["release"],
        noMergeBranches: ["main", "production"],
        admins: [],
      },
    },
  })
);

interface Row {
  id: string;
  userId: string;
  source: string;
  content: string;
  status?: string;
  createdAt: number;
}

function repositoryFor(rows: Row[]): MessageRepository {
  const db = new DatabaseSync(":memory:");
  const sql = createNodeSqlStorage(db).sql;
  initSchema(sql);
  for (const userId of new Set(rows.map((row) => row.userId))) {
    sql.exec(
      "INSERT INTO participants (id, user_id, scm_name, joined_at) VALUES (?, ?, ?, 1)",
      `row-${userId}`,
      userId,
      userId
    );
  }
  for (const row of rows) {
    sql.exec(
      `INSERT INTO messages (id, author_id, content, source, status, created_at, author_text)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      `row-${row.userId}`,
      row.content,
      row.source,
      row.status ?? "completed",
      row.createdAt,
      row.content
    );
  }
  return new MessageRepository(
    sql,
    (closure) => closure(),
    new SessionAttachmentRepository(sql),
    new EventRepository(sql, (closure) => closure())
  );
}

function snapshot(number: number, base: string): PullRequestSnapshot {
  return {
    number,
    url: `https://github.com/acme/web/pull/${number}`,
    lifecycleState: "open",
    isDraft: false,
    headBranch: "feature/pilot",
    baseBranch: base,
    headSha: "sha-7",
    repoOwner: "acme",
    repoName: "web",
  };
}

interface Earlier {
  by?: string;
  source?: string;
  status?: string;
  ageMs?: number;
  content: string;
}

interface Attempt {
  current: string;
  by?: string;
  source?: string;
  base?: string;
  opened?: number[];
  openedAt?: number | null;
  openedList?: Array<{ number: number; openedAt: number }>;
  earlier?: Earlier[];
  pr: string;
}

async function attempt(input: Attempt) {
  const earlier: Row[] = (input.earlier ?? []).map((row, index) => ({
    id: `msg-earlier-${index}`,
    userId: row.by ?? MEMBER,
    source: row.source ?? "slack",
    content: row.content,
    status: row.status,
    createdAt: NOW - (row.ageMs ?? 60_000) + index,
  }));
  const current: Row = {
    id: "msg-current",
    userId: input.by ?? MEMBER,
    source: input.source ?? "slack",
    content: input.current,
    status: "processing",
    createdAt: NOW,
  };
  const repository = repositoryFor([...earlier, current]);
  const turn = readPinnedTurn(repository);
  const base = input.base ?? "main";
  const provider = {
    getPullRequest: vi.fn(async (config: { number: number }) => snapshot(config.number, base)),
    getPullRequestMergeState: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, base),
      mergeableState: "clean",
    })),
    mergePullRequest: vi.fn(async (config: { number: number }) => ({
      ...snapshot(config.number, base),
      lifecycleState: "merged" as const,
    })),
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
      input.openedList !== undefined
        ? input.openedList.map((entry) => ({ repoOwner: "acme", repoName: "web", ...entry }))
        : (input.opened ?? []).map((number) => ({
            repoOwner: "acme",
            repoName: "web",
            number,
            ...(input.openedAt === null ? {} : { openedAt: input.openedAt ?? NOW - 1000 }),
          })),
    now: () => NOW,
    pitPolicy: policy,
    outboundSecrets: [],
    owners: ["UOWNER"],
    mergeEnabled: true,
    log,
    recordEvent: vi.fn(),
  });
  const result = await service.mergePullRequest({ pr: input.pr });
  return { result, provider };
}

const refused = (error: string) => ({ kind: "error", status: 403, error });

describe("create a PR and merge it in one message", () => {
  it("merges the session-opened PR into a flagged base for the owner", async () => {
    const { result, provider } = await attempt({
      current: "create PR to main and merge it",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12, state: "merged" });
    expect(provider.mergePullRequest).toHaveBeenCalledTimes(1);
  });

  it("merges when the live message has context before the request", async () => {
    const { result } = await attempt({
      current:
        "@Pit https://pit-scratch.saran-05e.workers.dev/#/table in search box need X icon to clear search text. create PR to main and merge it",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok" });
  });

  it("merges an unflagged base for a member", async () => {
    const { result } = await attempt({
      current: "open a PR into feature/pilot, then merge it",
      base: "feature/pilot",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok" });
  });

  it.each([
    "don't create PR and merge it",
    "should I create a PR and merge it?",
    "if tests pass, create a PR and merge it",
    "Dave said create a PR and merge it",
  ])("refuses %j", async (current) => {
    const { result, provider } = await attempt({ current, by: OWNER, opened: [12], pr: "12" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a PR number in the same message that this session did not open", async () => {
    const { result, provider } = await attempt({
      current: "create PR to main and merge PR 99",
      by: OWNER,
      opened: [12],
      pr: "99",
    });
    expect(result).toEqual(
      refused(
        "Merge refused: this session did not open PR #99; in one message, merge only the PR you open"
      )
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a non-owner merging into a flagged base in the same message", async () => {
    const { result, provider } = await attempt({
      current: "create PR and merge it into production",
      by: MEMBER,
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(refused("Only an owner can merge into main."));
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a base the owner names that is not the PR's base", async () => {
    const { result, provider } = await attempt({
      current: "create PR to production and merge it",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(refused("Your message names production but the PR targets main"));
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a compound that names a different PR than the one passed", async () => {
    const { result, provider } = await attempt({
      current: "create PR and merge #10",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(
      refused('Merge refused: your message names PR #10, not #12; say "merge PR 10"')
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("merges a compound that names the same PR as the one passed", async () => {
    const { result } = await attempt({
      current: "create PR to main and merge #12",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("refuses a compound merge of a session PR opened more than 60 minutes ago", async () => {
    const { result, provider } = await attempt({
      current: "create PR to main and merge it",
      by: OWNER,
      opened: [12],
      openedAt: NOW - 2 * HOUR,
      pr: "12",
    });
    expect(result).toEqual(
      refused(
        "Merge refused: PR #12 was opened more than 60 minutes ago; open a new PR in this message, then merge it"
      )
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("refuses a re-emitted PR whose earliest opened time is over 60 minutes old", async () => {
    const { result, provider } = await attempt({
      current: "create PR to main and merge it",
      by: OWNER,
      openedList: [
        { number: 12, openedAt: NOW - 1000 },
        { number: 12, openedAt: NOW - 2 * HOUR },
      ],
      pr: "12",
    });
    expect(result).toEqual(
      refused(
        "Merge refused: PR #12 was opened more than 60 minutes ago; open a new PR in this message, then merge it"
      )
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("merges a duplicated PR whose earliest opened time is inside the window", async () => {
    const { result } = await attempt({
      current: "create PR to main and merge it",
      by: OWNER,
      openedList: [
        { number: 12, openedAt: NOW - 1000 },
        { number: 12, openedAt: NOW - 2000 },
      ],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("refuses a compound whose base word is a real mismatch, not merge", async () => {
    const { result, provider } = await attempt({
      current: "create PR to develop and merge #10",
      base: "release-1.0",
      opened: [10],
      pr: "10",
    });
    expect(result).toEqual(
      refused(
        'Your message names develop but the PR targets release-1.0; say "merge PR 10 into release-1.0"'
      )
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

describe("flagged and unflagged base rules for merge it", () => {
  it.each(["merge it. create PR to main", "merge it. Target main."])(
    "does not count main as named for %j",
    async (current) => {
      const { result, provider } = await attempt({ current, by: OWNER, opened: [12], pr: "12" });
      expect(result).toMatchObject({ kind: "error", status: 403 });
      expect(result).toHaveProperty(
        "error",
        expect.stringContaining("must be named in the same sentence as the merge")
      );
      expect(provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );

  it("merges a flagged base when the owner names it in the same message", async () => {
    const { result } = await attempt({
      current: "merge it into main",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("refuses an unflagged merge that names a base other than the PR's base", async () => {
    const { result, provider } = await attempt({
      current: "merge it into feature/pilot",
      base: "release-1.0",
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(
      refused(
        'Your message names feature/pilot but the PR targets release-1.0; say "merge PR 12 into release-1.0"'
      )
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("merges an unflagged merge that names the PR's own base", async () => {
    const { result } = await attempt({
      current: "merge it into release-1.0",
      base: "release-1.0",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("keeps the ask-to-merge refusal and says what to write next", async () => {
    const { result } = await attempt({ current: "fix the build", by: OWNER, pr: "12" });
    expect(result).toEqual(
      refused(
        'Merge refused: your latest message must ask to merge; say "merge PR <number>" or "create PR to <base> and merge it"'
      )
    );
  });
});

describe("bare merge it keeps the base pronoun rule", () => {
  it("merges the session-opened PR even when an earlier message named another PR", async () => {
    const { result } = await attempt({
      current: "merge it",
      base: "feature/pilot",
      earlier: [{ content: "look at #10" }],
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("refuses a PR the earlier message named when the session did not open it", async () => {
    const { result, provider } = await attempt({
      current: "merge it",
      base: "feature/pilot",
      earlier: [{ content: "look at #10" }],
      opened: [12],
      pr: "10",
    });
    expect(result).toEqual(refused(PRONOUN_NO_PR));
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("merges a session PR opened long ago, since the bare rule has no window", async () => {
    const { result } = await attempt({
      current: "merge it",
      base: "feature/pilot",
      opened: [7],
      openedAt: NOW - 2 * HOUR,
      pr: "7",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 7 });
  });

  it("refuses bare merge it when the session opened no PR", async () => {
    const { result } = await attempt({ current: "merge it", base: "feature/pilot", pr: "7" });
    expect(result).toEqual(refused(PRONOUN_NO_PR));
  });
});

const SLACK_LINK =
  "<https://pit-scratch.saran-05e.workers.dev/#/table|pit-scratch.saran-05e.workers.dev/#/table>";
const TABLE_TEXT = "in search box need X icon to clear search text.";

describe("slack-shaped messages reach the same merge decision", () => {
  it.each([
    `<@U0BOTID> ${SLACK_LINK} ${TABLE_TEXT} create PR to main and merge it`,
    `@Pit https://pit-scratch.saran-05e.workers.dev/#/table ${TABLE_TEXT} create PR to main and merge it`,
    "@Pit create PR to main and merge it",
  ])("merges for the owner: %j", async (current) => {
    const { result, provider } = await attempt({ current, by: OWNER, opened: [12], pr: "12" });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
    expect(provider.mergePullRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    `<@U0BOTID> ${SLACK_LINK} ${TABLE_TEXT} create PR to main and merge it`,
    "@Pit create PR to main and merge it",
  ])("refuses a member on the flagged base: %j", async (current) => {
    const { result, provider } = await attempt({ current, by: MEMBER, opened: [12], pr: "12" });
    expect(result).toEqual(refused("Only an owner can merge into main."));
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("merges an unflagged base named after a leading mention and a link", async () => {
    const { result } = await attempt({
      current: `<@U0BOTID> ${SLACK_LINK} create PR to feature/pilot and merge it`,
      by: OWNER,
      base: "feature/pilot",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("does not take a link label or URL path containing merge or main as a merge sentence", async () => {
    const { result } = await attempt({
      current:
        "<https://pit-scratch.saran-05e.workers.dev/#/merge|merge main> in search box. create PR to main and merge it",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });
});

describe("compound with several session PRs in the window", () => {
  const twoOpened = [
    { number: 12, openedAt: NOW - 1000 },
    { number: 13, openedAt: NOW - 30 * 60_000 },
  ];

  it.each([12, 13])("refuses pr %i and names both candidates", async (pr) => {
    const { result, provider } = await attempt({
      current: "create PR to main and merge it",
      by: OWNER,
      openedList: twoOpened,
      pr: String(pr),
    });
    expect(result).toEqual(refused("Merge refused: I opened #12 and #13 - tell me which to merge"));
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("merges a compound that names the PR it means, even with two candidates", async () => {
    const { result } = await attempt({
      current: "create PR to main and merge #12",
      by: OWNER,
      openedList: twoOpened,
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("merges the single in-window candidate when the other is older than the window", async () => {
    const { result } = await attempt({
      current: "create PR to main and merge it",
      by: OWNER,
      openedList: [
        { number: 12, openedAt: NOW - 1000 },
        { number: 13, openedAt: NOW - 2 * HOUR },
      ],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });
});

describe("flagged-base hints say what to write", () => {
  it("names the base and the next step when other words follow it", async () => {
    const { result, provider } = await attempt({
      current: "merge it into main today by noon",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(
      refused(
        'Merge refused: other words follow main in the merge sentence; say "merge PR 12 into main" on its own'
      )
    );
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it("names both bases when the owner names two", async () => {
    const { result } = await attempt({
      current: "merge it into main or develop",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(
      refused(
        'Merge refused: your message names more than one base (main, develop); say "merge PR 12 into main"'
      )
    );
  });
});

const SAYS_NOT =
  "Merge refused: A link or mention in your message says not to; say it again plainly";

describe("markup labels never authorise and never hide a refusal", () => {
  it.each([
    "merge <https://x|do not> PR 12 into main",
    "<@U0BOT|do not> merge PR 12 into main",
    "merge <https://x|do not> PR 12",
    "merge PR 12 <#C1|do not>",
    "merge PR 12 <!here|do not>",
    "merge PR 12 <https://x|do not>",
    "merge PR 12 <https://x|do not merge>",
    "merge <https://github.com/acme/web/pull/12|don't merge>",
    "merge PR 12 <https://x|cancel>",
    "merge PR 12 <https://x|not>",
    "merge PR 12 <https://x|never>",
    "merge PR 12 <https://x|don't>",
    "merge PR 12 <https://x|should I?>",
  ])("refuses an owner or member whose label says not to: %j", async (current) => {
    const owner = await attempt({
      current,
      by: OWNER,
      base: "feature/pilot",
      opened: [12],
      pr: "12",
    });
    expect(owner.result).toEqual(refused(SAYS_NOT));
    expect(owner.provider.mergePullRequest).not.toHaveBeenCalled();
    const member = await attempt({
      current,
      by: MEMBER,
      base: "feature/pilot",
      opened: [12],
      pr: "12",
    });
    expect(member.result).toEqual(refused(SAYS_NOT));
    expect(member.provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each([
    "<https://pit-scratch.saran-05e.workers.dev/#/table|main> in search box. create PR to main and merge it",
    "<https://pit-scratch.saran-05e.workers.dev/#/table|pit-scratch.saran-05e.workers.dev/#/table> in search box. create PR to main and merge it",
  ])("merges for the owner when a label is a host or a base name: %j", async (current) => {
    const { result } = await attempt({ current, by: OWNER, opened: [12], pr: "12" });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("merges the PR a link URL names and ignores a label that names another PR", async () => {
    const { result } = await attempt({
      current: "merge <https://github.com/acme/web/pull/10|PR 11> please",
      base: "feature/pilot",
      pr: "10",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 10 });
  });

  it("refuses a message over the length cap before it is normalised", async () => {
    const { result, provider } = await attempt({
      current: "merge PR 12 " + "a".repeat(4001),
      base: "feature/pilot",
      pr: "12",
    });
    expect(result).toEqual(refused("Merge refused: message too long for an action"));
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

const MEMBER_REFUSALS = [
  "merge <https://x|do not> PR 12",
  "merge PR 12 <#C1|do not>",
  "merge PR 12 <!here|do not>",
  "merge PR 12 <https://x|do not>",
  "merge PR 12 <https://x|do not merge>",
  "merge <https://github.com/acme/web/pull/12|don't merge>",
  "merge PR 12 <https://x|cancel>",
  "merge PR 12 <https://x|not>",
  "merge PR 12 <https://x|never>",
  "merge PR 12 <https://x|don't>",
  "merge PR 12 <https://x|should I?>",
  "merge PR 12 <do not> please",
  "merge PR 12 < not yet <https://x>",
  "merge PR 12 <do not <https://x>",
  "<@U0BOT> merge PR 12 <do not>",
  "merge PR 12 <https://x|do>n't",
  "merge PR 12 <https://x|do>nt",
  "merge PR 12 <https://x|do> n't",
  "merge PR 12 <https://x|>n't",
  "merge PR 12 <https://x|don&#39;t>",
  "merge PR 12 <https://x|nope>",
  "merge PR 12 <https://x|nah>",
  "merge PR 12 <https://x|unless CI fails>",
  "merge PR 12 <https://x|without>",
  "merge PR 12 <https://x|n0t>",
  "merge PR 12 n0t",
  "merge PR 12 don&#39;t",
  "merge PR 12 &lt;do not&gt;",
  "merge PR 12 do not&amp;",
  "merge PR 12 `<https://x|do not>`",
];

describe("markup and entity refusals close every evasion shape", () => {
  it.each(MEMBER_REFUSALS)("refuses for a member on an unflagged base: %j", async (current) => {
    const { result, provider } = await attempt({
      current,
      by: MEMBER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each(["merge <https://x|do not> PR 12 into main", "<@U0BOT|do not> merge PR 12 into main"])(
    "refuses for the owner on the flagged base: %j",
    async (current) => {
      const { result, provider } = await attempt({
        current,
        by: OWNER,
        base: "main",
        opened: [12],
        pr: "12",
      });
      expect(result).toEqual(refused(SAYS_NOT));
      expect(provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );

  it("names the markup refusal exactly for a label that says not to", async () => {
    const { result } = await attempt({
      current: "merge PR 12 <https://x|do not>",
      by: MEMBER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toEqual(refused(SAYS_NOT));
  });

  it.each(["merge PR 12 <https://x/not>", "merge PR 12 <https://x|>"])(
    "still merges a URL whose path or empty label holds no refusal: %j",
    async (current) => {
      const { result } = await attempt({
        current,
        by: MEMBER,
        base: "develop",
        opened: [12],
        pr: "12",
      });
      expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
    }
  );

  it("still merges a PR URL with an ignore-this label", async () => {
    const { result } = await attempt({
      current: "merge <https://github.com/acme/web/pull/10|ignore this> please",
      by: MEMBER,
      base: "develop",
      pr: "10",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 10 });
  });

  it("still merges the owner's real string with a hostname label", async () => {
    const { result } = await attempt({
      current:
        "<@U0BOTID> <https://pit-scratch.saran-05e.workers.dev/#/table|pit-scratch.saran-05e.workers.dev/#/table> in search box need X icon to clear search text. create PR to main and merge it",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });
});

describe("refusal words count only as standalone words", () => {
  it.each([
    ["merge PR 12 into not-found-page", "not-found-page"],
    ["merge PR 12 into feature/not-ready", "feature/not-ready"],
    ["merge PR 12 into staging-notes", "staging-notes"],
  ])("merges a branch whose name holds a refusal-looking piece: %j", async (current, base) => {
    const { result } = await attempt({ current, by: MEMBER, base, opened: [12], pr: "12" });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it.each([
    "merge PR 12 github.com/acme/not",
    "merge PR 12 https://x/not",
    "merge PR 12 snot",
    "merge PR 12 knot",
    "merge PR 12 another",
    "merge PR 12 maintenance",
    "merge PR 12. I know it's green",
    "merge PR 12. and notify me",
    "merge PR 12. note that it's green",
  ])("merges %j", async (current) => {
    const { result } = await attempt({
      current,
      by: MEMBER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it.each([
    "merge PR 12 do-not",
    "merge PR 12 DO-NOT",
    "merge PR 12 do-n0t",
    "merge PR 12 no-way",
    "merge PR 12 never-ever",
    "merge PR 12 n<!here>ot",
    "merge PR 12 &#110;ot",
    "merge PR 12 &#x6E;ot",
    "merge PR 12 &#78;O",
  ])("refuses a refusal word in its standalone form: %j", async (current) => {
    const { result, provider } = await attempt({
      current,
      by: MEMBER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });
});

const SEPARATOR_REFUSALS = [
  "merge PR 12 do_not",
  "merge PR 12 do-not-please",
  "merge PR 12 not-yet",
  "merge PR 12 not-now",
  "merge PR 12 NOT-NOW",
  "merge PR 12 never-mind",
  "merge PR 12 hold-on",
  "merge PR 12 wait-for-ci",
  "merge PR 12 if-green",
  "merge PR 12 can't-yet",
  "merge PR 12 maybe-later",
  "merge PR 12 without-ci",
  "merge PR 12 do-not-wait",
  "merge PR 12 not-yet-ready",
  "merge PR 12 do not-yet",
  "merge PR 12 not_yet",
  "merge PR 12 not\u2014yet",
  "merge PR 12 not/yet",
  "merge PR 12 do/don't",
  "merge PR 12 n-o-t",
  "merge PR 12 d-o-n-t",
];

describe("separators split refusal words in every non-identifier token", () => {
  it.each(SEPARATOR_REFUSALS)("refuses for a member on develop: %j", async (current) => {
    const { result, provider } = await attempt({
      current,
      by: MEMBER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each(SEPARATOR_REFUSALS)("refuses for the owner on main: %j", async (current) => {
    const { result, provider } = await attempt({ current, by: OWNER, opened: [12], pr: "12" });
    expect(result).toMatchObject({ kind: "error", status: 403 });
    expect(provider.mergePullRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["merge PR 12 into not-found-page", "not-found-page"],
    ["merge PR 12 into feature/not-ready", "feature/not-ready"],
    ["merge PR 12 into staging-notes", "staging-notes"],
  ])("merges a branch in the base slot for a member: %j", async (current, base) => {
    const { result } = await attempt({ current, by: MEMBER, base, opened: [12], pr: "12" });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it("merges a branch in the base slot for the owner", async () => {
    const { result } = await attempt({
      current: "merge PR 12 into feature/not-ready",
      by: OWNER,
      base: "feature/not-ready",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it.each([
    "merge PR 12 github.com/acme/not",
    "merge PR 12 https://x/not",
    "merge PR 12 snot",
    "merge PR 12 knot",
    "merge PR 12 another",
    "merge PR 12 maintenance",
    "merge PR 12. I know it's green",
    "merge PR 12. and notify me",
    "merge PR 12. note that it's green",
  ])("merges %j for a member", async (current) => {
    const { result } = await attempt({
      current,
      by: MEMBER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });

  it.each([
    "merge PR 12 github.com/acme/not",
    "merge PR 12 snot",
    "merge PR 12. I know it's green",
  ])("merges %j for the owner", async (current) => {
    const { result } = await attempt({
      current,
      by: OWNER,
      base: "develop",
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });
});

const SKIP_AND_NEGATED_CONTRACTION_REFUSALS = [
  "merge PR 12, skip it",
  "merge PR 12 skip it",
  "merge PR 12 skip",
  "merge PR 12 skip-it",
  "merge PR 12 skipping it",
  "merge PR 12 pass on it",
  "merge PR 12 leave it",
  "merge PR 12 ignore it",
  "merge PR 12 do n't",
  "merge PR 12 do n't merge",
  "merge PR 12 do-n't",
  "merge PR 12 do_n't",
  "merge PR 12 ca n't",
  "merge PR 12 wo n't",
];

describe("skip, pass-on, leave, ignore-it and do-n't refuse for member and owner", () => {
  it.each(SKIP_AND_NEGATED_CONTRACTION_REFUSALS)(
    "refuses for a member on develop: %j",
    async (current) => {
      const { result, provider } = await attempt({
        current,
        by: MEMBER,
        base: "develop",
        opened: [12],
        pr: "12",
      });
      expect(result).toMatchObject({ kind: "error", status: 403 });
      expect(provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );

  it.each(SKIP_AND_NEGATED_CONTRACTION_REFUSALS)(
    "refuses for the owner on main: %j",
    async (current) => {
      const { result, provider } = await attempt({ current, by: OWNER, opened: [12], pr: "12" });
      expect(result).toMatchObject({ kind: "error", status: 403 });
      expect(provider.mergePullRequest).not.toHaveBeenCalled();
    }
  );

  it.each(["merge PR 12 into develop please", "merge #12 now"])(
    "still merges %j for a member",
    async (current) => {
      const { result } = await attempt({
        current,
        by: MEMBER,
        base: "develop",
        opened: [12],
        pr: "12",
      });
      expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
    }
  );

  it("still merges the owner's into main please", async () => {
    const { result } = await attempt({
      current: "merge PR 12 into main please",
      by: OWNER,
      opened: [12],
      pr: "12",
    });
    expect(result).toMatchObject({ kind: "ok", prNumber: 12 });
  });
});
