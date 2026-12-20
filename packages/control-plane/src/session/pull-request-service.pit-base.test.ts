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
const pitHead = { headBranch: "pit/fix-x-ab12cd" };

describe("Pit PR base and head rules", () => {
  it("opens a PR to any existing base, even one the policy never allowed", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(
      createPitInput({ baseBranch: "release-1.0", ...pitHead })
    );
    expect(result).toMatchObject({ kind: "created", baseBranch: "release-1.0" });
    expect(h.provider.createPullRequest).toHaveBeenCalledTimes(1);
  });
  it("opens a PR to a flagged base such as main (flags gate merges, not PR creation)", async () => {
    const h = createPitHarness(policy, "feature/base");
    expect(
      await h.createPullRequest(createPitInput({ baseBranch: "main", ...pitHead }))
    ).toMatchObject({
      kind: "created",
      baseBranch: "main",
    });
  });
  it("refuses a base that does not exist on the remote and never pushes", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(
      createPitInput({ baseBranch: "no-such-branch", ...pitHead })
    );
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain(
      'base branch "no-such-branch" does not exist'
    );
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("opens the PR against the session base when the agent names none", async () => {
    const h = createPitHarness(policy, "develop");
    expect(await h.createPullRequest(createPitInput(pitHead))).toMatchObject({
      kind: "created",
      baseBranch: "develop",
    });
  });
  it("pushes the pit branch with the control plane as before", async () => {
    const h = createPitHarness(policy, "feature/base");
    expect(
      await h.createPullRequest(createPitInput({ baseBranch: "develop", ...pitHead }))
    ).toMatchObject({
      kind: "created",
    });
    expect(h.deps.pushBranchToRemote).toHaveBeenCalledTimes(1);
  });
  it("refuses to push a non-pit checkout branch", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(createPitInput({ headBranch: "feature/pilot" }));
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain("Push refused");
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
  });
  it("does nothing without a policy", async () => {
    const h = createPitHarness(null);
    expect(await h.createPullRequest()).toMatchObject({ kind: "created" });
  });
});

describe("Pit PR existing-branch head (no push)", () => {
  it("opens a PR from an existing remote branch without pushing", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(
      createPitInput({ existingHeadBranch: "feature/pilot", baseBranch: "develop" })
    );
    expect(result).toMatchObject({
      kind: "created",
      headBranch: "feature/pilot",
      baseBranch: "develop",
      updated: false,
    });
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
    expect(h.provider.createPullRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sourceBranch: "feature/pilot", targetBranch: "develop" })
    );
  });
  it("refuses a head that does not exist on the remote", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(
      createPitInput({ existingHeadBranch: "feature/missing" })
    );
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain(
      'branch "feature/missing" does not exist'
    );
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("refuses head equal to base", async () => {
    const h = createPitHarness(policy, "feature/base");
    const result = await h.createPullRequest(
      createPitInput({ existingHeadBranch: "develop", baseBranch: "develop" })
    );
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(result.kind === "error" && result.error).toContain('head and base are both "develop"');
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
  });
  it("returns the already-open PR for the same head and base instead of opening another", async () => {
    const open = {
      number: 7,
      url: "https://github.com/acme/web/pull/7",
      lifecycleState: "open" as const,
      isDraft: false,
      headBranch: "feature/pilot",
      baseBranch: "develop",
      repoOwner: "acme",
      repoName: "web",
    };
    const h = createPitHarness(policy, "feature/base", { openPr: open });
    const result = await h.createPullRequest(
      createPitInput({ existingHeadBranch: "feature/pilot", baseBranch: "develop" })
    );
    expect(result).toMatchObject({ kind: "created", prNumber: 7, prUrl: open.url, updated: true });
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
  });
});
