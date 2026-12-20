import { describe, expect, it } from "vitest";
import { namesBranch, targetNamedAfter } from "./branch-match";

describe("namesBranch", () => {
  it.each([
    ["merge 12 into main", "main", true],
    ["merge 12 into MAIN", "main", true],
    ["merge 12 into main.", "main", true],
    ["merge 12 into feature/pilot", "feature/pilot", true],
    ["merge 12 into release-2", "release-2", true],
    ["merge 12 into release/2.0", "release/2.0", true],
    ["merge 12", "main", false],
    ["merge 12 into mainline", "main", false],
    ["merge 12 into develop", "main", false],
    ["merge 12 into feature/other", "feature/pilot", false],
  ])("%j names %s: %s", (text, base, expected) => {
    expect(namesBranch(text, base)).toBe(expected);
  });
});

describe("targetNamedAfter", () => {
  it.each([
    ["merge 12 into main", "main"],
    ["merge 12 onto staging", "staging"],
    ["merge 12 to feature/pilot", "feature/pilot"],
    ["merge 12 to the main branch", null],
    ["merge 12", null],
  ])("%j names %s", (text, expected) => {
    expect(targetNamedAfter(text)).toBe(expected);
  });
});
