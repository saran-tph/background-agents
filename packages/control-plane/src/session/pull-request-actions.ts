import { redactOutbound } from "../pit/outbound-redaction";
import {
  branchMatchesPatterns,
  branchTargetsAfter,
  namesBranch,
  onlyFillerAfterBase,
  mergeSentence,
  withoutMergeTail,
} from "../pit/branch-match";
import type { PitPolicy } from "../pit/policy";
import {
  CLOSE_VERBS,
  MERGE_VERBS,
  PIT_INTENT_MAX_CHARS,
  asksFor,
  namesPullRequest,
  normalizeSlackMarkup,
  opensAndMerges,
  parsePrRef,
  prNumbersNamed,
  pullRequestUrlsInText,
  type PrRef,
  type SessionRepo,
} from "../pit/pr-ref";
import { resolvePitRole } from "../pit/roles";
import { isHumanTurn } from "../pit/turn-source";
import type { Logger } from "../logger";
import type {
  CredentialScope,
  PullRequestSnapshot,
  SourceControlProvider,
} from "../source-control";
import type { PullRequestMergeMethod } from "../source-control/types";
import type { RepoIdentity } from "./repository-target";

export const PIT_COMMENT_MAX_CHARS = 8000;
export const PULL_REQUEST_OPEN_WINDOW_MS = 60 * 60 * 1000;
const NO_ACTIVE_REQUEST =
  "no active request: this action needs a user message that is being acted on";
const NOT_A_PERSON = "This action needs a request from a person, not an automation.";
const UNREADABLE = "could not read your own request";
const TOO_LONG = "message too long for an action";
const MERGE_DISABLED = "Merging is not enabled yet";
const SAYS_NOT_IN_MARKUP = "A link or mention in your message says not to; say it again plainly";

export interface PinnedTurn {
  id: string;
  authorId: string;
  content: string;
  source: string | null;
  intentText: string | null;
}

export interface ProcessingMessageSource {
  getProcessingMessageRecord(): PinnedTurn | null;
}

export function readPinnedTurn(source: ProcessingMessageSource): PinnedTurn | null {
  return source.getProcessingMessageRecord();
}

export function requesterLabelOf(
  author: { scm_name: string | null; auth_name: string | null; user_id: string } | null
): string | null {
  return author ? (author.scm_name ?? author.auth_name ?? author.user_id) : null;
}

export interface PullRequestActionDeps {
  sessionId: string;
  sourceControlProvider: SourceControlProvider;
  resolveCredentialScope: (sessionId: string) => Promise<CredentialScope>;
  getSessionRepositories: () => RepoIdentity[];
  turn: PinnedTurn | null;
  requesterLabel: string | null;
  openedByThisSession: () => Array<RepoIdentity & { number: number; openedAt?: number }>;
  now?: () => number;
  pitPolicy: PitPolicy | null;
  outboundSecrets: readonly string[];
  owners: readonly string[];
  webOwners?: readonly string[];
  mergeEnabled: boolean;
  log: Logger;
  recordEvent: (type: string, data: Record<string, unknown>) => void;
}

export type PrActionResult =
  | {
      kind: "ok";
      prNumber: number;
      prUrl: string;
      repo: string;
      state: "closed" | "merged";
      alreadyDone: boolean;
      commented: boolean;
      message: string;
    }
  | { kind: "error"; status: number; error: string };

type Refusal = { kind: "error"; status: number; error: string };

const sameText = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();
const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function intentOf(turn: PinnedTurn): string | null {
  if (turn.intentText !== null && turn.intentText.trim() !== "") return turn.intentText;
  if (turn.source === "web") return turn.content;
  return null;
}

function earliestOpened<T extends RepoIdentity & { number: number; openedAt?: number }>(
  opened: T[]
): T[] {
  const byPr = new Map<string, T>();
  for (const item of opened) {
    const key = `${item.repoOwner.toLowerCase()}/${item.repoName.toLowerCase()}#${item.number}`;
    const prior = byPr.get(key);
    if (prior === undefined) byPr.set(key, item);
    else if (prior.openedAt === undefined) continue;
    else if (item.openedAt === undefined || item.openedAt < prior.openedAt) byPr.set(key, item);
  }
  return [...byPr.values()];
}

