export interface PrRef {
  number: number;
  owner: string | null;
  repo: string | null;
  url: string | null;
}

export interface PullRequestUrlMention {
  owner: string;
  repo: string;
  number: number;
}

export interface SessionRepo {
  owner: string;
  repo: string;
}

export const MERGE_VERBS: readonly string[] = ["merge"];
export const CLOSE_VERBS: readonly string[] = ["close", "shut", "abandon", "discard", "cancel"];
export const PIT_INTENT_MAX_CHARS = 4000;

const URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i;
const NUMBER_TOKEN = /^(?:(?:pr|pull|pulls)[-#/]?|#)?[1-9]\d*$/;
const QUALIFIED_RE =
  /^(?:(?:https:\/\/)?github\.com\/)?([^/#\s]+)\/([^/#\s]+)(?:#|\/pull\/)([1-9]\d*)(?:[/?#].*)?$/;
const REPO_SHAPE = /^([^/#\s]+)\/([^/#\s]+)$/;
const ALLOWED_TEXT = /[^\t\n\r\x20-\x7e\u00a0\u2013\u2014]/;
const COMMENT_MARKER = /\b(?:with (?:a )?comment\b|saying\b|because\b|comment:|reason:|note:)/i;

const WHOLE_MESSAGE_REFUSALS = new Set([
  "not",
  "no",
  "never",
  "nor",
  "nobody",
  "nothing",
  "none",
  "without",
  "stop",
  "cannot",
  "wont",
  "dont",
  "didnt",
  "isnt",
  "doesnt",
  "shouldnt",
  "cant",
  "can't",
  "dont",
  "don't",
  "didn't",
  "isn't",
  "doesn't",
  "shouldn't",
  "won't",
  "don",
  "didn",
  "isn",
  "won",
  "doesn",
  "shouldn",
  "nope",
  "nah",
  "scratch",
  "nevermind",
  "mind",
  "unless",
  "once",
  "until",
  "after",
  "when",
  "whenever",
  "if",
  "provided",
  "providing",
  "assuming",
  "depending",
  "pending",
  "contingent",
  "supposing",
  "suppose",
  "wait",
  "hold",
  "kidding",
  "jk",
  "later",
  "maybe",
  "wrote",
  "said",
  "says",
]);
const CONDITION_PAIRS = [
  ["as", "long", "as"],
  ["so", "long", "as"],
  ["in", "case"],
];
const QUESTION_STARTS = new Set([
  "should",
  "did",
  "do",
  "does",
  "can",
  "could",
  "would",
  "is",
  "are",
  "why",
  "how",
  "what",
  "when",
  "will",
  "who",
  "where",
]);
const LEAD_INS = new Set([
  "please",
  "pls",
  "plz",
  "pit",
  "@pit",
  "hey",
  "ok",
  "okay",
  "and",
  "then",
  "also",
  "now",
  "just",
  "yes",
  "go",
  "hi",
  "hello",
  "thanks",
  "thank",
  "thx",
  "ty",
  "sure",
  "cool",
  "great",
  "yep",
]);
const GREETING_CLAUSE_WORDS = new Set([
  "hi",
  "hello",
  "hey",
  "thanks",
  "thank",
  "you",
  "thx",
  "ty",
  "ok",
  "okay",
  "sure",
  "cool",
  "great",
  "yes",
  "yep",
]);
const LEAD_IN_PAIRS = new Set([
  "go ahead",
  "ahead and",
  "will you",
  "can you",
  "could you",
  "would you",
  "please do",
]);

export function parsePrRef(raw: string): PrRef | null {
  const trimmed = raw.trim();
  const bare = /^#?([1-9]\d*)$/.exec(trimmed);
  if (bare) return { number: Number(bare[1]), owner: null, repo: null, url: null };
  const url = URL_RE.exec(trimmed);
  if (url) {
    const [, owner = "", repo = "", num = ""] = url;
    return {
      number: Number(num),
      owner,
      repo,
      url: `https://github.com/${owner}/${repo}/pull/${num}`,
    };
  }
  return null;
}

function foldText(text: string): string {
  return text
    .replace(/[\u2018\u2019\u00b4\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/\u2026/g, "...");
}

function stripDelimited(text: string, quote: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    const opens = c === quote && (i === 0 || /[\s([{]/.test(text.charAt(i - 1)));
    if (opens) {
      const close = text.indexOf(quote, i + 1);
      if (
        close > i + 1 &&
        (close === text.length - 1 || /[\s.,!?;:)\]}]/.test(text.charAt(close + 1)))
      ) {
        out += " ";
        i = close + 1;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

function stripCode(text: string): string {
  const kept: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```")) {
      fenced = !fenced;
      continue;
    }
    if (fenced || trimmed.startsWith(">")) continue;
    kept.push(line);
  }
  return stripDelimited(stripDelimited(stripDelimited(kept.join("\n"), "`"), '"'), "'");
}

const LEADING_SPAN_FILLER = new Set([
  "please",
  "pls",
  "plz",
  "thanks",
  "thank",
  "you",
  "now",
  "asap",
  "ok",
  "okay",
  "ty",
]);
const LEADING_SPAN_FILLER_MAX_WORDS = 4;
const LEADING_SPAN_INSTRUCTION =
  /^(merge|close)\s+(pr\s+|pull request\s+)?#?(\d{1,6})(\s+(into|to)\s+([a-z0-9._/-]+))?$/;
const LEADING_SPAN_FOLLOW_UP =
  /^[,.;:]?\s*(and\s+)?then\s+(open|create|raise|make)\s+(a\s+|the\s+)?(pr\s+|pull request\s+)?(from\s+[a-z0-9._/-]+\s+|`[a-z0-9._/-]+`\s+)?(into|to|against)\s+`?[a-z0-9._/-]+`?\s*[.!]?$/;

function tailAllowsUnwrap(tail: string): boolean {
  const plain = tail.replace(/`/g, "").toLowerCase().trim();
  if (plain.includes("?")) return false;
  if (plain === "" || /^[\p{P}\s]+$/u.test(plain)) return true;
  const words = plain
    .split(/\s+/)
    .map((word) => word.replace(/^\p{P}+|\p{P}+$/gu, ""))
    .filter((word) => word !== "");
  if (
    words.length > 0 &&
    words.length <= LEADING_SPAN_FILLER_MAX_WORDS &&
    words.every((word) => LEADING_SPAN_FILLER.has(word))
  )
    return true;
  return LEADING_SPAN_FOLLOW_UP.test(tail.toLowerCase().trim());
}

function unwrapLeadingSpan(text: string): string | null {
  const lead = text.length - text.trimStart().length;
  const rest = text.slice(lead);
  if (!rest.startsWith("`") || rest.startsWith("```")) return text;
  const close = rest.indexOf("`", 1);
  if (close < 0) return text;
  const content = rest.slice(1, close);
  if (content.trim() === "" || content.includes("\n")) return text;
  const after = rest.slice(close + 1);
  if (!LEADING_SPAN_INSTRUCTION.test(content.trim().toLowerCase())) return null;
  if (after !== "" && !/^[\s\p{P}]/u.test(after)) return null;
  if (!tailAllowsUnwrap(after)) return null;
  return content;
}

export function intentWithoutLeadingSpan(text: string): string {
  const unwrapped = unwrapLeadingSpan(text);
  return unwrapped === null ? "" : unwrapped;
}

export function authorText(text: string): string {
  const unwrapped = unwrapLeadingSpan(foldText(text));
  return unwrapped === null ? "" : stripCode(unwrapped);
}

function normalize(token: string): string {
  return token
    .toLowerCase()
    .replace(/^[^a-z0-9#@/]+/, "")
    .replace(/[^a-z0-9#/]+$/, "");
}

interface Clause {
  words: string[];
  question: boolean;
}

function clausesOf(text: string): Clause[] {
  const clauses: Clause[] = [];
  const push = (from: number, to: number, terminator: string) => {
    const words = text
      .slice(from, to)
      .split(/\s+/)
      .map(normalize)
      .filter((word) => word !== "");
    if (words.length > 0) clauses.push({ words, question: terminator.includes("?") });
  };
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === "\n") {
      let j = i + 1;
      while (
        j < text.length &&
        (text.charAt(j) === " " || text.charAt(j) === "\t" || text.charAt(j) === "\r")
      )
        j++;
      if (text.charAt(j) === "\n") {
        push(start, i, "");
        start = j + 1;
        i = j + 1;
      } else {
        i++;
      }
    } else if (c === ";") {
      push(start, i, "");
      start = i + 1;
      i++;
    } else if (c === "." || c === "!" || c === "?") {
      let j = i;
      while (j < text.length && ".!?".includes(text.charAt(j))) j++;
      if (j === text.length || /\s/.test(text.charAt(j))) {
        push(start, i, text.slice(i, j));
        start = j;
      }
      i = j;
    } else if (
      (c === "-" || c === "\u2014" || c === "\u2013") &&
      i > 0 &&
      /\s/.test(text.charAt(i - 1)) &&
      i + 1 < text.length &&
      /\s/.test(text.charAt(i + 1))
    ) {
      push(start, i, "");
      start = i + 1;
      i++;
    } else {
      i++;
    }
  }
  push(start, text.length, "");
  return clauses;
}

function sameRepo(mention: { owner: string; repo: string }, session: SessionRepo): boolean {
  return (
    mention.owner.toLowerCase() === session.owner.toLowerCase() &&
    mention.repo.toLowerCase() === session.repo.toLowerCase()
  );
}

interface Mention {
  owner: string;
  repo: string;
  number: number;
}

function numberOfToken(token: string): number {
  return Number(token.replace(/^\D+/, ""));
}

function mentionsIn(words: string[]): Mention[] {
  const mentions: Mention[] = [];
  words.forEach((word, index) => {
    const qualified = QUALIFIED_RE.exec(word);
    if (qualified) {
      mentions.push({
        owner: qualified[1] ?? "",
        repo: qualified[2] ?? "",
        number: Number(qualified[3]),
      });
      return;
    }
    const repoShape = REPO_SHAPE.exec(word);
    const next = words[index + 1] ?? "";
    if (repoShape && NUMBER_TOKEN.test(next)) {
      mentions.push({
        owner: repoShape[1] ?? "",
        repo: repoShape[2] ?? "",
        number: numberOfToken(next),
      });
    }
    const inRepo = REPO_SHAPE.exec(words[index + 2] ?? "");
    if (NUMBER_TOKEN.test(word) && next === "in" && inRepo) {
      mentions.push({
        owner: inRepo[1] ?? "",
        repo: inRepo[2] ?? "",
        number: numberOfToken(word),
      });
    }
  });
  return mentions;
}

function refsIn(words: string[]): number {
  return words.filter((word) => NUMBER_TOKEN.test(word) || QUALIFIED_RE.test(word)).length;
}

function refAfter(words: string[], verbIndex: number, pronounsAllowed: boolean): boolean {
  const end = Math.min(words.length, verbIndex + 7);
  for (let j = verbIndex + 1; j < end; j++) {
    const token = words[j] ?? "";
    if (NUMBER_TOKEN.test(token) || QUALIFIED_RE.test(token)) return true;
    if (pronounsAllowed && token === "it") return true;
    if (pronounsAllowed && token === "pr" && ["this", "the"].includes(words[j - 1] ?? ""))
      return true;
  }
  return false;
}

function imperativeAt(words: string[], index: number): boolean {
  if (index === 0) return true;
  if (LEAD_INS.has(words[index - 1] ?? "")) return true;
  return index >= 2 && LEAD_IN_PAIRS.has(`${words[index - 2] ?? ""} ${words[index - 1] ?? ""}`);
}

function intentHead(folded: string): string {
  const marker = COMMENT_MARKER.exec(folded);
  return marker === null ? folded : folded.slice(0, marker.index);
}

function numbersIn(text: string): number[] {
  const numbers = new Set<number>();
  for (const word of text.split(/\s+/).map(normalize)) {
    if (NUMBER_TOKEN.test(word)) numbers.add(numberOfToken(word));
    const qualified = QUALIFIED_RE.exec(word);
    if (qualified) numbers.add(Number(qualified[3]));
  }
  return [...numbers];
}

export function prNumbersNamed(text: string): number[] {
  const unwrapped = unwrapLeadingSpan(foldText(text));
  return unwrapped === null ? [] : numbersIn(intentHead(unwrapped));
}

function authorisedBy(
  text: string,
  verbs: readonly string[],
  session: SessionRepo | undefined
): boolean {
  if (text.length > PIT_INTENT_MAX_CHARS) return false;
  const unwrapped = unwrapLeadingSpan(foldText(text));
  if (unwrapped === null) return false;
  const folded = unwrapped;
  if (ALLOWED_TEXT.test(folded)) return false;
  const head = intentHead(folded);
  if (numbersIn(head).length > 1) return false;
  const clauses = clausesOf(stripCode(head));
  const flat = clauses.flatMap((clause) => clause.words);
  if (flat.some((word) => WHOLE_MESSAGE_REFUSALS.has(word))) return false;
  if (
    CONDITION_PAIRS.some((pair) =>
      flat.some((_, index) => pair.every((word, offset) => flat[index + offset] === word))
    )
  ) {
    return false;
  }
  if (verbs.includes("merge") && flat.includes("cancel")) return false;
  const reported = flat.some((word, index) => {
    if (word !== "mean") return false;
    return flat
      .slice(index + 1, index + 4)
      .some((next) => NUMBER_TOKEN.test(next) || QUALIFIED_RE.test(next));
  });
  if (reported) return false;
  const mentions = mentionsIn(flat);
  if (session !== undefined && mentions.some((mention) => !sameRepo(mention, session)))
    return false;
  const pronounsAllowed = refsIn(flat) <= 1;
  let occurrences = 0;
  let imperative = false;
  let lead = 0;
  while (
    lead < clauses.length - 1 &&
    (clauses[lead]?.words ?? []).every((word) => GREETING_CLAUSE_WORDS.has(word))
  )
    lead++;
  for (const [clauseIndex, clause] of clauses.entries()) {
    const first = clause.words[0] ?? "";
    const questionStart =
      QUESTION_STARTS.has(first) && !LEAD_IN_PAIRS.has(`${first} ${clause.words[1] ?? ""}`);
    const question = clause.question || questionStart;
    for (let index = 0; index < clause.words.length; index++) {
      if (!verbs.includes(clause.words[index] ?? "")) continue;
      occurrences++;
      if (question) return false;
      const inLead = clauseIndex === lead || !verbs.includes("merge");
      if (
        inLead &&
        imperativeAt(clause.words, index) &&
        refAfter(clause.words, index, pronounsAllowed)
      )
        imperative = true;
    }
  }
  return occurrences > 0 && imperative;
}

export function asksFor(text: string, verbs: readonly string[], session?: SessionRepo): boolean {
  return authorisedBy(text, verbs, session);
}

export function namesPullRequest(text: string, ref: PrRef, session?: SessionRepo): boolean {
  if (text.length > PIT_INTENT_MAX_CHARS) return false;
  const intent = unwrapLeadingSpan(foldText(text));
  if (intent === null) return false;
  if (ref.url !== null) {
    const escaped = ref.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`${escaped}(?!\\d)`, "i").test(intent);
  }
  const words = clausesOf(stripCode(intent)).flatMap((clause) => clause.words);
  const number = String(ref.number);
  return words.some((word) => {
    if (word === number || word === `#${number}`) return true;
    const qualified = QUALIFIED_RE.exec(word);
    if (!qualified || Number(qualified[3]) !== ref.number) return false;
    return (
      session === undefined ||
      sameRepo({ owner: qualified[1] ?? "", repo: qualified[2] ?? "" }, session)
    );
  });
}

export function pullRequestUrlsInText(text: string): PullRequestUrlMention[] {
  const words = clausesOf(foldText(text)).flatMap((clause) => clause.words);
  return mentionsIn(words).map((mention) => ({
    owner: mention.owner,
    repo: mention.repo,
    number: mention.number,
  }));
}

export function messageAsksToMerge(text: string): boolean {
  return asksFor(text, MERGE_VERBS);
}
