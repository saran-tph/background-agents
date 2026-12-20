import { describe, expect, it } from "vitest";
import { parsePitOwners, resolvePitRole } from "./roles";
import { parsePitPolicy } from "./policy";

describe("parsePitOwners", () => {
  it("reads a comma-separated Slack member id list", () => {
    expect(parsePitOwners(" UOWNER , UOTHER,, ")).toEqual(["UOWNER", "UOTHER"]);
  });
  it("is empty when unset", () => {
    expect(parsePitOwners(undefined)).toEqual([]);
    expect(parsePitOwners("  ")).toEqual([]);
  });
});

describe("resolvePitRole", () => {
  const owners = ["UOWNER"];
  const admins = ["UADMIN"];
  it.each([
    ["slack:UOWNER", "owner", "UOWNER"],
    ["slack:UADMIN", "admin", "UADMIN"],
    ["slack:UMEMBER", "member", "UMEMBER"],
    ["slack:uowner", "member", "uowner"],
    ["web-user-1", "member", null],
    [null, "member", null],
    ["slack:", "member", null],
  ])("author %j -> %s", (authorId, role, slackId) => {
    expect(resolvePitRole({ authorId, owners, admins })).toEqual({ role, slackId });
  });
  it("gives owner precedence over admin", () => {
    expect(resolvePitRole({ authorId: "slack:UOWNER", owners, admins: ["UOWNER"] }).role).toBe(
      "owner"
    );
  });
  it("is a member with no owners configured", () => {
    expect(resolvePitRole({ authorId: "slack:UOWNER", owners: [], admins: [] }).role).toBe(
      "member"
    );
  });
});

describe("admins policy field", () => {
  const raw = (extra: Record<string, unknown>) =>
    JSON.stringify({
      repos: { "a/b": { baseBranch: "develop", protectedBranches: [], ...extra } },
    });
  it("defaults to no admins", () => {
    expect(parsePitPolicy(raw({}))?.repos["a/b"]?.admins).toEqual([]);
  });
  it("reads the repo's admins", () => {
    expect(parsePitPolicy(raw({ admins: ["UADMIN"] }))?.repos["a/b"]?.admins).toEqual(["UADMIN"]);
  });
  it("refuses malformed admins", () => {
    expect(() => parsePitPolicy(raw({ admins: "UADMIN" }))).toThrow("a/b");
  });
});

describe("resolvePitRole web owners", () => {
  const owners = ["UOWNER"];
  const webOwners = ["user_abc"];
  it.each([
    ["web turn, listed web owner", "user_abc", "web", "owner"],
    ["web turn, unlisted user", "user_xyz", "web", "member"],
    ["web turn, Slack owner id is not a web owner", "UOWNER", "web", "member"],
    ["slack turn, web owner id is ignored", "slack:user_abc", "slack", "member"],
    ["slack turn, Slack owner", "slack:UOWNER", "slack", "owner"],
    ["web turn, Slack-shaped id in the web list", "slack:UWEB", "web", "member"],
  ])("%s -> %s", (_label, authorId, source, role) => {
    const listed = authorId === "slack:UWEB" ? ["slack:UWEB"] : webOwners;
    expect(resolvePitRole({ authorId, source, owners, webOwners: listed, admins: [] }).role).toBe(
      role
    );
  });
  it("gives a web owner no Slack id", () => {
    expect(
      resolvePitRole({ authorId: "user_abc", source: "web", owners, webOwners, admins: [] })
    ).toEqual({ role: "owner", slackId: null });
  });
  it("never makes an admin from a web id", () => {
    expect(
      resolvePitRole({
        authorId: "user_abc",
        source: "web",
        owners: [],
        webOwners: [],
        admins: ["user_abc"],
      }).role
    ).toBe("member");
  });
});
