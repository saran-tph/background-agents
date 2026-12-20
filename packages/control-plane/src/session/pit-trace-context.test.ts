import { describe, expect, it } from "vitest";
import { buildTraceContext, parseTraceMarker, TRACE_MARKER_PREFIX } from "./pit-trace-context";

const slack = JSON.stringify({ channel: "C0ACMEWEB1", threadTs: "1765998000.000100" });
const base = {
  callbackContext: slack,
  firstMessage: null,
  githubReview: false,
  repoOwner: "acme",
  repoName: "web",
  branch: "pit/fix-ab12cd",
};

describe("buildTraceContext", () => {
  it("fixer: role, slack group, repo and branch", () => {
    expect(buildTraceContext(base)).toEqual({
      role: "fixer",
      group: "C0ACMEWEB1:1765998000.000100",
      repo: "acme/web",
      branch: "pit/fix-ab12cd",
    });
  });
  it("no slack origin: no group (the harness falls back to the session id)", () => {
    expect(buildTraceContext({ ...base, callbackContext: null })).toEqual({
      role: "fixer",
      repo: "acme/web",
      branch: "pit/fix-ab12cd",
    });
  });
  it("review session reads the marker from its first message", () => {
    const marker = `${TRACE_MARKER_PREFIX}${JSON.stringify({ group: "C0ACMEWEB1:1765998000.000100", pr: 12 })}`;
    expect(
      buildTraceContext({
        ...base,
        callbackContext: null,
        githubReview: true,
        firstMessage: `You are the reviewer\n${marker}`,
      })
    ).toEqual({
      role: "reviewer",
      group: "C0ACMEWEB1:1765998000.000100",
      pr: "12",
      repo: "acme/web",
      branch: "pit/fix-ab12cd",
    });
  });
  it("a fixer session ignores a marker in its first message", () => {
    const marker = `${TRACE_MARKER_PREFIX}${JSON.stringify({ group: "C9:1.2", pr: 1 })}`;
    expect(buildTraceContext({ ...base, callbackContext: null, firstMessage: marker })).not.toHaveProperty("group");
  });
});

describe("parseTraceMarker", () => {
  it("accepts only a well-formed group and a numeric pr or part", () => {
    expect(parseTraceMarker(`${TRACE_MARKER_PREFIX}{"group":"bad group","pr":"x"}`)).toEqual({});
    expect(parseTraceMarker(`${TRACE_MARKER_PREFIX}{"group":"C1:1.2","part":3}`)).toEqual({
      group: "C1:1.2",
      part: "3",
    });
    expect(parseTraceMarker(`${TRACE_MARKER_PREFIX}{oops`)).toEqual({});
    expect(parseTraceMarker("no marker here")).toEqual({});
  });
});
