import { describe, expect, it } from "vitest";
import type { Env } from "../../types";
import { redactSpawnFailure } from "./spawn-failure-reason";

const env = (vars: Record<string, string>): Env => vars as unknown as Env;

describe("redactSpawnFailure", () => {
  it("redacts a token-shaped value in the spawn error before it is stored or posted", () => {
    const token = ["ghp", "a".repeat(36)].join("_");

    const redacted = redactSpawnFailure(`clone failed with ${token}`, env({}));

    expect(redacted).not.toContain(token);
    expect(redacted).toContain("[redacted]");
  });

  it("redacts the value of a secret variable the control plane holds", () => {
    const secret = ["plain", "value", "xyz", "9"].join("-");

    const redacted = redactSpawnFailure(
      `refused ${secret} for repo`,
      env({ SANDBOX_API_KEY: secret })
    );

    expect(redacted).not.toContain(secret);
  });

  it("leaves ordinary failure text unchanged", () => {
    expect(redactSpawnFailure("Secrets refused: repo acme/app", env({ LOG_LEVEL: "info" }))).toBe(
      "Secrets refused: repo acme/app"
    );
  });
});
