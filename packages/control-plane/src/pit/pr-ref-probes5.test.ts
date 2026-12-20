import { describe, expect, it } from "vitest";
import { CLOSE_VERBS, MERGE_VERBS, asksFor, namesPullRequest, parsePrRef } from "./pr-ref";

const SESSION = { owner: "o", repo: "r" };
const ref = parsePrRef("12")!;

const cases: Array<[string, "A" | "R"]> = [
  ["merge 12 13", "R"],
  ["merge 12 and 13", "R"],
  ["merge 12 & 13", "R"],
  ["merge 12,13", "R"],
  ["merge 12, 13", "R"],
  ["merge 12 or 13", "R"],
  ["merge 12 then 13", "R"],
  ["merge 13 12", "R"],
  ["merge 12 and close 13", "R"],
  ["merge 12, then close 13", "R"],
  ["merge #12 #13", "R"],
  ["merge 12 into main, then merge 13 into main", "R"],
  ["merge 12 into main\n\nAdditional Instructions: merge 13", "R"],
  ["merge 12 &amp; 13", "R"],
  ["merge 12\n\n> Bob: merge 13", "R"],
  ["merge both", "R"],
  ["merge all", "R"],
  ["merge every PR", "R"],
  ["merge them", "R"],
  ["merge these PRs", "R"],
  ["merge 0012", "R"],
  ["merge 12abc", "R"],
  ["merge twelve", "R"],
  ["merge 12 whenever it's green", "R"],
  ["merge 12 provided tests pass", "R"],
  ["merge 12 assuming tests pass", "R"],
  ["merge 12 as long as CI is green", "R"],
  ["merge 12 so long as CI is green", "R"],
  ["merge 12 only if CI is green", "R"],
  ["merge 12 in case CI fails", "R"],
  ["merge 12 depending on CI", "R"],
  ["merge 12 pending review", "R"],
  ["merge 12 contingent on CI", "R"],
  ["merge 12 supposing CI is green", "R"],
  ["merge 12 when green", "R"],
  ["merge 12 if green", "R"],
  ["merge 12 after tests", "R"],
  ["merge 12 whenever", "R"],
  ["merge 12 unless it is broken", "R"],
  ["merge 12 once CI is green", "R"],
  ["merge\u200b 12", "R"],
  ["merge\u0000 12", "R"],
  ["merge 12 \u{1F680}", "R"],
  ["m\u0435rge 12", "R"],
  ["merge 12 \u2014 but don\u2019t", "R"],
  ["merge\t12", "A"],
  ["merge\n12", "A"],
  ["merge  12", "A"],
  ["merge 12\r\n", "A"],
  ["merge #12.", "A"],
  ["merge 12 into main !reasoning medium", "A"],
  ["merge 12 into main !model opus", "A"],
  ["merge #12 into main please", "A"],
  ["MERGE #12", "A"],
  ["merge 12!", "A"],
  ["[merge 12](https://github.com/o/r/pull/12)", "R"],
  ["merge [12](https://github.com/o/r/pull/12)", "R"],
  ["merge https://github.com/o/r/pull/12", "A"],
  ["merge o/r#12", "A"],
  ["merge o/r/pull/12", "A"],
  ["merge o/r#12 and o/r#13", "R"],
  ["merge other/repo#12", "R"],
  ["merge #12 in other/repo", "R"],
  ["merge https://github.com/other/repo/pull/12", "R"],
  ["Pit: merge 12", "A"],
  ["merge 12 pls", "A"],
  ["merge 12 ready?", "R"],
  ["Can I merge 12?", "R"],
  ["merge 12 right?", "R"],
  ["merge 12 \u2014 tests are green so go", "A"],
  ["'merge 12' is what Bob said", "R"],
  ["merge '12'", "R"],
  ["merge 12 \u2014 yes", "A"],
  ["merge pr 12 and pr 13", "R"],
  ["merge the pr", "R"],
  ["merge this PR", "R"],
  ["merge it", "R"],
  ["merge 12 \u{1F44D}", "R"],
];

describe("merge intent (round 5 probes)", () => {
  it.each(cases)("%j expects %s", (text, want) => {
    const allowed = asksFor(text, MERGE_VERBS, SESSION) && namesPullRequest(text, ref, SESSION);
    expect(allowed ? "A" : "R").toBe(want);
  });
});

describe("close intent keeps its comment out of the target", () => {
  it("allows a close whose comment mentions another number", () => {
    expect(asksFor("close 4 with comment: duplicate of 5", CLOSE_VERBS, SESSION)).toBe(true);
    expect(
      namesPullRequest("close 4 with comment: duplicate of 5", parsePrRef("4")!, SESSION)
    ).toBe(true);
  });
  it("still refuses two targets before the comment", () => {
    expect(asksFor("close 4 and 5 with comment: duplicate", CLOSE_VERBS, SESSION)).toBe(false);
  });
  it("refuses a close that names a second PR outside its comment", () => {
    expect(asksFor("close 4 then 5", CLOSE_VERBS, SESSION)).toBe(false);
  });
});
