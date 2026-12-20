import { describe, expect, it } from "vitest";
import { checkPitAgentBase, pitLabel, resolvePitSessionBase } from "./base-policy";
import { parsePitPolicy } from "./policy";

const policy = parsePitPolicy(
  JSON.stringify({
    repos: {
      "Acme/Web": {
        baseBranch: "feature/base",
        allowedBaseBranches: ["feature/base", "develop"],
        neverTargetBranches: ["master", "main", "production"],
        protectedBranches: ["main", "develop"],
      },
    },
  })
);

describe("resolvePitSessionBase", () => {
  it("passes everything through without a policy or for a review session", () => {
    expect(resolvePitSessionBase(null, "acme/web", "anything", false)).toEqual({ ok: true, branch: "anything" });
    expect(resolvePitSessionBase(policy, "acme/web", "pit/fix-x-ab12cd", true)).toEqual({ ok: true, branch: "pit/fix-x-ab12cd" });
  });
  it("uses the repo default when nothing was requested", () => {
    expect(resolvePitSessionBase(policy, "acme/web", undefined, false)).toEqual({ ok: true, branch: "feature/base" });
    expect(resolvePitSessionBase(policy, "ACME/web", "", false)).toEqual({ ok: true, branch: "feature/base" });
  });
  it("returns the configured spelling of an allowed request", () => {
    expect(resolvePitSessionBase(policy, "acme/web", "DEVELOP", false)).toEqual({ ok: true, branch: "develop" });
  });
  it("refuses unknown and never-target requests, listing the allowed branches", () => {
    for (const bad of ["release-1.0", "master", "MAIN"]) {
      const r = resolvePitSessionBase(policy, "acme/web", bad, false);
      expect(r.ok).toBe(false);
      expect(r.ok === false && r.message).toContain("feature/base, develop");
    }
  });
  it("refuses a repo Pit does not manage", () => {
    expect(resolvePitSessionBase(policy, "acme/other", undefined, false)).toMatchObject({ ok: false });
  });
  it("never echoes raw outside text", () => {
    const r = resolvePitSessionBase(policy, "acme/web", "x<!channel>`", false);
    expect(r.ok === false && r.message).not.toMatch(/[<>`]/);
  });
});

describe("checkPitAgentBase", () => {
  it("is off without a policy", () => expect(checkPitAgentBase(null, "acme/web", "develop", "main")).toBeNull());
  it("passes no base or the session's own", () => {
    expect(checkPitAgentBase(policy, "acme/web", undefined, "feature/base")).toBeNull();
    expect(checkPitAgentBase(policy, "acme/web", "develop", "develop")).toBeNull();
  });
  it("refuses another base even if it is allowed", () => {
    expect(checkPitAgentBase(policy, "acme/web", "develop", "feature/base")).toContain("may not choose");
  });
  it("refuses a session with no base", () => {
    expect(checkPitAgentBase(policy, "acme/web", undefined, "")).toContain("no base branch");
  });
});

describe("pitLabel", () => {
  it("strips and cuts", () => expect(pitLabel("a b".repeat(40))).toHaveLength(63));
});
