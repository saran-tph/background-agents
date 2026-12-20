import type { Principal } from "../auth/principal.js";
import type { PitPolicy } from "./policy.js";

export const PIT_DEFAULT_NEVER_TARGET: readonly string[] = ["master", "main", "production"];

export const PIT_DEFAULT_NO_MERGE: readonly string[] = [
  "main",
  "master",
  "pre-production",
  "production",
  "develop",
  "stage",
  "staging",
];

const OUTSIDE_CHARS = /[^A-Za-z0-9._/-]/g;

export function pitLabel(value: string): string {
  const cleaned = value.replace(OUTSIDE_CHARS, "?");
  return cleaned.length > 60 ? `${cleaned.slice(0, 60)}...` : cleaned;
}

export type PitSessionBase =
  { ok: true; branch: string | undefined } | { ok: false; message: string };

export function resolvePitSessionBase(
  policy: PitPolicy | null,
  repoSlug: string,
  requested: string | undefined,
  review: boolean,
  part?: { integrationBranch: string } | null
): PitSessionBase {
  if (policy === null || review) return { ok: true, branch: requested };
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo)
    return { ok: false, message: `Session refused: ${pitLabel(repoSlug)} is not managed by Pit` };
  if (requested === undefined || requested === "") return { ok: true, branch: repo.baseBranch };
  if (
    part &&
    requested === part.integrationBranch &&
    PIT_BRANCH_RE.test(requested) &&
    pitIntegrationOf(requested) === null &&
    !reservedOf(repo).includes(requested.toLowerCase())
  ) {
    return { ok: true, branch: requested };
  }
  const lower = requested.toLowerCase();
  const never = repo.neverTargetBranches.some((b) => b.toLowerCase() === lower);
  const match = repo.allowedBaseBranches.find((b) => b.toLowerCase() === lower);
  if (match !== undefined && !never) return { ok: true, branch: match };
  const allowed = repo.allowedBaseBranches.join(", ");
  const example = repo.allowedBaseBranches.find((b) => b !== repo.baseBranch) ?? repo.baseBranch;
  return {
    ok: false,
    message: `Pull requests for ${repoSlug} can target: ${allowed}. "${pitLabel(requested)}" is not one of them. Mention me again and name one of these (for example "base: ${example}"), or leave the base out to use ${repo.baseBranch}.`,
  };
}

export function checkPitAgentBase(
  policy: PitPolicy | null,
  repoSlug: string,
  agentBase: string | undefined,
  sessionBase: string | null | undefined
): string | null {
  if (policy === null) return null;
  if (!sessionBase) return `Pull request refused: this session has no base branch for ${repoSlug}`;
  if (agentBase === undefined || agentBase === "" || agentBase === sessionBase) return null;
  return `Pull request refused: the agent may not choose the base; this session targets ${pitLabel(sessionBase)}`;
}

const PIT_BRANCH_RE = /^pit\/[a-z0-9]+(?:-[a-z0-9]+)*-[a-z0-9]{6}$/;
const PIT_PART_RE = /^(pit\/[a-z0-9]+(?:-[a-z0-9]+)*)-p([1-9])(b?)-([a-z0-9]{6})$/;

export function pitIntegrationOf(head: string): string | null {
  const m = PIT_PART_RE.exec(head);
  if (!m || !PIT_BRANCH_RE.test(head)) return null;
  const integration = `${m[1]}-${m[4]}`;
  return PIT_BRANCH_RE.test(integration) ? integration : null;
}

export function isPitJanitor(
  principal: Principal | undefined,
  janitorTokenId: string | undefined
): boolean {
  return (
    principal?.kind === "personal-access-token" &&
    !!janitorTokenId &&
    principal.tokenId === janitorTokenId
  );
}

const reservedOf = (repo: PitPolicy["repos"][string]): string[] =>
  [
    ...repo.protectedBranches,
    ...repo.neverTargetBranches,
    repo.baseBranch,
    ...repo.allowedBaseBranches,
  ].map((b) => b.toLowerCase());

export function isPitPartPr(
  policy: PitPolicy | null,
  repoSlug: string,
  head: string | undefined,
  base: string | undefined,
  sessionBase: string | null | undefined
): boolean {
  if (policy === null || !head || !base || !sessionBase) return false;
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo || pitIntegrationOf(head) !== base) return false;
  if (reservedOf(repo).includes(base.toLowerCase()) || pitIntegrationOf(base) !== null)
    return false;
  return sessionBase === base;
}
