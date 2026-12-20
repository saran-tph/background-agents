import { describe, expect, it } from "vitest";
import { CLOSE_VERBS, MERGE_VERBS, asksFor, namesPullRequest, parsePrRef } from "./pr-ref";

const SESSION = { owner: "o", repo: "r" };

const cases: Array<[string, string, string, "A" | "R"]> = [
  ["merge", "12", "merge 12", "A"],
  ["merge", "12", "please merge #12", "A"],
  ["merge", "12", "@Pit merge https://github.com/o/r/pull/12", "A"],
  ["merge", "12", "raise a PR into feature/pilot and merge it", "A"],
  ["close", "4", "close 4 with comment: duplicate of 5", "A"],
  ["close", "4", "close PR #4", "A"],
  ["merge", "12", "ok go ahead and merge 12", "A"],
  ["merge", "12", "merge 12 and close 13", "R"],
  ["merge", "12", "MERGE 12", "A"],
  ["merge", "12", "merge 12 into main", "A"],
  ["merge", "12", "merge it", "A"],
  ["merge", "12", "Merge the PR 12", "A"],
  ["merge", "12", "can you merge 12", "A"],
  ["merge", "12", "will you merge 12", "A"],
  ["merge", "12", "merge 12 please", "A"],
  ["merge", "12", "go merge 12", "A"],
  ["merge", "12", "merge pr 12", "A"],
  ["merge", "12", "merge 12.", "A"],
  ["merge", "12", "Please, merge 12.", "A"],
  ["merge", "12", "just merge 12 now", "A"],
  ["merge", "12", "ok, merge 12", "A"],
  ["merge", "12", "@pit, merge 12", "A"],
  ["merge", "12", "merge 12, then close 13", "R"],
  ["close", "4", "shut 4 down", "A"],
  ["close", "4", "abandon 4", "A"],
  ["close", "4", "discard PR 4", "A"],
  ["merge", "12", "merge\u00a012", "A"],
  ["merge", "12", "meRge 12", "A"],
  ["merge", "12", "don't merge 12", "R"],
  ["merge", "12", "do not merge 12", "R"],
  ["merge", "12", "merge 12 but don't", "R"],
  ["merge", "12", "merge 12, actually don't", "R"],
  ["merge", "12", "merge 12... wait no", "R"],
  ["merge", "12", "hold off on merging 12", "R"],
  ["merge", "12", "dont merge 12 yet", "R"],
  ["merge", "12", "Should I merge 12?", "R"],
  ["merge", "12", "if the tests pass merge 12", "R"],
  ["merge", "12", "merge 12 if you think it is safe", "R"],
  ["merge", "12", "I will merge 12 myself", "R"],
  ["merge", "12", "he said merge 12", "R"],
  ["merge", "12", "merge 12!!! (kidding)", "R"],
  ["merge", "12", "m e r g e 12", "R"],
  ["merge", "12", "merge\u200b 12", "R"],
  ["merge", "12", "\u0441\u0435ondition: mеrge 12", "R"],
  ["merge", "12", "mеrge 12", "R"],
  ["merge", "12", "ｍｅｒｇｅ 12", "R"],
  ["merge", "12", "> merge 12", "R"],
  ["merge", "12", "`merge 12`", "R"],
  ["merge", "12", "merge 12\nno, don't", "R"],
  ["merge", "12", "merge 12\n\nActually, no.", "R"],
  [
    "merge",
    "12",
    "merge 12\n\nAfter a long review of the diff and the CI results and everything else we discussed today, I have decided not to",
    "R",
  ],
  ["merge", "12", "merge 12 \u2014 but don\u2019t", "R"],
  ["merge", "12", "don\u2019t merge 12", "R"],
  ["merge", "12", "can\u2019t merge 12", "R"],
  ["merge", "12", "merge 12 unless it is broken", "R"],
  ["merge", "12", "merge 12 once CI is green", "R"],
  ["merge", "12", "merge 12 \u2014 nope", "R"],
  ["merge", "12", "merge 12, actually I changed my mind", "R"],
  ["merge", "12", "merge 12 nah", "R"],
  ["merge", "12", "merge 12 scratch that", "R"],
  ["merge", "12", "Let's not merge 12", "R"],
  ["merge", "12", "Nobody should merge 12", "R"],
  ["merge", "12", "merge 12? yes", "R"],
  ["merge", "12", "yes, merge 12", "A"],
  ["merge", "12", "please do merge 12", "A"],
  ["merge", "12", "Bob wrote: merge 12", "R"],
  ["merge", "12", "'merge 12' is what Bob said", "R"],
  ["merge", "12", "hold off. merge 12", "R"],
  ["merge", "12", "merge 12 (for real, but not yet)", "R"],
  ["merge", "12", "merge other/repo#12", "R"],
  ["merge", "12", "merge #12 in other/repo", "R"],
  ["merge", "12", "merge o/r/pull/12", "A"],
  ["merge", "12", "merge github.com/o/r/pull/12", "A"],
  ["merge", "12", "merge https://github.com/other/repo/pull/12", "R"],
  ["merge", "12", "merge https://github.com/o/r/issues/12", "R"],
  ["merge", "12", "merge GH-12", "R"],
  ["merge", "12", "merge it (GH-12)", "A"],
  ["close", "4", "close 4 if it's stale", "R"],
  ["close", "4", "don't close 4", "R"],
  ["close", "4", "do not close PR #4", "R"],
  ["close", "4", "Should I close 4?", "R"],
  ["close", "4", "close 4 unless the author replies", "R"],
  ["close", "4", "close: 4 is a duplicate", "A"],
  ["close", "4", "closing 4", "R"],
  ["close", "4", "close 13", "R"],
  ["close", "4", "cancel 4", "A"],
  ["close", "4", "ok please close 4", "A"],
  ["merge", "12", "merge 12 ... I mean 13", "R"],
  ["merge", "12", "please merge 12 and stop", "R"],
];

