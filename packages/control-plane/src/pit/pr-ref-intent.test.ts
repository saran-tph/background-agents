import { describe, expect, it } from "vitest";
import {
  CLOSE_VERBS,
  MERGE_VERBS,
  asksFor,
  messageAsksToMerge,
  pullRequestUrlsInText,
} from "./pr-ref";

describe("merge intent (table)", () => {
  it.each([
    "merge 12",
    "please merge #12",
    "merge https://github.com/acme/web/pull/12",
    "raise a PR into feature/pilot and merge it",
    "pls merge 12",
    "@pit merge 12",
    "hey, can you merge 12",
    "can you please merge #12",
    "can you merge 12",
    "would you merge 12",
    "go ahead and merge 12",
    "ok merge 12",
    "merge the PR",
    "then merge it",
    "merge 12 - thanks",
    "merge 12; thanks",
  ])("authorises: %j", (text) => {
    expect(asksFor(text, MERGE_VERBS)).toBe(true);
  });

  it.each([
    "don't merge 12",
    "do not merge 12",
    "do NOT merge 12",
    "dont merge 12",
    "never merge 12",
    "never, ever merge 12",
    "please don't hesitate to merge 12",
    "Don't merge \u2014 merge it",
    "merge 12... don't merge",
    "Should I merge 12?",
    "did you merge 12?",
    "can you merge 12?",
    "could you merge 12?",
    "merge it?",
    "fix the merge-conflict on 12",
    "merged already?",
    "merger 12",
    "no merge for 12",
    "no, merge 12",
    "I don't want you to merge 12",
    "without merging 12",
    "stop merging 12",
    "cancel the merge 12",
    "won't merge 12",
    "the merge 12 looks good",
    "I think we should merge 12",
    "How about we merge 12",
    "not now, merge 12 later?",
  ])("refuses: %j", (text) => {
    expect(asksFor(text, MERGE_VERBS)).toBe(false);
  });

  it("keeps the merge-only wrapper in step with the table", () => {
    expect(messageAsksToMerge("merge 12")).toBe(true);
    expect(messageAsksToMerge("don't merge 12")).toBe(false);
  });
});

describe("close intent (table)", () => {
  it.each([
    "close 4 with comment: duplicate of 5",
    "close PR #4",
    "shut 4",
    "abandon #4",
    "discard PR #4",
    "cancel PR #4",
    "cancel the PR",
    "please close #4",
    "pls close PR #4",
  ])("authorises: %j", (text) => {
    expect(asksFor(text, CLOSE_VERBS)).toBe(true);
  });

  it.each([
    "don't close 12",
    "do not close 12",
    "dont cancel 12",
    "should I close 12?",
    "close 12?",
    "stop closing 12",
    "never close 12",
  ])("refuses: %j", (text) => {
    expect(asksFor(text, CLOSE_VERBS)).toBe(false);
  });
});

describe("pullRequestUrlsInText short and scheme-less forms", () => {
  it("reads owner/repo#n", () => {
    expect(pullRequestUrlsInText("see other/repo#12")).toEqual([
      { owner: "other", repo: "repo", number: 12 },
    ]);
  });
  it("reads owner/repo/pull/n without a scheme", () => {
    expect(pullRequestUrlsInText("see acme/api/pull/7")).toEqual([
      { owner: "acme", repo: "api", number: 7 },
    ]);
  });
  it("ignores a branch path that is not a PR", () => {
    expect(pullRequestUrlsInText("raise into feature/pilot")).toEqual([]);
  });
});
