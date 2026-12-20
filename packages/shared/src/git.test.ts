import { describe, expect, it } from "vitest";
import {
  extractSessionIdFromBranch,
  generateBranchName,
  isInspectBranch,
  normalizeBranchName,
} from "./git";

describe("normalizeBranchName", () => {
  it("trims and lowercases branch names", () => {
    expect(normalizeBranchName(" Feature/Test ")).toBe("feature/test");
  });
});

describe("generateBranchName", () => {
  it("generates lowercase open-inspect branches", () => {
    expect(generateBranchName("Session-ABC")).toBe("pit/change-sessio");
    expect(generateBranchName("abcdef0123456789", "Fix login: redirect loop!")).toBe(
      "pit/fix-login-redirect-loop-abcdef"
    );
  });
});

describe("extractSessionIdFromBranch", () => {
  it("extracts lowercase session IDs from inspect branches", () => {
    expect(extractSessionIdFromBranch(" Pit/Fix-Login-ABCDEF ")).toBe("abcdef");
    expect(extractSessionIdFromBranch("pit/no-short-id")).toBeNull();
    expect(extractSessionIdFromBranch("open-inspect/session-abc")).toBeNull();
  });
});

describe("isInspectBranch", () => {
  it("matches inspect branches case-insensitively", () => {
    expect(isInspectBranch(" PIT/Session-ABC ")).toBe(true);
  });
});
