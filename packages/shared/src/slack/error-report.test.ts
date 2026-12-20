import { describe, expect, it } from "vitest";
import { describeFailure } from "./failure-messages";
import {
  buildDebugReport,
  DEBUG_REPORT_MAX_BYTES,
  DEBUG_REPORT_MAX_FRAMES,
  DEBUG_REPORT_MAX_LOG_LINES,
  sanitiseStack,
} from "./error-report";

const SECRET = ["sk-or-v1", "abcdefghijklmnopqrstuvwx"].join("-");

function reportFor(overrides: Partial<Parameters<typeof buildDebugReport>[0]> = {}): string {
  const error = {
    source: "control-plane" as const,
    httpStatus: 500,
    message: `failed with ${SECRET}`,
    traceId: "trace-9",
  };
  return buildDebugReport({
    failure: describeFailure(error),
    error,
    component: "control-plane",
    deployment: "pit-staging",
    context: { repo: "acme/app", harness: "opencode", requestText: "fix it" },
    secretValues: [],
    ...overrides,
  });
}

describe("buildDebugReport", () => {
  it("contains the required sections in order", () => {
    const report = reportFor({
      stack: "Error: x\n    at f (/Users/alice/pit/packages/control-plane/src/a.ts:1:1)",
    });
    const headings = [
      "## Error",
      "## Identifiers",
      "## Context",
      "## Stack trace",
      "## Last 40 log lines",
      "## Fix prompt for a coding agent",
    ];
    let cursor = 0;
    for (const heading of headings) {
      const at = report.indexOf(heading, cursor);
      expect(at).toBeGreaterThan(-1);
      cursor = at;
    }
    expect(report).toContain("trace id: trace-9");
    expect(report).toContain("**What to do:** ");
    expect(report).toContain("Run bash scripts/gates.sh.");
  });

  it("never includes the secret shape, env values or absolute home paths", () => {
    const report = reportFor({
      stack: `Error: ${SECRET}\n    at f (/Users/alice/pit/packages/control-plane/src/a.ts:1:1)\n    at g (/home/bob/x.js:2:2)`,
      logLines: [`token=${SECRET}`, "ok line"],
      context: { requestText: `please use ${SECRET}` },
    });
    expect(report).not.toContain(SECRET);
    expect(report).not.toContain("/Users/alice");
    expect(report).not.toContain("/home/bob");
    expect(report).toContain("packages/control-plane/src/a.ts");
  });

  it("caps the stack at 30 frames and the logs at 40 lines", () => {
    const stack = Array.from(
      { length: 80 },
      (_, i) => `    at frame${i} (/x/packages/a.ts:${i}:1)`
    ).join("\n");
    const logLines = Array.from({ length: 60 }, (_, i) => `log ${i}`);
    const report = reportFor({ stack, logLines });
    expect(report).not.toContain("frame30");
    expect(report).toContain("frame29");
    expect(report).not.toContain("log 19\n");
    expect(report).toContain(`log ${60 - DEBUG_REPORT_MAX_LOG_LINES}`);
    expect(sanitiseStack(stack).split("\n").length).toBe(DEBUG_REPORT_MAX_FRAMES);
  });

  it("is size capped at 64 KB", () => {
    const report = reportFor({ logLines: Array.from({ length: 40 }, () => "x".repeat(10_000)) });
    expect(new TextEncoder().encode(report).byteLength).toBeLessThanOrEqual(DEBUG_REPORT_MAX_BYTES);
  });

  it("redacts a secret that straddles the 300 character reason cut before truncating", () => {
    const report = reportFor({
      failure: describeFailure({ source: "slack-bot", message: "x" }),
      error: { source: "slack-bot", message: `${"a".repeat(295)} ${SECRET}`, traceId: "t" },
    });
    expect(report).not.toContain("sk-");
    expect(report).toContain("[red");
  });

  it("redacts a secret that straddles the 200 character request text cut before truncating", () => {
    const report = reportFor({ context: { requestText: `${"a".repeat(195)} ${SECRET}` } });
    expect(report).not.toContain("sk-");
  });

  it("redacts a multi-line PEM block in the stack trace and the log lines as a whole", () => {
    const pem = [
      ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
      ["MIIBOgIBAAJBAKj34GkxFh", "D90vcNLYLInFEX6Ppy"].join(""),
      ["KUpRKfFLfRYC9AIKjbJTWit", "+Cqvjc"].join(""),
      ["-----END", "RSA PRIVATE KEY-----"].join(" "),
    ].join("\n");
    const report = reportFor({
      stack: `Error: key\n${pem}\n    at f (/x/packages/a.ts:1:1)`,
      logLines: [`loaded ${pem}`, "after"],
    });
    expect(report).not.toContain("MIIBOg");
    expect(report).not.toContain("KUpRKf");
    expect(report).toContain("after");
  });

  it("redacts a multi-line env value that spans stack frames", () => {
    const envValue = "first-secret-part-abc\nsecond-secret-part-def";
    const report = reportFor({
      stack: `Error: x\n    at f (/x/packages/a.ts:1:1) ${envValue}\n    at g (/x/packages/b.ts:2:2)`,
      logLines: [envValue],
      secretValues: [envValue],
    });
    expect(report).not.toContain("second-secret-part-def");
    expect(report).not.toContain("first-secret-part-abc");
  });

  it("caps the report at a byte budget without splitting a multibyte character", () => {
    const report = reportFor({ logLines: Array.from({ length: 40 }, () => "é".repeat(4000)) });
    expect(new TextEncoder().encode(report).byteLength).toBeLessThanOrEqual(DEBUG_REPORT_MAX_BYTES);
    expect(report).toContain("[report truncated at 64 KB]");
    expect(report).not.toContain("\uFFFD");
  });

  it("keeps the request text to 200 characters and redacts it", () => {
    const report = reportFor({ context: { requestText: `${"a".repeat(250)} ${SECRET}` } });
    expect(report).not.toContain(SECRET);
    expect(report).not.toContain("a".repeat(201));
  });
});
