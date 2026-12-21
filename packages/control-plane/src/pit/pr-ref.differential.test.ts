import { describe, expect, it } from "vitest";
import * as current from "./pr-ref.js";
import * as oracle from "./pr-ref.oracle.js";

const TEXTS: string[] = [
  "merge PR 12",
  "merge 12",
  "merge #12",
  "merge pr #12",
  "please merge PR 12",
  "@Pit merge 12",
  "pit merge 12 into main",
  "merge 12 into main",
  "merge PR 12 into main please",
  "merge PR 12 into develop",
  "merge it",
  "merge it into main",
  "go ahead and merge it",
  "ship it and merge it",
  "merge this",
  "merge the PR",
  "merge this PR",
  "create PR to main and merge it",
  "open a PR to main and merge it",
  "create PR to main and then merge it",
  "create a pull request into main and merge it",
  "open PR and merge",
  "merge",
  "merge them all",
  "merge 12 and 13",
  "merge 12 and close 13",
  "close 12",
  "close PR 12",
  "close #12",
  "close it",
  "shut it down, close 12",
  "please close the PR",
  "abandon 12",
  "discard PR 12",
  "cancel PR 12",
  "cancel and merge 12",
  "close PR 12 with a comment: not needed",
  "close PR 12 because it is stale",
  "close PR 12 saying thanks",
  "merge PR 12 if CI passes",
  "merge PR 12 once CI is green",
  "merge PR 12 as long as checks pass",
  "merge PR 12 in case of fire",
  "merge PR 12 unless it fails",
  "don't merge PR 12",
  "do not merge it",
  "never merge 12",
  "no, merge 12",
  "stop, merge 12",
  "merge PR 12?",
  "should I merge PR 12?",
  "can you merge 12?",
  "did you merge PR 12",
  "is 12 ready to merge",
  "PR 12 looks good, merge it",
  "PR 12 looks good, ship it to main",
  "the bot said merge 12",
  "alice wrote merge 12",
  "I wrote: merge 12",
  "merge 12 means nothing",
  "`merge PR 12` is the phrase",
  "```merge PR 12```",
  "> merge PR 12",
  "<https://github.com/acme/web/pull/12|merge PR 12>",
  "<https://github.com/acme/web/pull/12> merge it",
  "merge acme/web#12",
  "merge other/repo#12",
  "close other/repo#12 and merge acme/web#12",
  "merge PR 12 and PR 13",
  "merge the pull request https://github.com/acme/web/pull/12",
  "merge https://github.com/acme/web/pull/12",
  "close https://github.com/acme/web/pull/12 please",
  "Merge PR 12!",
  "MERGE it now",
  "merge pr-12",
  "merge\nit",
  "merge PR 12;\nclose PR 13",
  "hi there. merge PR 12.",
  "thanks, merge it",
  "yes merge PR 12 into main",
  "merge PR 12 - into main",
  "close it - PR 12",
  "wait, merge PR 12",
  "nah merge PR 12",
  "merge PR 12 into main please",
  "merge #12 now",
  "merge it into feature/pilot, thanks!",
  "merge PR 12 into main - ship it",
  "merge PR 12 into develop, the revert is fixed now",
  "merge PR 12 into develop, the rollback plan is in the PR",
  "merge PR 12 into develop. Except for the flaky test, all green.",
  "merge PR 12 into develop, the abort path is covered by tests",
  "merge PR 12 into develop, the scrap was already removed",
  "merge PR 12 into develop, the prefer-rebase option is fine",
];

export const INTENTIONAL_DIFFERENCE_WORDS: readonly string[] = [
  "instead",
  "rather",
  "alternatively",
  "avoid",
  "forget",
  "standby",
  "nvm",
  "tomorrow",
  "tonight",
  "soon",
  "stand by",
  "second thought",
  "keep it open",
  "keep open",
  "or keep",
  "scrap that",
  "scrap it",
  "scrap this",
  "forget it",
  "forget that",
  "forget about it",
  "never mind",
  "hold on",
  "hold off",
  "on hold",
  "hang on",
  "ask me first",
  "ask me before",
  "next week",
  "this evening",
  "in an hour",
  "after lunch",
  "when i say",
  "wait for me",
  "undo it",
  "undo this",
  "undo that",
  "undo the merge",
  "abort it",
  "abort this",
  "abort that",
  "abort the merge",
  "revert it",
  "revert this",
  "revert that",
  "revert the merge",
  "rollback it",
  "rollback this",
  "rollback that",
  "rollback the merge",
  "pause it",
  "pause this",
  "pause that",
  "pause the merge",
  "cancel it",
  "cancel this",
  "cancel that",
  "cancel the merge",
  "stop it",
  "stop this",
  "stop that",
  "stop the merge",
];

const SESSION = { owner: "acme", repo: "web" };

describe("gate split matches the pre-change gate on representative messages", () => {
  it("covers at least 60 strings", () => {
    expect(TEXTS.length).toBeGreaterThanOrEqual(60);
  });

  it("exercises both outcomes, so the pin is not trivially true", () => {
    const accepted = TEXTS.filter((text) => oracle.asksFor(text, ["merge"], SESSION));
    const refused = TEXTS.filter((text) => !oracle.asksFor(text, ["merge"], SESSION));
    expect(accepted.length).toBeGreaterThanOrEqual(10);
    expect(refused.length).toBeGreaterThanOrEqual(10);
  });

  it.each(TEXTS)("asksFor agrees for %j", (text) => {
    for (const verbs of [["merge"], ["close", "shut", "abandon", "discard", "cancel"]]) {
      expect(current.asksFor(text, verbs)).toBe(oracle.asksFor(text, verbs));
      expect(current.asksFor(text, verbs, SESSION)).toBe(oracle.asksFor(text, verbs, SESSION));
    }
  });

  it.each(INTENTIONAL_DIFFERENCE_WORDS)(
    "the new gate refuses the intentional word %j where the oracle asked",
    (word) => {
      const text = `merge PR 12 ${word} it`;
      expect(current.asksFor(text, ["merge"], SESSION)).toBe(false);
      expect(current.asksFor(text, ["merge"])).toBe(false);
    }
  );
});
