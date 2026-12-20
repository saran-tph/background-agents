import { describe, expect, it } from "vitest";
import { checkPitMergeBase, parsePitPolicy } from "./policy";

const repo = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    repos: {
      "Acme/Web": {
        baseBranch: "develop",
        protectedBranches: ["main"],
        ...extra,
      },
    },
  });

describe("noMergeBranches policy", () => {
  it("defaults to the flagged list when the field is absent", () => {
    const policy = parsePitPolicy(repo());
    expect(policy?.repos["acme/web"]?.noMergeBranches).toEqual([
      "main",
      "master",
      "pre-production",
      "production",
      "develop",
      "stage",
      "staging",
    ]);
  });

  it("keeps an explicit empty list as nothing flagged", () => {
    const policy = parsePitPolicy(repo({ noMergeBranches: [] }));
    expect(policy?.repos["acme/web"]?.noMergeBranches).toEqual([]);
    expect(checkPitMergeBase(policy, "acme/web", "main")).toBeNull();
  });

  it("uses the configured list in place of the default", () => {
    const policy = parsePitPolicy(repo({ noMergeBranches: ["release"] }));
    expect(checkPitMergeBase(policy, "acme/web", "release/2")).toContain("flagged");
    expect(checkPitMergeBase(policy, "acme/web", "main")).toBeNull();
  });

  it("refuses a flagged base with the human-merge message", () => {
    const policy = parsePitPolicy(repo());
    expect(checkPitMergeBase(policy, "acme/web", "pre-production")).toBe(
      "This base is flagged (pre-production): a human must merge it"
    );
  });

  it("allows an unflagged base", () => {
    const policy = parsePitPolicy(repo());
    expect(checkPitMergeBase(policy, "acme/web", "feature/pilot")).toBeNull();
  });

  it("refuses a malformed noMergeBranches", () => {
    expect(() => parsePitPolicy(repo({ noMergeBranches: "main" }))).toThrow("malformed");
  });

  it("ignores the retired confirmBranches field", () => {
    const policy = parsePitPolicy(repo({ confirmBranches: ["main"] }));
    expect(checkPitMergeBase(policy, "acme/web", "feature/x")).toBeNull();
  });

  it("refuses a repo the policy does not manage", () => {
    const policy = parsePitPolicy(repo());
    expect(checkPitMergeBase(policy, "other/repo", "feature/x")).toContain("not managed by Pit");
  });
});
