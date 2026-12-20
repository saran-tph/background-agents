import { describe, expect, it } from "vitest";
import { slackCallbackContextSchema } from "./callback-context";

const BASE = {
  source: "slack",
  channel: "C123",
  threadTs: "111.222",
  repoFullName: "acme/app",
  model: "model-1",
};

describe("slack-bot callback context", () => {
  it("drops an override outside the allowlist instead of rejecting the callback", () => {
    const parsed = slackCallbackContextSchema.safeParse({
      ...BASE,
      statusReactions: { working: "gear; rm" },
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.statusReactions).toBeUndefined();
  });

  it("keeps a valid override", () => {
    const parsed = slackCallbackContextSchema.parse({
      ...BASE,
      statusReactions: { working: "robot_face" },
    });

    expect(parsed.statusReactions).toEqual({ working: "robot_face" });
  });

  it.each([
    ["open", "open"],
    ["unknown", "unknown"],
    ["maybe", undefined],
    [true, undefined],
  ])("reads pullRequestState %j as %j", (input, expected) => {
    expect(
      slackCallbackContextSchema.parse({ ...BASE, pullRequestState: input }).pullRequestState
    ).toBe(expected);
  });
});
