import { describe, expect, it } from "vitest";
import { derivePromptSource } from "./session-prompt";

describe("derivePromptSource", () => {
  it.each([
    [{ kind: "service", service: "slack-bot", actor: null }, "slack"],
    [{ kind: "service", service: "github-bot", actor: null }, "github"],
    [{ kind: "service", service: "linear-bot", actor: null }, "linear"],
    [{ kind: "service", service: "web", actor: null }, "web"],
    [{ kind: "user", userId: "user-1" }, "web"],
    [{ kind: "personal-access-token", userId: "user-1", tokenId: "t", grant: [] }, "api"],
    [{ kind: "sandbox", sessionId: "session-1" }, "agent"],
  ] as const)("derives the source from %j as %s", (principal, expected) => {
    expect(derivePromptSource(principal)).toBe(expected);
  });

  it("refuses a caller it cannot place", () => {
    expect(derivePromptSource(undefined)).toBeNull();
  });
});
