import { describe, expect, it } from "vitest";
import { parsePitPolicy } from "./policy";

const raw = (noMergeBranches: unknown) =>
  JSON.stringify({
    repos: { "acme/web": { baseBranch: "develop", protectedBranches: [], noMergeBranches } },
  });

describe("noMergeBranches wildcard footgun", () => {
  it.each([["release/*"], ["*"], ["hotfix*"]])(
    "refuses the pattern %j at parse time",
    (pattern) => {
      expect(() => parsePitPolicy(raw([pattern]))).toThrow(/unsupported/);
    }
  );
  it("names the repo and tells the operator to list exact names", () => {
    expect(() => parsePitPolicy(raw(["release/*"]))).toThrow(
      'PIT_POLICY repo acme/web noMergeBranches entry "release/*" uses *, which is unsupported: list exact branch names'
    );
  });
  it("keeps exact names working", () => {
    expect(parsePitPolicy(raw(["release-2"]))?.repos["acme/web"]?.noMergeBranches).toEqual([
      "release-2",
    ]);
  });
});
