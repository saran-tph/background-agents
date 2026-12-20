import { describe, expect, it } from "vitest";
import { createPitHarness, createPitInput } from "./pit-test-harness";

describe("Pit PR body", () => {
  it("has no Created with footer", async () => {
    const h = createPitHarness(null);
    await h.createPullRequest(createPitInput({ body: "What changed" }));
    expect(h.provider.createPullRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ body: "What changed" })
    );
  });
  it("strips agent-written attribution", async () => {
    const h = createPitHarness(null);
    await h.createPullRequest(
      createPitInput({ body: "What changed\n\nCo-Authored-By: A <a@b.c>\n\n🤖 Generated with [Claude Code](https://x)" })
    );
    expect(h.provider.createPullRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ body: "What changed" })
    );
  });
});
