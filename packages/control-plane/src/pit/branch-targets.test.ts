import { describe, expect, it } from "vitest";
import { branchTargetsAfter, onlyFillerAfterBase, targetNamedAfter } from "./branch-match";

describe("branchTargetsAfter", () => {
  it.each([
    ["merge 12 into main", ["main"]],
    ["merge 12 into main.", ["main"]],
    ["merge 12 into MAIN", ["main"]],
    ["merge 12 into main!!!", ["main"]],
    ["merge 12 into main and release/main", ["main", "release/main"]],
    ["merge 12 into main, release/main", ["main", "release/main"]],
    ["merge 12 into main & release/main", ["main", "release/main"]],
    ["merge 12 into main or release/main", ["main", "release/main"]],
    ["merge 12 into main then release/main", ["main", "release/main"]],
    ["merge 12 into main and also release/main", ["main", "release/main"]],
    ["merge 12 into main and main", ["main", "main"]],
    ["merge 12 onto main and release/main", ["main", "release/main"]],
    ["merge 12 to main and release/main", ["main", "release/main"]],
    ["merge 12 on main and release/main", ["main", "release/main"]],
    ["merge 12 into main\nand release/main", ["main", "release/main"]],
    ["merge 12 for release/main", []],
    ["merge 12", []],
    ["merge 12 into the main branch", []],
  ])("%j targets %j", (text, expected) => {
    expect(branchTargetsAfter(text)).toEqual(expected);
  });
});

describe("targetNamedAfter keeps the first target", () => {
  it.each([
    ["merge 12 into main and release/main", "main"],
    ["merge 12 into release/main and main", "release/main"],
    ["merge 12 for release/main", null],
  ])("%j -> %j", (text, expected) => {
    expect(targetNamedAfter(text)).toBe(expected);
  });
});

describe("onlyFillerAfterBase", () => {
  it.each([
    ["merge 12 into main", true],
    ["merge 12 into main.", true],
    ["merge 12 into main. Thanks.", true],
    ["merge 12 into main, thanks", true],
    ["merge 12 into main please", true],
    ["merge 12 into main pls!", true],
    ["merge 12 into main branch", true],
    ["merge 12 into main thank you", true],
    ["merge 12 into main\nclose 13", false],
    ["merge 12 into main / develop", false],
    ["merge 12 into main develop", false],
    ["merge 12 into main - develop", false],
    ["merge 12 into main | develop", false],
    ["merge 12 into main + develop", false],
    ["merge 12 into main (and develop)", false],
    ["merge 12 into main (please)", false],
    ["merge 12 into main and tell me", false],
    ["merge 12 into main because close 13", false],
    ["merge 12 into main becauseless", false],
    ["merge 12 into main. forget it", false],
    ["merge 12 into main. Thanks.", true],
    ["merge 12 into main\nforget it", false],
    ["merge 12 into main\nthanks", true],
    ["merge 12 into main\nplease merge develop", false],
    ["merge 12 into main! forget it", false],
    ["merge 12 into main!", true],
  ])("%j -> %s", (text, expected) => {
    expect(onlyFillerAfterBase(text, "main")).toBe(expected);
  });
});
