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
  it("strips attribution from the title", async () => {
    const h = createPitHarness(null);
    await h.createPullRequest(
      createPitInput({ title: "Fix login 🤖 Generated with [Claude Code](https://x)" })
    );
    expect(h.provider.createPullRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ title: "Fix login" })
    );
  });
  it("refuses a title that is only attribution", async () => {
    const h = createPitHarness(null);
    const result = await h.createPullRequest(
      createPitInput({ title: "Co-Authored-By: A <a@b.c>" })
    );
    expect(result).toMatchObject({ kind: "error", status: 400 });
    expect(h.provider.createPullRequest).not.toHaveBeenCalled();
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