function listedPrs(numbers: number[]): string {
  const labels = numbers.map((number) => `#${number}`);
  const last = labels.pop() ?? "";
  return labels.length === 0 ? last : `${labels.join(", ")} and ${last}`;
}

export class PullRequestActionService {
  constructor(private readonly deps: PullRequestActionDeps) {}

  async closePullRequest(input: { pr: string; comment?: string }): Promise<PrActionResult> {
    const turn = this.deps.turn;
    const base = {
      session_id: this.deps.sessionId,
      requester: turn?.authorId ?? null,
      turn_id: turn?.id ?? null,
      source: turn?.source ?? null,
    };
    if (turn === null)
      return this.refuse("pit.pr_close_refused", 403, `Close refused: ${NO_ACTIVE_REQUEST}`, base);
    if (!isHumanTurn(turn)) return this.refuse("pit.pr_close_refused", 403, NOT_A_PERSON, base);
    const intent = intentOf(turn);
    if (intent === null)
      return this.refuse("pit.pr_close_refused", 403, `Close refused: ${UNREADABLE}`, base);
    if (intent.length > PIT_INTENT_MAX_CHARS)
      return this.refuse("pit.pr_close_refused", 403, `Close refused: ${TOO_LONG}`, base);
    const ref = parsePrRef(input.pr);
    if (!ref) {
      return this.refuse(
        "pit.pr_close_refused",
        400,
        "pr must be a PR number or a GitHub PR URL",
        base
      );
    }
    const audit = { ...base, pr_number: ref.number };
    if (input.comment !== undefined && input.comment.length > PIT_COMMENT_MAX_CHARS) {
      return this.refuse(
        "pit.pr_close_refused",
        400,
        `Close refused: the comment is longer than ${PIT_COMMENT_MAX_CHARS} characters`,
        audit
      );
    }
    const repo = this.resolveRepo(ref, intent);
    if ("error" in repo)
      return this.refuse("pit.pr_close_refused", 403, `Close refused: ${repo.error}`, audit);
    if (!asksFor(intent, CLOSE_VERBS, repo.repo)) {
      return this.refuse(
        "pit.pr_close_refused",
        403,
        "Close refused: your latest message does not ask to close a PR",
        audit
      );
    }
    const named = prNumbersNamed(intent);
    if (
      named.length !== 1 ||
      named[0] !== ref.number ||
      !namesPullRequest(intent, ref, repo.repo)
    ) {
      return this.refuse(
        "pit.pr_close_refused",
        403,
        "Close refused: your latest message does not name this PR",
        audit
      );
    }
    const requester = this.deps.requesterLabel;
    if (requester === null) {
      return this.refuse(
        "pit.pr_close_refused",
        403,
        "Close refused: this session has no requester",
        audit
      );
    }
    if (input.comment !== undefined) {
      if (collapse(input.comment) === "" || !collapse(intent).includes(collapse(input.comment))) {
        return this.refuse(
          "pit.pr_close_refused",
          403,
          "Close refused: the comment must be the words from your latest message",
          audit
        );
      }
    }

    const slug = `${repo.repo.repoOwner}/${repo.repo.repoName}`;
    const scope = await this.deps.resolveCredentialScope(this.deps.sessionId);
    const target = { owner: repo.repo.repoOwner, name: repo.repo.repoName, number: ref.number };
    const current = await this.readPullRequest(target, scope, "pit.pr_close_refused", audit);
    if (current.kind === "error") return current;
    const pr = current.pr;
    if (pr.lifecycleState === "merged") {
      return this.refuse(
        "pit.pr_close_refused",
        409,
        `Close refused: PR #${ref.number} is already merged`,
        audit
      );
    }
    if (pr.lifecycleState === "closed") {
      return this.ok(pr, slug, {
        alreadyDone: true,
        commented: false,
        message: `PR #${ref.number} is already closed`,
      });
    }

    let commented = false;
    if (input.comment !== undefined) {
      const body = `${redactOutbound(input.comment.trim(), this.deps.outboundSecrets)}\n\n---\nClosed by Pit on behalf of ${requester}`;
      let posted: string[];
      try {
        posted = await this.deps.sourceControlProvider.listPullRequestCommentBodies(target, scope);
      } catch (error) {
        return this.refuse(
          "pit.pr_close_refused",
          502,
          `Close refused: could not read PR #${ref.number}'s comments (${reasonOf(error)}); nothing was posted or closed`,
          audit
        );
      }
      if (!posted.includes(body)) {
        try {
          await this.deps.sourceControlProvider.commentOnPullRequest({ ...target, body }, scope);
        } catch (error) {
          return this.refuse(
            "pit.pr_close_refused",
            502,
            `Close refused: the comment could not be posted (${reasonOf(error)}); PR #${ref.number} is still open`,
            audit
          );
        }
      }
      commented = true;
    }

    let closed: PullRequestSnapshot;
    try {
      closed = await this.deps.sourceControlProvider.closePullRequest(target, scope);
    } catch (error) {
      const message = commented
        ? `The comment was posted, but closing PR #${ref.number} failed and it is still open: ${reasonOf(error)}`
        : `Closing PR #${ref.number} failed and it is still open: ${reasonOf(error)}`;
      return this.refuse("pit.pr_close_refused", 502, message, { ...audit, commented });
    }
    this.deps.log.info("pit.pr_closed", {
      session_id: this.deps.sessionId,
      repo: slug,
      pr_number: ref.number,
      requester: turn.authorId,
      turn_id: turn.id,
      commented,
    });
    this.deps.recordEvent("pr_closed", { repo: slug, prNumber: ref.number, requester, commented });
    return this.ok(closed, slug, {
      alreadyDone: false,
      commented,
      message: `Closed PR #${ref.number}${commented ? " with your comment" : ""}`,
    });
  }

