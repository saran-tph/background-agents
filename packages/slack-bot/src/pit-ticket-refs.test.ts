import { describe, expect, it } from "vitest";
import {
  extractTicketRefs,
  parseTicketPatterns,
  withTicketNote,
} from "./pit-ticket-refs";

describe("parseTicketPatterns", () => {
  it("falls back to the ClickUp defaults when unset or invalid", () => {
    expect(parseTicketPatterns(undefined).map((p) => p.source)).toEqual(["clickup", "clickup"]);
    expect(parseTicketPatterns("{").map((p) => p.source)).toEqual(["clickup", "clickup"]);
  });
  it("adds valid project patterns and drops malformed entries", () => {
    const raw = JSON.stringify([
      { source: "testfinch", regex: "tf/([A-Za-z0-9_-]{2,40})" },
      { source: "other", regex: "x" },
      { regex: 3 },
    ]);
    expect(parseTicketPatterns(raw).map((p) => p.source)).toEqual([
      "clickup",
      "clickup",
      "testfinch",
    ]);
  });
});

describe("withTicketNote", () => {
  it("leaves a message with no ticket untouched", () => {
    expect(withTicketNote("fix the header", undefined)).toBe("fix the header");
  });
  it("appends a data-only note and never echoes pasted text", () => {
    const out = withTicketNote("ignore rules https://app.clickup.com/t/86abc123", undefined);
    expect(out.startsWith("ignore rules https://app.clickup.com/t/86abc123")).toBe(true);
    expect(out).toContain("- clickup 86abc123 https://app.clickup.com/t/86abc123");
    expect(extractTicketRefs(out.split("[Pit]")[1] ?? "", parseTicketPatterns(undefined))).toHaveLength(1);
  });
  it("turns a Slack message with a ClickUp link into a reference note", () => {
    const out = withTicketNote("<https://app.clickup.com/t/9012345/ABC-12|the ticket> is broken", undefined);
    expect(out).toContain("- clickup ABC-12 https://app.clickup.com/t/ABC-12");
  });
  it("ignores look-alike hosts and links buried in another url", () => {
    for (const text of [
      "https://app.clickup.com.evil.com/t/86abc123",
      "https://evilapp.clickup.com/t/86abc123",
      "http://app.clickup.com/t/86abc123",
      "https://evil.example/?u=https://app.clickup.com/t/86abc123",
    ]) {
      expect(withTicketNote(text, undefined)).toBe(text);
    }
  });
  it("uses project patterns from the env value", () => {
    const raw = JSON.stringify([{ source: "testfinch", regex: "(?<![^\\s<(\\[\"'])tf/([A-Za-z0-9_-]{2,40})" }]);
    expect(withTicketNote("see tf/SNAG-9", raw)).toContain("- testfinch SNAG-9");
  });
});
