import { describe, expect, it } from "vitest";
import type { PitPolicy } from "../pit/policy";
import { createPitHarness, createPitInput } from "./pit-test-harness";

const policy: PitPolicy = {
  repos: {
    "acme/web": {
      baseBranch: "feature/base",
      allowedBaseBranches: ["feature/base"],
      neverTargetBranches: ["master", "main", "production"],
      noMergeBranches: ["main"],
      admins: [],
      protectedBranches: ["main"],
    },
  },
};
const ok = { baseBranch: "feature/base" };

describe("Pit push branch guard", () => {
  it.each(["feature-x", "pit/nosuffix"])("refuses head %s before any push", async (headBranch) => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(createPitInput({ ...ok, headBranch }));
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
  });
  it("never pushes the base: a requested head equal to it falls back to the generated branch", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(createPitInput({ ...ok, headBranch: "Feature/Base" }));
    expect(result).toMatchObject({ kind: "created", headBranch: "pit/change-sessio" });
  });
  it("accepts a pit branch", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(
      createPitInput({ ...ok, headBranch: "pit/fix-x-ab12cd" })
    );
    expect(result).toMatchObject({ kind: "created", headBranch: "pit/fix-x-ab12cd" });
    expect(h.deps.pushBranchToRemote).toHaveBeenCalledTimes(1);
  });
  it("accepts the generated branch when the agent names none", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(createPitInput(ok));
    expect(result).toMatchObject({ kind: "created", headBranch: "pit/change-sessio" });
  });
  it("is off without a policy", async () => {
    const h = createPitHarness(null);
    expect(await h.createPullRequest(createPitInput({ headBranch: "feature-x" }))).toMatchObject({
      kind: "created",
    });
  });
});