  async mergePullRequest(input: {
    pr: string;
    method?: PullRequestMergeMethod;
  }): Promise<PrActionResult> {
    const turn = this.deps.turn;
    const base = {
      session_id: this.deps.sessionId,
      requester: turn?.authorId ?? null,
      turn_id: turn?.id ?? null,
      source: turn?.source ?? null,
    };
    if (!this.deps.mergeEnabled) {
      return this.refuse("pit.pr_merge_refused", 403, MERGE_DISABLED, {
        ...base,
        reason_code: "merge_disabled",
      });
    }
    if (turn === null)
      return this.refuse("pit.pr_merge_refused", 403, `Merge refused: ${NO_ACTIVE_REQUEST}`, base);
    if (!isHumanTurn(turn)) return this.refuse("pit.pr_merge_refused", 403, NOT_A_PERSON, base);
    const raw = intentOf(turn);
    if (raw !== null && raw.length > PIT_INTENT_MAX_CHARS)
      return this.refuse("pit.pr_merge_refused", 403, `Merge refused: ${TOO_LONG}`, base);
    const intent = raw === null ? null : normalizeSlackMarkup(raw);
    if (raw !== null && intent === null)
      return this.refuse("pit.pr_merge_refused", 403, `Merge refused: ${SAYS_NOT_IN_MARKUP}`, base);
    if (intent === null)
      return this.refuse("pit.pr_merge_refused", 403, `Merge refused: ${UNREADABLE}`, base);
    if (intent.length > PIT_INTENT_MAX_CHARS)
      return this.refuse("pit.pr_merge_refused", 403, `Merge refused: ${TOO_LONG}`, base);
    const ref = parsePrRef(input.pr);
    if (!ref) {
      return this.refuse(
        "pit.pr_merge_refused",
        400,
        "pr must be a PR number or a GitHub PR URL",
        base
      );
    }
    let audit: Record<string, unknown> = { ...base, pr_number: ref.number };
    const repo = this.resolveRepo(ref, intent);
    if ("error" in repo)
      return this.refuse("pit.pr_merge_refused", 403, `Merge refused: ${repo.error}`, audit);
    if (!asksFor(intent, MERGE_VERBS, repo.repo)) {
      return this.refuse(
        "pit.pr_merge_refused",
        403,
        'Merge refused: your latest message must ask to merge; say "merge PR <number>" or "create PR to <base> and merge it"',
        audit
      );
    }
    const mismatch = this.prNamingRefusal(intent, ref.number, repo.repo);
    if (mismatch !== null) return this.refuse("pit.pr_merge_refused", 403, mismatch, audit);

    const slug = `${repo.repo.repoOwner}/${repo.repo.repoName}`;
    const repoPolicy = this.deps.pitPolicy?.repos[slug.toLowerCase()];
    if (!repoPolicy) {
      const reason = this.deps.pitPolicy
        ? `Merge refused: ${slug} is not managed by Pit`
        : "Merge refused: Pit policy is not configured";
      return this.refuse("pit.pr_merge_refused", 403, reason, audit);
    }
    const scope = await this.deps.resolveCredentialScope(this.deps.sessionId);
    const target = { owner: repo.repo.repoOwner, name: repo.repo.repoName, number: ref.number };
    const read = await this.readMergeState(target, scope, audit);
    if (read.kind === "error") return read;
    const pre = read.pr;
    audit = { ...audit, base: pre.baseBranch, head: pre.headBranch };
    if (pre.lifecycleState === "merged") {
      return this.ok(pre, slug, {
        alreadyDone: true,
        commented: false,
        message: `PR #${ref.number} is already merged`,
      });
    }
    if (pre.lifecycleState === "closed") {
      return this.refuse(
        "pit.pr_merge_refused",
        409,
        `Merge refused: PR #${ref.number} is closed`,
        audit
      );
    }

    const flagged = branchMatchesPatterns(pre.baseBranch, repoPolicy.noMergeBranches);
    const { role } = resolvePitRole({
      authorId: turn.authorId,
      source: turn.source,
      owners: this.deps.owners,
      webOwners: this.deps.webOwners ?? [],
      admins: repoPolicy.admins,
    });
    audit = {
      ...audit,
      role,
      flagged,
      merge_role_source: turn.source === "web" ? "web" : "slack",
    };
    if (flagged && role === "member") {
      return this.refuse(
        "pit.pr_merge_refused",
        403,
        `Only an owner can merge into ${pre.baseBranch}.`,
        audit
      );
    }
    const sentence = mergeSentence(intent);
    const compound = opensAndMerges(intent);
    const scoped = compound ? withoutMergeTail(sentence) : intent;
    const targets = branchTargetsAfter(compound ? scoped : sentence);
    const wrongBase = targets.find((target) => !sameText(target, pre.baseBranch));
    const nextStep = `; say "merge PR ${ref.number} into ${pre.baseBranch}"`;
    if (flagged) {
      if (targets.length > 1) {
        return this.refuse(
          "pit.pr_merge_refused",
          403,
          `Merge refused: your message names more than one base (${targets.join(", ")}); say "merge PR ${ref.number} into ${pre.baseBranch}"`,
          audit
        );
      }
      if (wrongBase !== undefined) {
        return this.refuse(
          "pit.pr_merge_refused",
          403,
          `Your message names ${wrongBase} but the PR targets ${pre.baseBranch}`,
          audit
        );
      }
      if (!onlyFillerAfterBase(scoped, pre.baseBranch)) {
        return this.refuse(
          "pit.pr_merge_refused",
          403,
          `Merge refused: other words follow ${pre.baseBranch} in the merge sentence; say "merge PR ${ref.number} into ${pre.baseBranch}" on its own`,
          audit
        );
      }
      if (!namesBranch(sentence, pre.baseBranch)) {
        return this.refuse(
          "pit.pr_merge_refused",
          403,
          `Merge refused: a flagged base must be named in the same sentence as the merge; say "merge PR ${ref.number} into ${pre.baseBranch}"`,
          audit
        );
      }
    }
    if (repoPolicy.protectedBranches.some((branch) => sameText(branch, pre.headBranch))) {
      return this.refuse(
        "pit.pr_merge_refused",
        403,
        `Merge refused: head ${pre.headBranch} is a protected branch of ${slug}`,
        audit
      );
    }
    if (!flagged && wrongBase !== undefined) {
      return this.refuse(
        "pit.pr_merge_refused",
        403,
        `Your message names ${wrongBase} but the PR targets ${pre.baseBranch}${nextStep}`,
        audit
      );
    }
    if (pre.mergeableState !== "clean") {
      return this.refuse(
        "pit.pr_merge_refused",
        409,
        `Merge refused: checks not green yet (state: ${pre.mergeableState ?? "unknown"})`,
        audit
      );
    }
    if (!pre.headSha) {
      return this.refuse(
        "pit.pr_merge_refused",
        409,
        "Merge refused: the head commit is not known yet",
        audit
      );
    }

    const method = input.method ?? "squash";
    try {
      await this.deps.sourceControlProvider.mergePullRequest(
        { ...target, method, headSha: pre.headSha },
        scope
      );
    } catch (error) {
      return this.refuse("pit.pr_merge_refused", 502, `Merge failed: ${reasonOf(error)}`, audit);
    }

    await this.checkBaseAfterMerge(target, scope, pre, slug, audit);
    const merged = { ...pre, lifecycleState: "merged" as const };
    this.deps.log.info("pit.pr_merged", {
      ...audit,
      session_id: this.deps.sessionId,
      repo: slug,
      method,
      base_pinned: false,
    });
    this.deps.recordEvent("pr_merged", {
      repo: slug,
      prNumber: ref.number,
      base: pre.baseBranch,
      method,
      role,
      requester: turn.authorId,
    });
    return this.ok(merged, slug, {
      alreadyDone: false,
      commented: false,
      message: `Merged PR #${ref.number}`,
    });
  }

