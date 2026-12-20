import { describe, expect, it } from "vitest";
import {
  checkPitBase,
  checkPitEnv,
  checkPitPushBranch,
  parsePitPolicy,
  stripPitAttribution,
  stripPitTitle,
} from "./policy";

describe("checkPitEnv", () => {
  const rawStaging = JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "develop",
        allowedBaseBranches: ["develop"],
        neverTargetBranches: ["master", "main", "production"],
        protectedBranches: [],
        staging: { envVarNames: ["API_URL"], prodDenyList: ["api.acme.com"] },
      },
      "acme/old": {
        baseBranch: "develop",
        allowedBaseBranches: ["develop"],
        neverTargetBranches: ["master", "main", "production"],
        protectedBranches: [],
      },
    },
  });
  const policy = parsePitPolicy(rawStaging);
  it("is off without a policy", () => expect(checkPitEnv(null, "acme/web", { X: "1" })).toBeNull());
  it("accepts staging names with staging values", () => {
    expect(checkPitEnv(policy, "ACME/web", { API_URL: "https://staging.acme.dev" })).toBeNull();
  });
  it("refuses a name outside the staging set without echoing the value", () => {
    const msg = checkPitEnv(policy, "acme/web", { STRIPE_KEY: "sk_live_topsecret" });
    expect(msg).toContain("STRIPE_KEY");
    expect(msg).not.toContain("sk_live_topsecret");
  });
  it("refuses a prod-looking value without echoing it", () => {
    const msg = checkPitEnv(policy, "acme/web", { API_URL: "https://api.acme.com/x" });
    expect(msg).toContain("API_URL");
    expect(msg).not.toContain("api.acme.com");
  });
  it("fails closed for a repo with no staging entry", () => {
    expect(checkPitEnv(policy, "acme/old", { API_URL: "x" })).toContain("API_URL");
  });
  it("refuses a repo outside the policy", () => {
    expect(checkPitEnv(policy, "acme/other", { API_URL: "x" })).toContain("not managed");
  });
  it("allows an empty env", () => expect(checkPitEnv(policy, "acme/old", {})).toBeNull());
});

const raw = JSON.stringify({
  repos: {
    "Acme/Web": {
      baseBranch: "feature/base",
      allowedBaseBranches: ["feature/base", "develop"],
      neverTargetBranches: ["master", "main", "production"],
      protectedBranches: ["main", "develop"],
    },
  },
});

describe("parsePitPolicy", () => {
  it("returns null when unset or blank", () => {
    expect(parsePitPolicy(undefined)).toBeNull();
    expect(parsePitPolicy("  ")).toBeNull();
  });
  it("lowercases repo keys", () => {
    expect(Object.keys(parsePitPolicy(raw)?.repos ?? {})).toEqual(["acme/web"]);
  });
  it("throws on malformed input so a bad deploy fails loudly", () => {
    expect(() => parsePitPolicy("{")).toThrow();
    expect(() => parsePitPolicy('{"repos":{"a/b":{"baseBranch":1}}}')).toThrow(/a\/b/);
  });
});

describe("parsePitPolicy migration", () => {
  it("accepts an old policy without the new keys", () => {
    const old = parsePitPolicy(
      JSON.stringify({ repos: { "a/b": { baseBranch: "feature/x", protectedBranches: ["main"] } } })
    );
    expect(old?.repos["a/b"]).toEqual({
      baseBranch: "feature/x",
      allowedBaseBranches: ["feature/x"],
      neverTargetBranches: ["master", "main", "production"],
      noMergeBranches: [
        "main",
        "master",
        "pre-production",
        "production",
        "develop",
        "stage",
        "staging",
      ],
      admins: [],
      protectedBranches: ["main"],
    });
  });
  it("throws when the allowed list lacks the default or contains a never-target branch", () => {
    const bad = (extra: object) =>
      JSON.stringify({
        repos: { "a/b": { baseBranch: "feature/x", protectedBranches: [], ...extra } },
      });
    expect(() => parsePitPolicy(bad({ allowedBaseBranches: ["develop"] }))).toThrow(/a\/b/);
    expect(() => parsePitPolicy(bad({ allowedBaseBranches: ["feature/x", "master"] }))).toThrow(
      /a\/b/
    );
  });
});

describe("checkPitBase", () => {
  const policy = parsePitPolicy(raw);
  it("is off without a policy", () => expect(checkPitBase(null, "acme/web", "main")).toBeNull());
  it.each(["feature/base", "develop"])("accepts the allowed base %s", (base) => {
    expect(checkPitBase(policy, "ACME/web", base)).toBeNull();
  });
  it("resolves a missing base to the default", () => {
    expect(checkPitBase(policy, "acme/web", undefined)).toBeNull();
    expect(checkPitBase(policy, "acme/web", "")).toBeNull();
  });
  it.each(["main", "master", "feature/other"])("refuses %s and lists the allowed bases", (base) => {
    const msg = checkPitBase(policy, "acme/web", base);
    expect(msg).toContain("acme/web");
    expect(msg).toContain("feature/base, develop");
  });
  it("refuses a repo outside the policy", () =>
    expect(checkPitBase(policy, "acme/other", "feature/base")).toContain("not managed"));
});

describe("checkPitPushBranch", () => {
  const policy = parsePitPolicy(raw);
  it("is off without a policy", () =>
    expect(checkPitPushBranch(null, "acme/web", "main")).toBeNull());
  it("accepts pit branches, with or without refs/heads/", () => {
    expect(checkPitPushBranch(policy, "acme/web", "pit/fix-x-ab12cd")).toBeNull();
    expect(checkPitPushBranch(policy, "acme/web", "refs/heads/pit/fix-x-ab12cd")).toBeNull();
  });
  it.each([
    "main",
    "Feature/Base",
    "develop",
    "master",
    "feature-x",
    "pit/nosuffix",
    "pit/fix-x-AB12CD",
  ])("refuses %s", (ref) => {
    expect(checkPitPushBranch(policy, "acme/web", ref)).toContain("acme/web");
  });
});

describe("stripPitAttribution", () => {
  it("removes trailers and the Created with footer", () => {
    const body = "What\n\nCo-Authored-By: A <a@b.c>\n\n---\n*Created with [app](https://x)*";
    expect(stripPitAttribution(body)).toBe("What");
  });
  it("leaves clean text untouched", () => expect(stripPitAttribution("a\n\nb\n")).toBe("a\n\nb\n"));
  it.each([
    "> Co-authored-by: A <a@b.c>",
    "- Generated by Claude",
    "Co-authored-by : A <a@b.c>",
    "* 🤖 Generated with [Claude Code](https://x)",
  ])("removes the variant %s", (line) => {
    expect(stripPitAttribution(`What\n\n${line}`)).toBe("What");
  });
});

describe("stripPitTitle", () => {
  it("leaves a clean title untouched", () => expect(stripPitTitle("Fix login")).toBe("Fix login"));
  it("removes trailing attribution and joins lines", () => {
    expect(stripPitTitle("Fix login\nCo-Authored-By: A <a@b.c>")).toBe("Fix login");
    expect(stripPitTitle("Fix login 🤖 Generated with [Claude Code](https://x)")).toBe("Fix login");
    expect(stripPitTitle("Fix login - co-authored-by: A <a@b.c>")).toBe("Fix login");
  });
  it("returns an empty title when nothing is left", () => {
    expect(stripPitTitle("Co-Authored-By: A <a@b.c>")).toBe("");
  });
});
