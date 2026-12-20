import { describe, expect, it } from "vitest";
import { branchMatchesPatterns } from "./branch-match";

describe("branchMatchesPatterns", () => {
  const flagged = ["main", "master", "pre-production", "production", "develop", "stage", "staging"];
  const cases: Array<[string, string[], boolean]> = [
    ["main", flagged, true],
    ["MAIN", flagged, true],
    ["feature/main", flagged, true],
    ["release/staging-2", flagged, true],
    ["staging", flagged, true],
    ["stage", flagged, true],
    ["stage", ["staging"], false],
    ["staging", ["stage"], false],
    ["pre-production", flagged, true],
    ["pre-production", ["production"], true],
    ["pre-prod", ["production"], false],
    ["feature/pilot", flagged, false],
    ["maintenance", ["main"], false],
    ["feature/mainline", ["main"], false],
    ["feature.develop_x", ["develop"], true],
    ["feature/pilot", [], false],
    ["main", [], false],
    ["main", [""], false],
    ["main", ["/"], false],
    ["hotfix/production-fix", ["production"], true],
    ["production-hotfix", ["production"], true],
    ["x/y/production", ["pre-production"], false],
  ];
  it.each(cases)("%s against %j -> %s", (branch, patterns, expected) => {
    expect(branchMatchesPatterns(branch, patterns)).toBe(expected);
  });
});
