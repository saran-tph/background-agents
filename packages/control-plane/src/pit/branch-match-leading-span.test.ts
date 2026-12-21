import { describe, expect, it } from "vitest";
import { branchTargetsAfter, namesBranch, onlyFillerAfterBase } from "./branch-match";

describe("leading backtick span names the base", () => {
  it("recognises a base named in the leading span", () => {
    const text = "`merge 12 into main`";
    expect(namesBranch(text, "main")).toBe(true);
    expect(branchTargetsAfter(text)).toEqual(["main"]);
    expect(onlyFillerAfterBase(text, "main")).toBe(true);
  });

  it("does not recognise a base that appears only in a later stripped span", () => {
    const text = "`merge PR 10`, then into `main`";
    expect(namesBranch(text, "main")).toBe(false);
    expect(branchTargetsAfter(text)).toEqual([]);
  });

  it("does not recognise a base that appears only in a later span after the leading one", () => {
    const text = "`merge PR 10 into feature/pilot`, then open `feature/pilot` into `main`";
    expect(namesBranch(text, "main")).toBe(false);
    expect(branchTargetsAfter(text)).not.toContain("main");
  });

  it("does not name main from a tail after a span that names feature/pilot", () => {
    const text = "`merge PR 10`, then open a PR into main";
    expect(namesBranch(text, "main")).toBe(false);
    expect(branchTargetsAfter(text)).toEqual([]);
  });

  it("does not name main when the message has a trailing newline", () => {
    const text = "`merge PR 10`, then open a PR into main\n\n";
    expect(namesBranch(text, "main")).toBe(false);
  });

  it("names main from the span and ignores a stray open target in the tail", () => {
    const text = "`merge 10 into main`, then open a PR into feature/pilot";
    expect(namesBranch(text, "main")).toBe(true);
    expect(branchTargetsAfter(text)).toEqual(["main"]);
  });

  it.each([
    ["merge PR 10 into 'x' main", ["x"], false],
    ["merge PR 10 into `feature/x` main", ["feature/x"], false],
    ["merge PR 10 into `main`", ["main"], true],
    ['merge PR 10 into "main"', ["main"], true],
  ])("keeps the non-backtick branch matcher for %j", (text, targets, named) => {
    expect(branchTargetsAfter(text)).toEqual(targets);
    expect(namesBranch(text, "main")).toBe(named);
  });

  it("names main in a leading span that names it", () => {
    expect(namesBranch("`merge 12 into main`", "main")).toBe(true);
  });
});
