import { describe, expect, it } from "vitest";
import { checkPitBase, checkPitPushBranch, parsePitPolicy, stripPitAttribution } from "./policy";

const raw = JSON.stringify({
  repos: { "Acme/Web": { baseBranch: "feature/base", protectedBranches: ["main", "develop"] } },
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

describe("checkPitBase", () => {
  const policy = parsePitPolicy(raw);
  it("is off without a policy", () => expect(checkPitBase(null, "acme/web", "main")).toBeNull());
  it("accepts the configured base", () => expect(checkPitBase(policy, "ACME/web", "feature/base")).toBeNull());
  it.each(["main", "develop", "feature/other", "", undefined])("refuses %s", (base) => {
    expect(checkPitBase(policy, "acme/web", base)).toContain("acme/web");
  });
  it("refuses a repo outside the policy", () => expect(checkPitBase(policy, "acme/other", "feature/base")).toContain("not managed"));
});

describe("checkPitPushBranch", () => {
  const policy = parsePitPolicy(raw);
  it("is off without a policy", () => expect(checkPitPushBranch(null, "acme/web", "main")).toBeNull());
  it("accepts pit branches, with or without refs/heads/", () => {
    expect(checkPitPushBranch(policy, "acme/web", "pit/fix-x-ab12cd")).toBeNull();
    expect(checkPitPushBranch(policy, "acme/web", "refs/heads/pit/fix-x-ab12cd")).toBeNull();
  });
  it.each(["main", "Feature/Base", "feature-x", "pit/nosuffix", "pit/fix-x-AB12CD"])("refuses %s", (ref) => {
    expect(checkPitPushBranch(policy, "acme/web", ref)).toContain("acme/web");
  });
});

describe("stripPitAttribution", () => {
  it("removes trailers and the Created with footer", () => {
    const body = "What\n\nCo-Authored-By: A <a@b.c>\n\n---\n*Created with [app](https://x)*";
    expect(stripPitAttribution(body)).toBe("What");
  });
  it("leaves clean text untouched", () => expect(stripPitAttribution("a\n\nb\n")).toBe("a\n\nb\n"));
});
