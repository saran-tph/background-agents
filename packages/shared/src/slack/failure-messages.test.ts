import { describe, expect, it } from "vitest";
import { createFailureThrottle, describeFailure, formatFailureMessage } from "./failure-messages";
import { redactFailureText, sanitiseFailureReason, secretValuesFromEnv } from "./failure-redaction";

const SECRET_SHAPES = [
  ["sk-or-v1", "abcdefghijklmnopqrstuvwx"].join("-"),
  ["xoxb", "1234567890-abcdefghij"].join("-"),
  ["ghp", "abcdefghijklmnopqrstuvwxyz0123"].join("_"),
];

describe("describeFailure", () => {
  it.each([
    [
      {
        source: "control-plane" as const,
        httpStatus: 409,
        message: "Session refused: Pit runs only the claude harness, not opencode",
      },
      "I could not start: this deployment only runs the Claude Agent harness.",
      "failed",
    ],
    [
      { source: "control-plane" as const, httpStatus: 409, code: "target_team_missing_grant" },
      "I am not allowed to work on that repository.",
      "blocked",
    ],
    [
      { source: "control-plane" as const, httpStatus: 403, code: "repo_not_granted" },
      "I am not allowed to work on that repository.",
      "blocked",
    ],
    [
      { source: "slack-bot" as const, message: "This channel is not bound to a team" },
      "This channel is not bound to a team.",
      "blocked",
    ],
    [
      { source: "control-plane" as const, httpStatus: 400, code: "pit_base_not_allowed" },
      "That base branch is not allowed for this project.",
      "blocked",
    ],
    [
      { source: "control-plane" as const, httpStatus: 503, message: "pit: missing" },
      "Pit's policy is not loaded.",
      "failed",
    ],
    [
      { source: "control-plane" as const, httpStatus: 403, code: "guard_attribution" },
      "A Pit safety rule stopped the work: guard_attribution.",
      "blocked",
    ],
    [
      { source: "harness" as const, httpStatus: 429, message: "rate limited" },
      "The model provider limit was reached (spend cap or rate limit).",
      "failed",
    ],
    [
      { source: "harness" as const, httpStatus: 401, message: "invalid x-api-key" },
      "The model provider rejected the key.",
      "failed",
    ],
    [
      { source: "sandbox" as const, message: "sandbox boot timed out" },
      "The sandbox did not start.",
      "failed",
    ],
    [
      { source: "janitor" as const, message: "run stopped: inactivity timeout" },
      "The run was stopped by Pit.",
      "blocked",
    ],
  ])("maps %j", (input, headline, status) => {
    const description = describeFailure(input);
    expect(description.headline).toBe(headline);
    expect(description.status).toBe(status);
    expect(description.whatToDo.length).toBeGreaterThan(0);
  });

  it("falls back to the generic message for unknown errors", () => {
    const description = describeFailure({ source: "slack-bot", message: "boom" });
    expect(description.headline).toBe("Something went wrong on my side.");
    expect(description.whatToDo).toBe("Share the trace id with an admin.");
  });
});

describe("formatFailureMessage", () => {
  it("posts one short message with the trace id and no broadcast mentions", () => {
    const text = formatFailureMessage(describeFailure({ source: "slack-bot", message: "boom" }), {
      traceId: "trace-123",
      reason: "<!channel> failed <!here>",
    });
    expect(text).toContain("trace id `trace-123`");
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<!here>");
    expect(text.split("\n").length).toBeLessThanOrEqual(4);
  });

  it("never prints secret-shaped text from the reason", () => {
    const text = formatFailureMessage(describeFailure({ source: "slack-bot", message: "x" }), {
      reason: SECRET_SHAPES.join(" "),
    });
    for (const shape of SECRET_SHAPES) expect(text).not.toContain(shape);
  });
});

describe("redactFailureText", () => {
  it.each(SECRET_SHAPES)("redacts the token shape %s", (shape) => {
    expect(redactFailureText(`key is ${shape} here`)).toBe("key is [redacted] here");
  });

  it("redacts URL credentials, auth headers and env assignments", () => {
    const out = redactFailureText(
      "GET https://user:hunter2pass@example.com/x Authorization: Bearer abcdefghijkl1234 OPENROUTER_API_KEY=plainvalue123"
    );
    expect(out).not.toContain("hunter2pass");
    expect(out).not.toContain("abcdefghijkl1234");
    expect(out).not.toContain("plainvalue123");
  });

  it("removes literal values of secret-named env entries, longest first", () => {
    const env = {
      SLACK_BOT_TOKEN: ["xoxb", "literal-value-1"].join("-"),
      OTHER: "not-a-secret-value",
    };
    const values = secretValuesFromEnv(env);
    expect(values).toEqual([["xoxb", "literal-value-1"].join("-")]);
    expect(
      redactFailureText(
        `token ${["xoxb", "literal-value-1"].join("-")} and not-a-secret-value`,
        values
      )
    ).toBe("token [redacted] and not-a-secret-value");
  });

  it("treats AUTH-named env entries as secrets, including LANGFUSE_AUTH", () => {
    const values = secretValuesFromEnv({
      LANGFUSE_AUTH: "Basic c2VjcmV0LWxhbmdmdXNl",
      MY_AUTHORIZATION_HEADER: "bearer-value-99887766",
      PLAIN_NAME: "not-a-secret-at-all",
    });
    expect(values).toEqual(
      expect.arrayContaining(["Basic c2VjcmV0LWxhbmdmdXNl", "bearer-value-99887766"])
    );
    expect(values).not.toContain("not-a-secret-at-all");
  });

  it("replaces absolute home paths with ~", () => {
    expect(redactFailureText("at /Users/alice/code/app.ts and /home/bob/x")).toBe(
      "at ~/code/app.ts and ~/x"
    );
  });
});

describe("sanitiseFailureReason", () => {
  it("strips stack frames and bounds the length", () => {
    const reason = sanitiseFailureReason(
      `first line\n    at run (/Users/alice/x.ts:1:2)\n${"a".repeat(500)}`
    );
    expect(reason).not.toContain("at run");
    expect(reason).not.toContain("/Users/alice");
    expect(reason!.length).toBeLessThanOrEqual(300);
  });
});

describe("createFailureThrottle", () => {
  it("allows one post per key per window", () => {
    let now = 0;
    const throttle = createFailureThrottle(60_000, () => now);
    expect(throttle.allow("T1:code")).toBe(true);
    expect(throttle.allow("T1:code")).toBe(false);
    expect(throttle.allow("T2:code")).toBe(true);
    now = 60_000;
    expect(throttle.allow("T1:code")).toBe(true);
  });
});
