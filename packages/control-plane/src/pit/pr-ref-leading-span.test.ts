import { describe, expect, it } from "vitest";
import {
  CLOSE_VERBS,
  authorText,
  MERGE_VERBS,
  asksFor,
  namesPullRequest,
  parsePrRef,
  prNumbersNamed,
} from "./pr-ref";

const SESSION = { owner: "o", repo: "r" };
const PR_10 = parsePrRef("10");

describe("leading backtick span is the author's instruction (merge)", () => {
  it.each([
    "`merge PR 10 into feature/pilot`, then open `feature/pilot` into `main`",
    "`merge PR 10`",
    "`merge 10`",
  ])("asks to merge PR 10 from %j", (text) => {
    expect(asksFor(text, MERGE_VERBS, SESSION)).toBe(true);
    expect(namesPullRequest(text, PR_10!, SESSION)).toBe(true);
    expect(prNumbersNamed(text)).toEqual([10]);
  });

  it.each([
    "`merge PR 10?`",
    "`do not merge PR 10`",
    "`don't merge 10`",
    "`merge PR 10 if tests pass`",
    "`merge PR 10 and PR 11`",
    "`merge PR 10` cancel that",
    "`hello` `merge PR 10`",
    "```\nmerge PR 10\n```",
    "> `merge PR 10`",
    '"merge PR 10"',
    "`merge PR 10 into main` is what the bot said, is that right?",
  ])("refuses %j", (text) => {
    expect(asksFor(text, MERGE_VERBS, SESSION)).toBe(false);
  });
});

const BYPASSES_MERGE = [
  "`merge PR 10 into main` is what Dave posted",
  "`merge PR 10 into main`: that's what the agent suggested",
  "`merge PR 10 into main` \u2018the bot said that\u2019",
  "`merge PR 10`\u2026 the bot posted this",
  "`merge 1`0",
  "`merge PR`10",
  "`merge PR 10`, should I",
];

describe("leading span bypasses stay refused", () => {
  it.each([
    ...BYPASSES_MERGE,
    "`close PR 4` is what the reviewer commented",
    "`close PR 4` \u2014 the reviewer commented",
  ])("refuses %j for merge and close", (text) => {
    expect(asksFor(text, MERGE_VERBS, SESSION)).toBe(false);
    expect(asksFor(text, CLOSE_VERBS, SESSION)).toBe(false);
  });
});

const STRICT_REFUSALS = [
  "`merge PR 10`, then open a PR, forwarded from Dave",
  "`merge PR 10` then open a PR from Dave's quote",
  "`merge PR 10`, then open a PR, the bot\u2019s idea",
  "`merge PR 10`, then open a PR, the bot's idea",
  "`merge PR 10`, then push, according to Dave",
  "`https://github.com/evil/x/pull/10` then merge it",
  "`evil/x#10` then merge it",
  "`close PR 4`, then merge it",
  "`PR 10` then merge it",
  '`merge PR 10 "nope"`',
  "`merge PR 10 'not yet'`",
  "`merge PR 10 tomorrow`",
  "`merge PR 10`, then open PR twelve and merge it",
  "`merge PR 10`, then push to main",
  "`merge PR 10`?",
  "`merge PR 10` now?",
  "`merge PR 10`, then open a PR forwarded into main",
  "`merge PR 10`, then open merge into main",
  "`merge PR 10`, then open a PR bot into main",
  "`merge PR 10`, then open a PR evil/x into main",
  "`merge PR 10`, then open a PR github.com/evil/x into main",
];

describe("strict grammar refusals", () => {
  it("refuses a URL span with a trailing merge for PR refs", () => {
    const text = "`https://github.com/evil/x/pull/10` then merge it";
    expect(namesPullRequest(text, parsePrRef("https://github.com/evil/x/pull/10")!, SESSION)).toBe(
      false
    );
    expect(namesPullRequest(text, PR_10!, SESSION)).toBe(false);
  });

  it.each([...STRICT_REFUSALS, ...BYPASSES_MERGE])("refuses %j for merge and close", (text) => {
    expect(asksFor(text, MERGE_VERBS, SESSION)).toBe(false);
    expect(asksFor(text, CLOSE_VERBS, SESSION)).toBe(false);
  });
});

describe("validated tail contributes no intent", () => {
  it.each([
    "`merge PR 10`, then open a PR into main",
    "`merge PR 10`, then open a PR into main\n\n",
    "`merge PR 10`, then open a PR from dave into main",
  ])("asks to merge PR 10 without reading the tail from %j", (text) => {
    expect(asksFor(text, MERGE_VERBS, SESSION)).toBe(true);
    expect(authorText(text)).toBe("merge PR 10");
    expect(prNumbersNamed(text)).toEqual([10]);
  });
});

describe("leading span stays accepted for plain tails", () => {
  it.each([
    "`merge PR 10 into feature/pilot`, then open `feature/pilot` into `main`",
    "`merge PR 10`",
    "`merge PR 10`.",
    "`merge PR 10` please",
    "`merge 12 into main`",
    "`merge PR 10`, then open a PR from feature/pilot into main",
  ])("accepts merge from %j", (text) => {
    expect(asksFor(text, MERGE_VERBS, SESSION)).toBe(true);
  });

  it("accepts close PR 4", () => {
    expect(asksFor("`close PR 4`", CLOSE_VERBS, SESSION)).toBe(true);
  });

  it("does not count main from the accepted feature/pilot message as a named base", () => {
    const text = "`merge PR 10 into feature/pilot`, then open `feature/pilot` into `main`";
    expect(prNumbersNamed(text)).toEqual([10]);
    expect(namesPullRequest(text, PR_10!, SESSION)).toBe(true);
  });
});

describe("leading backtick span is the author's instruction (close)", () => {
  it("asks to close PR 4 from a leading span", () => {
    const text = "`close PR 4`";
    expect(asksFor(text, CLOSE_VERBS, SESSION)).toBe(true);
    expect(prNumbersNamed(text)).toEqual([4]);
    expect(namesPullRequest(text, parsePrRef("4")!, SESSION)).toBe(true);
  });

  it("refuses a close verb that appears only in a later span", () => {
    expect(asksFor("hi `close PR 4`", CLOSE_VERBS, SESSION)).toBe(false);
  });

  it("refuses a negated leading close span", () => {
    expect(asksFor("`do not close PR 4`", CLOSE_VERBS, SESSION)).toBe(false);
  });
});
