import { describe, expect, it } from "vitest";
import { promptAuthorText } from "./session-prompt";

const slackBot = { kind: "service", service: "slack-bot", actor: null } as const;
const webService = { kind: "service", service: "web", actor: null } as const;
const githubBot = { kind: "service", service: "github-bot", actor: null } as const;
const user = { kind: "user", userId: "user-1" } as const;
const pat = { kind: "personal-access-token", userId: "user-1", tokenId: "t", grant: [] } as const;
const sandbox = { kind: "sandbox", sessionId: "session-1" } as const;

describe("promptAuthorText", () => {
  it("accepts the author's text from the slack-bot service", () => {
    expect(promptAuthorText(slackBot, "merge 12")).toBe("merge 12");
  });
  it.each([
    ["web service", webService],
    ["github bot", githubBot],
    ["web user", user],
    ["personal access token", pat],
    ["sandbox", sandbox],
  ] as const)("ignores authorText from %s", (_label, principal) => {
    expect(promptAuthorText(principal, "merge 12")).toBeUndefined();
  });
  it("is absent when the body carries none", () => {
    expect(promptAuthorText(slackBot, undefined)).toBeUndefined();
  });
  it("is absent for a caller it cannot place", () => {
    expect(promptAuthorText(undefined, "merge 12")).toBeUndefined();
  });
});
