import { describe, expect, it } from "vitest";
import { namesBranch, targetNamedAfter } from "./branch-match";

describe("namesBranch whole-word naming", () => {
  it.each([
    ["merge 12 into main", "main", true],
    ["merge 12 to main:", "main", true],
    ["merge 12 into MAIN", "main", true],
    ["merge 12 into main.", "main", true],
    ["merge 12 on main", "main", true],
    ["merge 12 onto main branch", "main", true],
    ["merge 12 into main branch!", "main", true],
    ["merge 12 into release/main-fix", "release/main-fix", true],
    ["merge 12 into feature/pilot", "feature/pilot", true],
    ["merge 12, release/main is green", "main", false],
    ["merge 12 for release/main", "main", false],
    ["merge 12 into main-branch", "main", false],
    ["merge 12 into release/main", "main", false],
    ["merge 12 into the main branch", "main", false],
    ["merge 12 into main-fix", "release/main-fix", false],
    ["merge 12 into develop", "main", false],
    ["merge 12", "main", false],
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
