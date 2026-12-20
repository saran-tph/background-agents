import type { PitPolicy } from "./policy.js";

export const PIT_DEFAULT_NEVER_TARGET: readonly string[] = ["master", "main", "production"];

const OUTSIDE_CHARS = /[^A-Za-z0-9._/-]/g;

export function pitLabel(value: string): string {
  const cleaned = value.replace(OUTSIDE_CHARS, "?");
  return cleaned.length > 60 ? `${cleaned.slice(0, 60)}...` : cleaned;
}

export type PitSessionBase = { ok: true; branch: string | undefined } | { ok: false; message: string };

export function resolvePitSessionBase(
  policy: PitPolicy | null,
  repoSlug: string,
  requested: string | undefined,
  review: boolean
): PitSessionBase {
  if (policy === null || review) return { ok: true, branch: requested };
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return { ok: false, message: `Session refused: ${pitLabel(repoSlug)} is not managed by Pit` };
  if (requested === undefined || requested === "") return { ok: true, branch: repo.baseBranch };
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
