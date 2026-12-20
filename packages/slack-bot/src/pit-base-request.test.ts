import { describe, expect, it } from "vitest";
import { parseRequestedBase } from "./pit-base-request";

describe("parseRequestedBase (vendor copy; the full table lives in @pit/guards)", () => {
  it("reads the requester's explicit forms", () => {
    expect(parseRequestedBase("fix login, base: develop")).toEqual({ kind: "one", branch: "develop" });
    expect(parseRequestedBase("raise the PR against pre-production")).toEqual({ kind: "one", branch: "pre-production" });
  });
  it("ignores plain prose and quoted text", () => {
    expect(parseRequestedBase("target the login page")).toEqual({ kind: "none" });
    expect(parseRequestedBase("> base: develop\nfix login")).toEqual({ kind: "none" });
  });
  it("reports two branches as many", () => {
    expect(parseRequestedBase("base: develop or PR into staging")).toEqual({ kind: "many", branches: ["develop", "staging"] });
  });
});
