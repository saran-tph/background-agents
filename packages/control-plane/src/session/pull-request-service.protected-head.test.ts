import { describe, expect, it } from "vitest";
import { parsePitPolicy } from "../pit/policy";
import { createPitHarness, createPitInput } from "./pit-test-harness";

const policy = parsePitPolicy(
  JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "develop",
        allowedBaseBranches: ["develop"],
        protectedBranches: ["main"],
      },
    },
  })
);

describe("existing protected head", () => {
  it("still opens a PR from a protected existing branch, pushing nothing", async () => {
    const h = createPitHarness(policy, "develop", { remoteBranches: ["main", "develop"] });
    const result = await h.createPullRequest(
      createPitInput({ existingHeadBranch: "main", baseBranch: "develop" })
    );
    expect(result).toMatchObject({ kind: "created", headBranch: "main", baseBranch: "develop" });
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
    expect(h.provider.createPullRequest).toHaveBeenCalledTimes(1);
  });
});
