/**
 * Git utilities for branch management.
 */

/**
 * Branch naming convention for Open-Inspect sessions.
 */
export const BRANCH_PREFIX = "pit";

const SHORT_ID_LENGTH = 6;
const MAX_SLUG_LENGTH = 40;

function slugFromTitle(title: string | undefined): string {
  const slug = (title ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
  return slug || "change";
}

/**
 * Normalize a git branch name for consistent Open-Inspect branch handling.
 */
export function normalizeBranchName(branchName: string): string {
  return branchName.trim().toLowerCase();
}

/**
 * Generate a branch name for a session.
 *
 * @param sessionId - Session ID
 * @param title - Optional title for the branch
 * @returns Branch name in format: pit/{slug}-{shortid}
 */
export function generateBranchName(sessionId: string, title?: string): string {
  const shortId = sessionId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, SHORT_ID_LENGTH)
    .padEnd(SHORT_ID_LENGTH, "0");
  return `${BRANCH_PREFIX}/${slugFromTitle(title)}-${shortId}`;
}

/**
 * Extract session ID from a branch name.
 *
 * @param branchName - Branch name
 * @returns Session ID or null if not an Open-Inspect branch
 */
export function extractSessionIdFromBranch(branchName: string): string | null {
  const prefix = `${BRANCH_PREFIX}/`;
  const normalizedBranchName = normalizeBranchName(branchName);
  if (!normalizedBranchName.startsWith(prefix)) {
    return null;
  }
  const match = /-([a-z0-9]{6})$/.exec(normalizedBranchName.slice(prefix.length));
  return match?.[1] ?? null;
}

/**
 * Check if a branch name is an Open-Inspect branch.
 */
export function isInspectBranch(branchName: string): boolean {
  return normalizeBranchName(branchName).startsWith(`${BRANCH_PREFIX}/`);
}
