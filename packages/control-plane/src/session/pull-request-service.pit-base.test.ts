import { describe, expect, it } from "vitest";
import type { PitPolicy } from "../pit/policy";
import { createPitHarness, createPitInput } from "./pit-test-harness";

const policy: PitPolicy = {
  repos: { "acme/web": { baseBranch: "feature/base", protectedBranches: ["main"] } },
};

describe("Pit PR base guard", () => {
  it("refuses the default-branch fallback and never pushes", async () => {
    const h = createPitHarness(policy);
    const result = await h.createPullRequest();
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain("feature/base");
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("refuses an agent-chosen base", async () => {
    const h = createPitHarness(policy);
    const result = await h.createPullRequest(createPitInput({ baseBranch: "release-1.0", headBranch: "pit/fix-x-ab12cd" }));
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("accepts the configured base", async () => {
    const h = createPitHarness(policy);
    const result = await h.createPullRequest(createPitInput({ baseBranch: "feature/base", headBranch: "pit/fix-x-ab12cd" }));
    expect(result).toMatchObject({ kind: "created", baseBranch: "feature/base" });
  });
  it("does nothing without a policy", async () => {
    const h = createPitHarness(null);
    expect(await h.createPullRequest()).toMatchObject({ kind: "created" });
  });
});