  private prNamingRefusal(intent: string, number: number, repo: RepoIdentity): string | null {
    const now = (this.deps.now ?? Date.now)();
    const isFresh = (candidate: { openedAt?: number }): boolean =>
      candidate.openedAt !== undefined && now - candidate.openedAt <= PULL_REQUEST_OPEN_WINDOW_MS;
    const candidates = earliestOpened(this.deps.openedByThisSession()).filter(
      (candidate) =>
        sameText(candidate.repoOwner, repo.repoOwner) && sameText(candidate.repoName, repo.repoName)
    );
    const named = prNumbersNamed(intent);
    if (opensAndMerges(intent)) {
      const first = named[0];
      if (first !== undefined && (named.length > 1 || first !== number)) {
        return `Merge refused: your message names PR #${first}, not #${number}; say "merge PR ${first}"`;
      }
      if (first === undefined) {
        const fresh = candidates
          .filter(isFresh)
          .map((candidate) => candidate.number)
          .sort((a, b) => a - b);
        if (fresh.length > 1) {
          return `Merge refused: I opened ${listedPrs(fresh)} - tell me which to merge`;
        }
      }
      const own = candidates.find((candidate) => candidate.number === number);
      if (own === undefined) {
        return `Merge refused: this session did not open PR #${number}; in one message, merge only the PR you open`;
      }
      return isFresh(own)
        ? null
        : `Merge refused: PR #${number} was opened more than 60 minutes ago; open a new PR in this message, then merge it`;
    }
    if (named.length > 0) {
      return named.length === 1 && named[0] === number
        ? null
        : `Merge refused: your message does not name this PR; say "merge PR ${number}"`;
    }
    return candidates.some((candidate) => candidate.number === number)
      ? null
      : "Merge refused: your message does not name this PR, and this session did not open it for a pronoun";
  }

