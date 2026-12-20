import { describe, expect, it } from "vitest";
import { slackCallbackContextSchema } from "./session-api";

const BASE = {
  source: "slack",
  channel: "C0123456789",
  threadTs: "1700000000.000001",
  repoFullName: "acme/app",
  model: "model-1",
};

describe("slackCallbackContextSchema statusReactions", () => {
  it("keeps a valid per-project override through the session context", () => {
    const parsed = slackCallbackContextSchema.parse({
      ...BASE,
      statusReactions: { working: "robot_face" },
    });

    expect(parsed.statusReactions).toEqual({ working: "robot_face" });
  });

  it("rejects an override emoji outside the allowlist", () => {
    expect(
      slackCallbackContextSchema.safeParse({ ...BASE, statusReactions: { working: "gear; rm" } })
        .success
    ).toBe(false);
  });

  it("keeps the pull request state on a completion context", () => {
    expect(
      slackCallbackContextSchema.parse({ ...BASE, pullRequestState: "open" }).pullRequestState
    ).toBe("open");
  });

  it("parses a context without an override unchanged", () => {
    expect(slackCallbackContextSchema.parse(BASE).statusReactions).toBeUndefined();
  });
});
