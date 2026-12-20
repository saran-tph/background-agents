export interface PitStagingPolicy {
  envVarNames: string[];
  prodDenyList: string[];
}

export const PIT_REVIEWER_CREDENTIAL_PERMISSIONS = {
  contents: "read",
  pull_requests: "read",
  metadata: "read",
} as const;

export const PIT_FIXER_CREDENTIAL_PERMISSIONS = {
  contents: "write",
  pull_requests: "read",
  metadata: "read",
} as const;

export interface PitRepoPolicy {
  baseBranch: string;
  protectedBranches: string[];
  noMergeBranches: string[];
  admins: string[];
  staging?: PitStagingPolicy;
}

export interface PitPolicy {
  repos: Record<string, PitRepoPolicy>;
}

export const PIT_SANDBOX_TOKEN_PERMISSIONS = {
  contents: "write",
  pull_requests: "read",
  metadata: "read",
} as const;

const PIT_BRANCH_RE = /^pit\/[a-z0-9]+(?:-[a-z0-9]+)*-[a-z0-9]{6}$/;
import { branchMatchesPatterns } from "./branch-match.js";
import { PIT_DEFAULT_NEVER_TARGET, PIT_DEFAULT_NO_MERGE, pitLabel } from "./base-policy.js";

const ATTRIBUTION_LINE: readonly RegExp[] = [
  /^[\s>*-]*co-authored-by\s*:/i,
  /^[\s>*-]*(?:🤖\s*)?generated (?:with|by)\b/i,
  /^\s*\*?created with \[/i,
];

export function parsePitPolicy(raw: string | undefined): PitPolicy | null {
  if (raw === undefined || raw.trim() === "") return null;
  const data: unknown = JSON.parse(raw);
  const reposRaw =
    typeof data === "object" && data !== null ? (data as { repos?: unknown }).repos : undefined;
  if (typeof reposRaw !== "object" || reposRaw === null) {
    throw new Error("PIT_POLICY must be an object with a repos map");
  }
  const repos: Record<string, PitRepoPolicy> = {};
  for (const [slug, value] of Object.entries(reposRaw as Record<string, unknown>)) {
    const entry = value as Partial<PitRepoPolicy> | null;
    const branches = entry?.protectedBranches;
    const isStrings = (v: unknown): v is string[] =>
      Array.isArray(v) && v.every((b) => typeof b === "string");
    if (typeof entry?.baseBranch !== "string" || !isStrings(branches)) {
      throw new Error(`PIT_POLICY repo ${slug} is malformed`);
    }
    const allowed = entry.allowedBaseBranches ?? [entry.baseBranch];
    const never = entry.neverTargetBranches ?? [...PIT_DEFAULT_NEVER_TARGET];
    const neverSet = new Set(isStrings(never) ? never.map((b) => b.toLowerCase()) : []);
    if (
      !isStrings(allowed) ||
      !isStrings(never) ||
      !allowed.includes(entry.baseBranch) ||
      allowed.some((b) => neverSet.has(b.toLowerCase()))
    ) {
      throw new Error(`PIT_POLICY repo ${slug} is malformed`);
    }
    const noMerge = entry.noMergeBranches ?? [...PIT_DEFAULT_NO_MERGE];
    if (!isStrings(noMerge)) {
      throw new Error(`PIT_POLICY repo ${slug} is malformed`);
    }
    const star = noMerge.find((pattern) => pattern.includes("*"));
    if (star !== undefined) {
      throw new Error(
        `PIT_POLICY repo ${slug} noMergeBranches entry "${star}" uses *, which is unsupported: list exact branch names`
      );
    }
    const admins = entry.admins ?? [];
    if (!isStrings(admins)) {
      throw new Error(`PIT_POLICY repo ${slug} is malformed`);
    }
    const staging = entry.staging;
    if (
      staging !== undefined &&
      !(
        Array.isArray(staging?.envVarNames) &&
        staging.envVarNames.every((n) => typeof n === "string") &&
        Array.isArray(staging.prodDenyList) &&
        staging.prodDenyList.every((n) => typeof n === "string")
      )
    ) {
      throw new Error(`PIT_POLICY repo ${slug} staging is malformed`);
    }
    repos[slug.toLowerCase()] = {
      baseBranch: entry.baseBranch,
      allowedBaseBranches: allowed,
      neverTargetBranches: never,
      noMergeBranches: noMerge,
      admins,
      protectedBranches: branches,
      ...(staging ? { staging } : {}),
    };
  }
  return { repos };
}

export function checkPitEnv(
  policy: PitPolicy | null,
  repoSlug: string,
  env: Readonly<Record<string, string>>
): string | null {
  if (policy === null) return null;
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return `Secrets refused: ${repoSlug} is not managed by Pit`;
  const allowed = new Set((repo.staging?.envVarNames ?? []).map((n) => n.toUpperCase()));
  const deny = (repo.staging?.prodDenyList ?? []).map((d) => d.toLowerCase());
  const notStaging: string[] = [];
  const prodValue: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!allowed.has(name.toUpperCase())) notStaging.push(name);
    else if (deny.some((d) => value.toLowerCase().includes(d))) prodValue.push(name);
  }
  if (notStaging.length === 0 && prodValue.length === 0) return null;
  const parts: string[] = [];
  if (notStaging.length > 0) {
    parts.push(`not in the staging env list of ${repoSlug}: ${notStaging.join(", ")}`);
  }
  if (prodValue.length > 0) {
    parts.push(`value looks like production: ${prodValue.join(", ")}`);
  }
  return `Secrets refused (staging only): ${parts.join("; ")}`;
}