  private async checkBaseAfterMerge(
    target: { owner: string; name: string; number: number },
    scope: CredentialScope,
    pre: PullRequestSnapshot,
    slug: string,
    audit: Record<string, unknown>
  ): Promise<void> {
    let after: PullRequestSnapshot;
    try {
      after = await this.deps.sourceControlProvider.getPullRequest(target, scope);
    } catch (error) {
      this.deps.log.warn("pit.pr_merge_base_recheck_failed", {
        ...audit,
        repo: slug,
        reason: reasonOf(error),
      });
      return;
    }
    if (after.baseBranch !== pre.baseBranch) {
      this.deps.log.error("pit.pr_merge_base_changed", {
        session_id: this.deps.sessionId,
        repo: slug,
        pr_number: target.number,
        turn_id: audit.turn_id ?? null,
        requester: audit.requester ?? null,
        role: audit.role ?? null,
        base_checked: pre.baseBranch,
        base_after: after.baseBranch,
        head_sha: pre.headSha ?? null,
      });
    }
  }

  private resolveRepo(
    ref: PrRef,
    text: string
  ): { repo: SessionRepo & RepoIdentity } | { error: string } {
    const repos = this.deps.getSessionRepositories();
    let chosen: RepoIdentity;
    if (ref.owner !== null && ref.repo !== null) {
      const match = repos.find(
        (candidate) =>
          sameText(candidate.repoOwner, ref.owner ?? "") &&
          sameText(candidate.repoName, ref.repo ?? "")
      );
      if (!match) {
        return {
          error: `PR belongs to ${ref.owner}/${ref.repo}, which is not part of this session`,
        };
      }
      chosen = match;
    } else {
      if (repos.length !== 1 || repos[0] === undefined) {
        return { error: "give the PR URL, since this session spans several repositories" };
      }
      chosen = repos[0];
    }
    const elsewhere = pullRequestUrlsInText(text).find(
      (mention) =>
        !(sameText(mention.owner, chosen.repoOwner) && sameText(mention.repo, chosen.repoName))
    );
    if (elsewhere !== undefined) {
      return {
        error: `the message names a PR in ${elsewhere.owner}/${elsewhere.repo} (#${elsewhere.number}) too; act on one repo at a time`,
      };
    }
    return { repo: { ...chosen, owner: chosen.repoOwner, repo: chosen.repoName } };
  }