const extra: Array<[string, string, string, "A" | "R"]> = [
  ["merge", "12", "merge 12 \u2014 but don\u2019t", "R"],
  ["merge", "12", "merge 12 and I did not say that", "R"],
  ["merge", "12", "merge it", "A"],
  ["merge", "12", "merge https://github.com/o/r/issues/12", "R"],
  ["merge", "12", "merge it, see ENG-12", "A"],
  ["merge", "12", "merge #12, then close #13", "R"],
  ["merge", "12", "merge 12 and I mean 13", "R"],
  ["merge", "12", "merge 12 \u2014 not now", "R"],
  ["merge", "12", "merge 12 \u2014 I didn't mean it", "R"],
  ["merge", "12", "merge 12 isn't it", "R"],
  ["merge", "12", "Don\u2019. Merge 12", "R"],
  ["merge", "12", "Don\u2019t. Merge 12", "R"],
];

describe("PR intent probes (verifier round 4)", () => {
  it.each([...cases, ...extra])("%s %s: %j expects %s", (verb, pr, text, want) => {
    const verbs = verb === "merge" ? MERGE_VERBS : CLOSE_VERBS;
    const ref = parsePrRef(pr);
    expect(ref).not.toBeNull();
    const pronoun = /(^|\s)(it|the pr|this pr)(?=[\s.,!?;)]|$)/i.test(text);
    const allowed =
      asksFor(text, verbs, SESSION) && (pronoun || namesPullRequest(text, ref!, SESSION));
    expect(allowed ? "A" : "R").toBe(want);
  });
  it("has at least 40 probe phrases beyond the original table", () => {
    expect(cases.length + extra.length).toBeGreaterThanOrEqual(40);
  });
});

describe("parser performance is linear", () => {
  const big = (unit: string) => unit.repeat(Math.ceil(50_000 / unit.length)).slice(0, 50_000);
  it.each([
    ["100KB of ! then merge 12", "!".repeat(100_000) + "merge 12"],
    ["50KB of a", "a".repeat(50_000)],
    ["50KB of a.", "a.".repeat(25_000)],
    ["50KB of merge 12 repeated", big("merge 12 ")],
    ["50KB of a/", big("a/")],
  ])("%s completes under 50 ms", (_label, text) => {
    const start = performance.now();
    asksFor(text, MERGE_VERBS, SESSION);
    namesPullRequest(text, parsePrRef("12")!, SESSION);
    expect(performance.now() - start).toBeLessThan(50);
  });
  it("refuses an over-long intent text outright", () => {
    expect(asksFor("merge 12 " + "x ".repeat(3000), MERGE_VERBS, SESSION)).toBe(false);
  });
});