export function checkPitBase(
  policy: PitPolicy | null,
  repoSlug: string,
  baseBranch: string | undefined
): string | null {
  if (policy === null) return null;
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return `Pull request refused: ${repoSlug} is not managed by Pit`;
  const base = baseBranch === undefined || baseBranch === "" ? repo.baseBranch : baseBranch;
  const allowed = repo.allowedBaseBranches.join(", ");
  if (repo.neverTargetBranches.some((b) => b.toLowerCase() === base.toLowerCase())) {
    return `Pull request refused: base ${pitLabel(base)} is never a pull request target; ${repoSlug} accepts: ${allowed}`;
  }
  if (!repo.allowedBaseBranches.includes(base)) {
    return `Pull request refused: base ${pitLabel(base)} is not allowed for ${repoSlug}; allowed: ${allowed}`;
  }
  return null;
}

export function checkPitMergeBase(
  policy: PitPolicy | null,
  repoSlug: string,
  base: string
): string | null {
  if (policy === null) return "Merge refused: Pit policy is not configured";
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return `Merge refused: ${repoSlug} is not managed by Pit`;
  if (branchMatchesPatterns(base, repo.noMergeBranches)) {
    return `This base is flagged (${pitLabel(base)}): a human must merge it`;
  }
  return null;
}

export function checkPitPushBranch(
  policy: PitPolicy | null,
  repoSlug: string,
  ref: string
): string | null {
  if (policy === null) return null;
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return `Push refused: ${repoSlug} is not managed by Pit`;
  const branch = ref.replace(/^refs\/heads\//, "");
  const reserved = [
    ...repo.protectedBranches,
    ...repo.neverTargetBranches,
    repo.baseBranch,
    ...repo.allowedBaseBranches,
  ].map((b) => b.toLowerCase());
  if (reserved.includes(branch.toLowerCase())) {
    return `Push refused: ${pitLabel(branch)} is a base or protected branch of ${repoSlug}; Pit only pushes pit/* branches`;
  }
  if (!PIT_BRANCH_RE.test(branch)) {
    return `Push refused: branch ${pitLabel(branch)} must match pit/<slug>-<6-char id> in ${repoSlug}`;
  }
  return null;
}

const TITLE_ATTRIBUTION_TAIL =
  /[\s\-–—|]*(?:🤖\s*)?(?:co-authored-by\s*:|generated (?:with|by)\b).*$/i;

export function stripPitTitle(title: string): string {
  return stripPitAttribution(title)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ")
    .replace(TITLE_ATTRIBUTION_TAIL, "")
    .trim();
}

export function stripPitAttribution(text: string): string {
  const lines = text.split("\n");
  const kept = lines.filter((line) => !ATTRIBUTION_LINE.some((re) => re.test(line)));
  if (kept.length === lines.length) return text;
  return kept
    .join("\n")
    .replace(/\s+$/, "")
    .replace(/\n+\s*-{3,}$/, "")
    .replace(/\s+$/, "");
}

export interface PitRepoPolicy {
  allowedBaseBranches: string[];
  neverTargetBranches: string[];
}
