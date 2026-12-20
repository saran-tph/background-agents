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
const INT = "pit/add-export-ab12cd";
const P1 = "pit/add-export-p1-ab12cd";
const P2 = "pit/add-export-p2-ab12cd";

describe("Pit part PRs through the PR tool", () => {
  it("part 1: a session on its integration branch opens its part branch into it", async () => {
    const h = createPitHarness(policy, INT);
    const r = await h.createPullRequest(createPitInput({ headBranch: P1, baseBranch: INT }));
    expect(r).toMatchObject({ kind: "created", baseBranch: INT, headBranch: P1 });
    expect(h.deps.pushBranchToRemote).toHaveBeenCalledTimes(1);
  });
  it("part 2: a session started on the integration branch names no base", async () => {
    const h = createPitHarness(policy, INT);
    expect(await h.createPullRequest(createPitInput({ headBranch: P2 }))).toMatchObject({
      kind: "created",
      baseBranch: INT,
      headBranch: P2,
    });
  });
  it.each([
    [
      "a part head into the allowed base",
      "feature/base",
      { headBranch: P1, baseBranch: "feature/base" },
    ],
    ["a part head with no base from an allowed-base session", "feature/base", { headBranch: P1 }],
    [
      "part 1 from a session on the allowed base",
      "feature/base",
      { headBranch: P1, baseBranch: INT },
    ],
    [
      "a part head into another group's integration branch",
      "feature/base",
      { headBranch: P1, baseBranch: "pit/other-cd34ef" },
    ],
    [
      "a normal head into an integration branch",
      "feature/base",
      { headBranch: "pit/fix-x-ab12cd", baseBranch: INT },
    ],
    [
      "a reviewer-like session (base is a PR head)",
      "pit/fix-login-cd34ef",
      { headBranch: P1, baseBranch: INT },
    ],
  ])("refuses %s before any push", async (_n, sessionBase, over) => {
    const h = createPitHarness(policy, sessionBase);
    expect(await h.createPullRequest(createPitInput(over))).toMatchObject({
      kind: "error",
      status: 400,
    });
    expect(h.deps.pushBranchToRemote).not.toHaveBeenCalled();
  });
  it("does nothing without a policy", async () => {
    const h = createPitHarness(null, "feature/base", { remoteBranches: [INT, "feature/base"] });
    expect(
      await h.createPullRequest(createPitInput({ headBranch: P1, baseBranch: INT }))
    ).toMatchObject({ kind: "created" });
  });
});
