const SEGMENT_SPLIT = /[/_.-]/;

const tokens = (value: string): string[] =>
  value
    .toLowerCase()
    .split(SEGMENT_SPLIT)
    .filter((token) => token.length > 0);

export function branchMatchesPatterns(branch: string, patterns: readonly string[]): boolean {
  const branchTokens = tokens(branch);
  return patterns.some((pattern) => {
    const wanted = tokens(pattern);
    if (wanted.length === 0) return false;
    for (let i = 0; i + wanted.length <= branchTokens.length; i++) {
      if (wanted.every((token, j) => branchTokens[i + j] === token)) return true;
    }
    return false;
  });
}

const TARGET_PREPOSITIONS = new Set(["into", "to", "on", "onto"]);
const NOT_A_BRANCH = new Set([
  "the",
  "this",
  "that",
  "a",
  "an",
  "it",
  "our",
  "its",
  "my",
  "your",
  "branch",
  "same",
  "default",
]);

const cleanWord = (word: string): string =>
  word
    .toLowerCase()
    .replace(/^[("'`[]+/, "")
    .replace(/[.,:!?;)"'`\]]+$/, "");

export function namesBranch(text: string, base: string): boolean {
  const wanted = base.toLowerCase();
  if (wanted === "") return false;
  const words = text.split(/\s+/).map(cleanWord);
  for (let i = 0; i + 1 < words.length; i++) {
    if (TARGET_PREPOSITIONS.has(words[i] ?? "") && words[i + 1] === wanted) return true;
  }
  return false;
}

export function targetNamedAfter(text: string): string | null {
  const words = text.split(/\s+/).map(cleanWord);
  for (let i = 0; i + 1 < words.length; i++) {
    if (!TARGET_PREPOSITIONS.has(words[i] ?? "")) continue;
    const candidate = words[i + 1] ?? "";
    if (candidate === "" || NOT_A_BRANCH.has(candidate)) continue;
    return candidate;
  }
  return null;
}
