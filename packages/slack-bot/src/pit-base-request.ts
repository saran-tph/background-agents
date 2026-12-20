export type RequestedBase =
  | { kind: "none" }
  | { kind: "one"; branch: string }
  | { kind: "many"; branches: string[] };

const TOKEN = String.raw`([A-Za-z0-9][A-Za-z0-9._/-]{0,98})`;
const SKIP = String.raw`(?:(?:the|a|an|our|my)\s+)?`;

const STOP = new Set([
  "the", "a", "an", "this", "that", "these", "those", "it", "its", "them", "here", "there", "our", "my", "your",
  "their", "his", "her", "all", "any", "each", "every", "some", "same", "new", "old", "one", "branch", "pr",
  "prs", "pull", "request", "default", "current",
]);

const STAGING_WORD = /^(?:develop|development|dev|staging|stage|pre-?prod(?:uction)?|qa|uat|release|integration|master|main|production|prod)$/i;
const FEATURE_PREFIX = /^(?:feature|release|hotfix|bugfix)[-_]/i;
const PR_WORD = /\b(?:pr|prs|pull[\s-]*requests?|merge[ds]?|merging|raise[ds]?|raising)\b/i;

const STRONG = [
  new RegExp(String.raw`\b(?:base|target)(?:\s+branch)?\s*[:=]\s*${TOKEN}`, "gi"),
  new RegExp(String.raw`\b(?:pr|pull\s+request)\s+(?:into|against)\s+${SKIP}${TOKEN}`, "gi"),
];
const WEAK = [
  new RegExp(String.raw`\btarget(?:\s+branch)?\s+${SKIP}${TOKEN}`, "gi"),
  new RegExp(String.raw`\b(?:pr|pull\s+request)\s+(?:to|on)\s+${SKIP}${TOKEN}`, "gi"),
];
const NEAR_PR = new RegExp(String.raw`\b(?:into|on)\s+${SKIP}${TOKEN}`, "gi");

const looksLikeBranch = (t: string): boolean => STAGING_WORD.test(t) || t.includes("/") || FEATURE_PREFIX.test(t);

function clean(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .filter((line) => !/^\s*(?:>|&gt;)/.test(line))
    .join("\n")
    .replace(/[`*]/g, "");
}

export function parseRequestedBase(text: string): RequestedBase {
  const t = clean(text);
  const found: string[] = [];
  const add = (raw: string | undefined, weak: boolean): void => {
    const token = (raw ?? "").replace(/[._/-]+$/, "");
    if (token === "" || STOP.has(token.toLowerCase())) return;
    if (weak && !looksLikeBranch(token)) return;
    if (!found.some((f) => f.toLowerCase() === token.toLowerCase())) found.push(token);
  };
  const hits: { index: number; token: string | undefined; weak: boolean }[] = [];
  for (const re of STRONG) for (const m of t.matchAll(re)) hits.push({ index: m.index ?? 0, token: m[1], weak: false });
  for (const re of WEAK) for (const m of t.matchAll(re)) hits.push({ index: m.index ?? 0, token: m[1], weak: true });
  for (const m of t.matchAll(NEAR_PR)) {
    const at = m.index ?? 0;
    const window = t.slice(Math.max(0, at - 40), at + m[0].length + 40);
    if (PR_WORD.test(window)) hits.push({ index: at, token: m[1], weak: true });
  }
  hits.sort((a, b) => a.index - b.index).forEach((h) => add(h.token, h.weak));
  if (found.length === 0) return { kind: "none" };
  if (found.length === 1) return { kind: "one", branch: found[0] as string };
  return { kind: "many", branches: found };
}
