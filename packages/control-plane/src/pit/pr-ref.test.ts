import { describe, expect, it } from "vitest";
import { messageAsksToMerge, namesPullRequest, parsePrRef, type PrRef } from "./pr-ref";

function mustRef(raw: string): PrRef {
  const ref = parsePrRef(raw);
  if (ref === null) throw new Error(`not a PR ref: ${raw}`);
  return ref;
}

describe("parsePrRef", () => {
  it("reads a bare number and a hash number", () => {
    expect(parsePrRef("42")).toEqual({ number: 42, owner: null, repo: null, url: null });
    expect(parsePrRef("#42")).toEqual({ number: 42, owner: null, repo: null, url: null });
  });
  it("reads a GitHub PR URL, ignoring trailing path and query", () => {
    expect(parsePrRef("https://github.com/Acme/Web/pull/7/files?diff=split")).toEqual({
      number: 7,
      owner: "Acme",
      repo: "Web",
      url: "https://github.com/Acme/Web/pull/7",
    });
  });
  it.each([
    "",
    "pr 42",
    "https://example.com/acme/web/pull/7",
    "https://github.com/acme/web/issues/7",
    "-3",
    "4x",
  ])("rejects %j", (raw) => {
    expect(parsePrRef(raw)).toBeNull();
  });
});

describe("namesPullRequest", () => {
  it("finds a number the user typed, with or without #", () => {
    const ref = mustRef("42");
    expect(namesPullRequest("please close #42 now", ref)).toBe(true);
    expect(namesPullRequest("close 42", ref)).toBe(true);
  });
  it("does not match a number inside a longer number", () => {
    expect(namesPullRequest("close 142", mustRef("42"))).toBe(false);
    expect(namesPullRequest("close 4.2", mustRef("4"))).toBe(false);
  });
  it("does not match a number that was never mentioned", () => {
    expect(namesPullRequest("close the stale one", mustRef("42"))).toBe(false);
  });
  it("matches a URL the user pasted, case-insensitively", () => {
    const ref = mustRef("https://github.com/acme/web/pull/7");
    expect(namesPullRequest("see https://GitHub.com/acme/web/pull/7/files", ref)).toBe(true);
    expect(namesPullRequest("see https://github.com/acme/web/pull/70", ref)).toBe(false);
  });
});

describe("messageAsksToMerge", () => {
  it.each(["merge #3", "please Merge #3", "merge it"])("accepts %j", (text) => {
    expect(messageAsksToMerge(text)).toBe(true);
  });
  it.each(["merged already?", "merger", "emerge", "review only"])("rejects %j", (text) => {
    expect(messageAsksToMerge(text)).toBe(false);
  });
});
