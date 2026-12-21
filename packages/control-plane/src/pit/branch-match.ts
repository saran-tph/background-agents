import { intentWithoutLeadingSpan } from "./pr-ref.js";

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
  "merge",
  "merges",
  "merging",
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
  const words = intentWithoutLeadingSpan(text).split(/\s+/).map(cleanWord);
  for (let i = 0; i + 1 < words.length; i++) {
    if (TARGET_PREPOSITIONS.has(words[i] ?? "") && words[i + 1] === wanted) return true;
  }
  return false;
}

const TARGET_CHAIN_WORDS = new Set(["and", "&", "or", "then", "also"]);

export function branchTargetsAfter(text: string): string[] {
  const raw = intentWithoutLeadingSpan(text).split(/\s+/);
  const words = raw.map(cleanWord);
  const targets: string[] = [];
  const isTarget = (word: string): boolean =>
    word !== "" &&
    !NOT_A_BRANCH.has(word) &&
    !TARGET_PREPOSITIONS.has(word) &&
    !TARGET_CHAIN_WORDS.has(word) &&
    !TAIL_FILLER.has(word);
  for (let i = 0; i + 1 < words.length; i++) {
    if (!TARGET_PREPOSITIONS.has(words[i] ?? "")) continue;
    let j = i + 1;
    if (!isTarget(words[j] ?? "")) continue;
    targets.push(words[j] ?? "");
    while (j + 1 < words.length) {
      let next = j + 1;
      const commaAfter = /,$/.test(raw[j] ?? "");
      if (TARGET_CHAIN_WORDS.has(words[next] ?? "")) {
        next++;
        if (TARGET_CHAIN_WORDS.has(words[next] ?? "")) next++;
      } else if (!commaAfter) {
        break;
      }
      if (!isTarget(words[next] ?? "")) break;
      targets.push(words[next] ?? "");
      j = next;
    }
  }
  return targets;
}

const MERGE_TAIL =
  /,?\s(?:and|then)\s+merge\s+(?:it|pr\s+#?\d+|#?\d+)(?:\s+(?:please|pls|plz|now|thanks|thank you|asap|ty))*[\s.!]*$/i;

export function withoutMergeTail(text: string): string {
  return text.replace(MERGE_TAIL, "");
}

export function mergeSentence(text: string): string {
  return (
    text
      .split(/[.!?;]+(?=\s|$)|\n+/)
      .find((part) => /(?:^|\s)merge(?=\s|$|[.,!?;:])/i.test(part)) ?? text
  );
}

export function targetNamedAfter(text: string): string | null {
  return branchTargetsAfter(text)[0] ?? null;
}

const TAIL_FILLER = new Set([
  "please",
  "pls",
  "plz",
  "now",
  "thanks",
  "thank",
  "thx",
  "ty",
  "you",
  "asap",
  "today",
  "kindly",
  "branch",
]);
const PUNCTUATION_ONLY = /^[.,!?;:]+$/;
const TAIL_WORD = /^([a-z]+)[.,!?;:]*$/;

export function onlyFillerAfterBase(text: string, base: string): boolean {
  const wanted = base.toLowerCase();
  if (wanted === "") return false;
  const raw = intentWithoutLeadingSpan(text)
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
  for (let i = 0; i + 1 < raw.length; i++) {
    if (!TARGET_PREPOSITIONS.has(cleanWord(raw[i] ?? ""))) continue;
    if (cleanWord(raw[i + 1] ?? "") !== wanted) continue;
    for (let j = i + 2; j < raw.length; j++) {
      const token = raw[j] ?? "";
      if (PUNCTUATION_ONLY.test(token)) continue;
      const word = TAIL_WORD.exec(token);
      if (word === null || !TAIL_FILLER.has(word[1] ?? "")) return false;
    }
  }
  return true;
}
