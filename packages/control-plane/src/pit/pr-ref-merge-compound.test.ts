import { describe, expect, it } from "vitest";
import { mergeSentence, withoutMergeTail } from "./branch-match.js";
import { MERGE_VERBS, asksFor, normalizeSlackMarkup, opensAndMerges } from "./pr-ref.js";

describe("open-then-merge compound asks for the merge", () => {
  it.each([
    "create PR to main and merge it",
    "open a PR into feature/pilot, then merge it",
    "raise a PR and merge it",
    "make a PR and merge it please",
    "@Pit https://pit-scratch.saran-05e.workers.dev/#/table in search box need X icon to clear search text. create PR to main and merge it",
  ])("authorises: %j", (text) => {
    expect(asksFor(text, MERGE_VERBS)).toBe(true);
  });

  it.each([
    "don't create PR and merge it",
    "should I create a PR and merge it?",
    "if tests pass, create a PR and merge it",
    "Dave said create a PR and merge it",
    "create a PR and merge it?",
  ])("refuses: %j", (text) => {
    expect(asksFor(text, MERGE_VERBS)).toBe(false);
  });

  it("detects the compound only when the merge follows an opener", () => {
    expect(opensAndMerges("create PR to main and merge it")).toBe(true);
    expect(opensAndMerges("open a PR into feature/pilot, then merge it")).toBe(true);
    expect(opensAndMerges("merge it")).toBe(false);
    expect(opensAndMerges("open a PR into feature/pilot")).toBe(false);
    expect(opensAndMerges("create PR and close it")).toBe(false);
  });

  it("does not count a compound inside a code span", () => {
    expect(opensAndMerges("look at `create PR to main and merge it`")).toBe(false);
  });
});

describe("hedged compound is unchanged for current-message authorisation", () => {
  it("still authorises the hedged compound, as at e2c8f179", () => {
    expect(asksFor("I think we should create a PR and merge it", MERGE_VERBS)).toBe(true);
  });
});

describe("withoutMergeTail", () => {
  it("runs linear on a 100k-character input", () => {
    const inputs = [
      "create PR to main" + " ".repeat(100_000) + "x",
      "create PR to main" + " ".repeat(100_000) + "and merge it" + " ".repeat(100_000) + "x",
      "and merge it" + " ".repeat(100_000) + "x",
    ];
    for (const input of inputs) {
      const started = performance.now();
      withoutMergeTail(input);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });
  it.each([
    ["create PR to main and merge it", "create PR to main"],
    ["create PR to main and merge it please.", "create PR to main"],
  ])("strips the merge tail from %j", (text, want) => {
    expect(withoutMergeTail(text)).toBe(want);
  });
  it("keeps other trailing text", () => {
    expect(withoutMergeTail("create PR and merge it into production")).toBe(
      "create PR and merge it into production"
    );
  });
});

describe("mergeSentence keeps dotted branch names whole", () => {
  it("does not split release-1.0 at its dot", () => {
    expect(mergeSentence("merge it into release-1.0")).toBe("merge it into release-1.0");
  });
});

describe("leading mentions and Slack markup", () => {
  it("treats a leading @Pit as lead-in, not as the opener", () => {
    expect(opensAndMerges("@Pit create PR to main and merge it")).toBe(true);
    expect(
      opensAndMerges(normalizeSlackMarkup("<@U0BOTID> create PR to main and merge it") ?? "")
    ).toBe(true);
  });
  it("replaces link markup with its URL and drops mentions", () => {
    expect(normalizeSlackMarkup("<https://x.dev/a|label main> go")).toBe(" https://x.dev/a  go");
    expect(normalizeSlackMarkup("<@U0BOTID> <!here> hi")).toBe("    hi");
  });
});

describe("normalizeSlackMarkup scales linearly on pathological shapes", () => {
  it.each([
    ["<@", 50_000],
    ["<@x", 33_000],
    ["<https://", 11_000],
    ["<https://x|", 9_000],
  ])("normalises %j repeated %i times in under 50 ms", (shape, count) => {
    const input = shape.repeat(count);
    const started = performance.now();
    normalizeSlackMarkup(input);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe("normalizeSlackMarkup scales linearly on the new check shapes", () => {
  it.each([
    ["<do|x> ", 12_000],
    ["<https://x|do>n't ", 6_000],
    ["<https://x|n0t>", 6_000],
  ])("checks %j repeated %i times in under 50 ms", (shape, count) => {
    const input = shape.repeat(count);
    const started = performance.now();
    normalizeSlackMarkup(input);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe("normalizeSlackMarkup scales linearly on glued angle tokens", () => {
  it("checks n<!here>ot repeated 9000 times in under 50 ms", () => {
    const input = "n<!here>ot ".repeat(9_000);
    const started = performance.now();
    normalizeSlackMarkup(input);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