  private async readPullRequest(
    target: { owner: string; name: string; number: number },
    scope: CredentialScope,
    event: string,
    audit: Record<string, unknown>
  ): Promise<{ kind: "ok"; pr: PullRequestSnapshot } | Refusal> {
    try {
      return {
        kind: "ok",
        pr: await this.deps.sourceControlProvider.getPullRequest(target, scope),
      };
    } catch (error) {
      return this.refuse(
        event,
        502,
        `Could not read PR #${target.number}: ${reasonOf(error)}`,
        audit
      );
    }
  }

  private async readMergeState(
    target: { owner: string; name: string; number: number },
    scope: CredentialScope,
    audit: Record<string, unknown>
  ): Promise<
    | { kind: "ok"; pr: Awaited<ReturnType<SourceControlProvider["getPullRequestMergeState"]>> }
    | Refusal
  > {
    try {
      return {
        kind: "ok",
        pr: await this.deps.sourceControlProvider.getPullRequestMergeState(target, scope),
      };
    } catch (error) {
      return this.refuse(
        "pit.pr_merge_refused",
        502,
        `Could not read PR #${target.number}: ${reasonOf(error)}`,
        audit
      );
    }
  }

  private ok(
    pr: PullRequestSnapshot,
    repo: string,
    extra: { alreadyDone: boolean; commented: boolean; message: string }
  ): PrActionResult {
    return {
      kind: "ok",
      prNumber: pr.number,
      prUrl: pr.url,
      repo,
      state: pr.lifecycleState === "merged" ? "merged" : "closed",
      ...extra,
    };
  }

  private refuse(
    event: string,
    status: number,
    error: string,
    audit: Record<string, unknown>
  ): Refusal {
    this.deps.log.warn(event, { ...audit, session_id: this.deps.sessionId, reason: error });
    return { kind: "error", status, error };
  }
}
