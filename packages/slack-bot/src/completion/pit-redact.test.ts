import { describe, expect, it } from "vitest";
import { redactTokenShapes } from "./pit-redact";

describe("redactTokenShapes", () => {
  it.each([
    "sk-or-v1-0123456789abcdef0123",
    "sk-ant-api03-AbCdEf_0123456789",
    "ghp_0123456789abcdefghij0123456789abcdef",
    "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
    "xoxb-123456789012-abcdefghijkl",
    "AKIAABCDEFGHIJKLMNOP",
  ])("redacts %s", (token) => {
    expect(redactTokenShapes(`key is ${token} ok`)).toBe("key is [redacted] ok");
  });
  it("leaves ordinary text alone", () => {
    expect(redactTokenShapes("fixed the sk-learn import in ghp docs")).toBe("fixed the sk-learn import in ghp docs");
  });
});
