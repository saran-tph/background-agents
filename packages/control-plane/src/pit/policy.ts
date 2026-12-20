export interface PitRepoPolicy {
  baseBranch: string;
  protectedBranches: string[];
}

export interface PitPolicy {
  repos: Record<string, PitRepoPolicy>;
}

const PIT_BRANCH_RE = /^pit\/[a-z0-9]+(?:-[a-z0-9]+)*-[a-z0-9]{6}$/;

const ATTRIBUTION_LINE: readonly RegExp[] = [
  /^\s*co-authored-by:/i,
  /^\s*(?:🤖\s*)?generated with\b/i,
  /^\s*\*?created with \[/i,
];

export function parsePitPolicy(raw: string | undefined): PitPolicy | null {
  if (raw === undefined || raw.trim() === "") return null;
  const data: unknown = JSON.parse(raw);
  const reposRaw = typeof data === "object" && data !== null ? (data as { repos?: unknown }).repos : undefined;
  if (typeof reposRaw !== "object" || reposRaw === null) {
    throw new Error("PIT_POLICY must be an object with a repos map");
  }
  const repos: Record<string, PitRepoPolicy> = {};
  for (const [slug, value] of Object.entries(reposRaw as Record<string, unknown>)) {
    const entry = value as Partial<PitRepoPolicy> | null;
    const branches = entry?.protectedBranches;
    if (
      typeof entry?.baseBranch !== "string" ||
      !Array.isArray(branches) ||
      !branches.every((b) => typeof b === "string")
    ) {
      throw new Error(`PIT_POLICY repo ${slug} is malformed`);
    }
    repos[slug.toLowerCase()] = { baseBranch: entry.baseBranch, protectedBranches: branches };
  }
  return { repos };
}

export function checkPitBase(
  policy: PitPolicy | null,
  repoSlug: string,
  baseBranch: string | undefined
): string | null {
  if (policy === null) return null;
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return `Pull request refused: ${repoSlug} is not managed by Pit`;
  if (baseBranch === undefined || baseBranch === "") {
    return `Pull request refused: no base branch; ${repoSlug} only accepts ${repo.baseBranch}`;
  }
  if (repo.protectedBranches.includes(baseBranch)) {
    return `Pull request refused: base ${baseBranch} is protected; ${repoSlug} only accepts ${repo.baseBranch}`;
  }
  if (baseBranch !== repo.baseBranch) {
    return `Pull request refused: base ${baseBranch} is not ${repo.baseBranch}, the only allowed base for ${repoSlug}`;
  }
  return null;
}

export function checkPitPushBranch(policy: PitPolicy | null, repoSlug: string, ref: string): string | null {
  if (policy === null) return null;
  const repo = policy.repos[repoSlug.toLowerCase()];
  if (!repo) return `Push refused: ${repoSlug} is not managed by Pit`;
  const branch = ref.replace(/^refs\/heads\//, "");
  const reserved = [...repo.protectedBranches, repo.baseBranch].map((b) => b.toLowerCase());
  if (reserved.includes(branch.toLowerCase())) {
    return `Push refused: ${branch} is a base or protected branch of ${repoSlug}; Pit only pushes pit/* branches`;
  }
  if (!PIT_BRANCH_RE.test(branch)) {
    return `Push refused: branch ${branch} must match pit/<slug>-<6-char id> in ${repoSlug}`;
  }
  return null;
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
