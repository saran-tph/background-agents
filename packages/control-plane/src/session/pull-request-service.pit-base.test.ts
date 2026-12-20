import { describe, expect, it } from "vitest";
import { parsePitPolicy } from "../pit/policy";
import { createPitHarness, createPitInput } from "./pit-test-harness";

const policy = parsePitPolicy(
  JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "feature/base",
        allowedBaseBranches: ["feature/base", "develop"],
        neverTargetBranches: ["master", "main", "production"],
        protectedBranches: ["main", "develop"],
      },
    },
  })
);
const head = { headBranch: "pit/fix-x-ab12cd" };

describe("Pit PR base guard", () => {
  it("refuses a session whose base is not allowed (the engine default-branch fallback) and never pushes", async () => {
    const h = createPitHarness(policy);
    const result = await h.createPullRequest();
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain("feature/base, develop");
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("refuses an agent-chosen base that is not allowed", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(createPitInput({ baseBranch: "release-1.0", ...head }));
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("refuses an agent-chosen base even when it is allowed", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(createPitInput({ baseBranch: "develop", ...head }));
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain("may not choose");
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
  });
  it("opens the PR against the session base when the agent names none", async () => {
    const h = createPitHarness(policy, "develop");
    expect(await h.createPullRequest(createPitInput(head))).toMatchObject({ kind: "created", baseBranch: "develop" });
  });
  it("accepts the agent repeating the session base", async () => {
    const h = createPitHarness(policy, "feature/base");
    expect(await h.createPullRequest(createPitInput({ baseBranch: "feature/base", ...head }))).toMatchObject({ kind: "created", baseBranch: "feature/base" });
  });
  it("does nothing without a policy", async () => {
    const h = createPitHarness(null);
    expect(await h.createPullRequest()).toMatchObject({ kind: "created" });
  });
});
