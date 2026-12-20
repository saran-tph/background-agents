import { describe, expect, it } from "vitest";
import {
  checkPitAgentBase,
  isPitJanitor,
  isPitPartPr,
  pitIntegrationOf,
  pitLabel,
  resolvePitSessionBase,
} from "./base-policy";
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

const INT = "pit/add-export-ab12cd";
const P1 = "pit/add-export-p1-ab12cd";
const P2 = "pit/add-export-p2-ab12cd";

describe("pitIntegrationOf", () => {
  it("maps a part to its integration branch and refuses everything else", () => {
    expect(pitIntegrationOf(P2)).toBe(INT);
    expect(pitIntegrationOf("pit/add-export-p2b-ab12cd")).toBe(INT);
    for (const b of [INT, "pit/add-export-p0-ab12cd", "feature/x-p1-ab12cd", "pit/x-p1-AB12CD"]) expect(pitIntegrationOf(b)).toBeNull();
  });
});

describe("isPitJanitor", () => {
  const pat = { kind: "personal-access-token", userId: "u", tokenId: "tok-janitor", grant: [] } as const;
  it("admits only the janitor's own token", () => {
    expect(isPitJanitor(pat as never, "tok-janitor")).toBe(true);
    expect(isPitJanitor({ ...pat, tokenId: "tok-other" } as never, "tok-janitor")).toBe(false);
  });
  it("admits nobody when the janitor token is not configured or the principal is not a token", () => {
    expect(isPitJanitor(pat as never, undefined)).toBe(false);
    expect(isPitJanitor(pat as never, "")).toBe(false);
    expect(isPitJanitor({ kind: "service", service: "github-bot", actor: null } as never, "tok-janitor")).toBe(false);
    expect(isPitJanitor(undefined, "tok-janitor")).toBe(false);
  });
});

describe("isPitPartPr", () => {
  it("accepts a part only from a session whose base is its own integration branch", () => {
    expect(isPitPartPr(policy, "acme/web", P1, INT, INT)).toBe(true);
    expect(isPitPartPr(policy, "acme/web", P2, INT, INT)).toBe(true);
  });
  it.each([
    ["no policy", null, P1, INT, "feature/base"],
    ["a session on the allowed base, not the integration branch", policy, P1, INT, "feature/base"],
    ["part 2 from a session on the allowed base", policy, P2, INT, "feature/base"],
    ["no requested head", policy, undefined, INT, "feature/base"],
    ["head is not a part of the base", policy, "pit/other-p1-ab12cd", INT, "feature/base"],
    ["base is the allowed base", policy, P1, "feature/base", "feature/base"],
    ["base is protected", policy, P1, "main", "feature/base"],
    ["a reviewer session (its base is the PR head)", policy, P1, INT, "pit/fix-login-cd34ef"],
    ["a session on another branch", policy, P1, INT, "release-9"],
    ["base is itself part-shaped", policy, P1, P2, INT],
  ])("refuses %s", (_n, pol, head, base, sessionBase) => {
    expect(isPitPartPr(pol as never, "acme/web", head as never, base as never, sessionBase as never)).toBe(false);
  });
});

describe("resolvePitSessionBase for a janitor part session", () => {
  it("accepts exactly the named integration branch, and nothing else, when a part is given", () => {
    expect(resolvePitSessionBase(policy, "acme/web", INT, false, { integrationBranch: INT })).toEqual({ ok: true, branch: INT });
    expect(resolvePitSessionBase(policy, "acme/web", INT, false)).toMatchObject({ ok: false });
    expect(resolvePitSessionBase(policy, "acme/web", "main", false, { integrationBranch: INT })).toMatchObject({ ok: false });
    expect(resolvePitSessionBase(policy, "acme/web", P1, false, { integrationBranch: P1 })).toMatchObject({ ok: false });
    expect(resolvePitSessionBase(policy, "acme/web", "feature/base", false, { integrationBranch: "feature/base" })).toEqual({ ok: true, branch: "feature/base" });
    expect(resolvePitSessionBase(policy, "acme/web", "release-9", false, { integrationBranch: "release-9" })).toMatchObject({ ok: false });
  });
});
