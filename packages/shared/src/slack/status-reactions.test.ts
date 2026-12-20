import { describe, expect, it } from "vitest";
import {
  DEFAULT_STATUS_EMOJI,
  REQUEST_STATUSES,
  StatusReactionOverridesSchema,
  resolveStatusEmoji,
} from "./status-reactions";

describe("status reactions", () => {
  it("maps every status to its default emoji", () => {
    expect(DEFAULT_STATUS_EMOJI).toEqual({
      received: "eyes",
      "needs-choice": "question",
      starting: "hourglass_flowing_sand",
      working: "gear",
      testing: "test_tube",
      "pr-waiting": "raising_hand",
      done: "white_check_mark",
      failed: "x",
      blocked: "no_entry_sign",
      stopped: "octagonal_sign",
    });
    expect(Object.keys(DEFAULT_STATUS_EMOJI).sort()).toEqual([...REQUEST_STATUSES].sort());
  });

  it("returns the override when present and the default otherwise", () => {
    expect(resolveStatusEmoji("working", { working: "robot_face" })).toBe("robot_face");
    expect(resolveStatusEmoji("working", {})).toBe("gear");
    expect(resolveStatusEmoji("done")).toBe("white_check_mark");
  });

  it("accepts allowlisted overrides", () => {
    expect(StatusReactionOverridesSchema.parse({ working: "gear", blocked: "lock" })).toEqual({
      working: "gear",
      blocked: "lock",
    });
  });

  it("rejects emoji outside the allowlist", () => {
    expect(StatusReactionOverridesSchema.safeParse({ working: "fire" }).success).toBe(false);
  });

  it("rejects names with colon, space or uppercase", () => {
    expect(StatusReactionOverridesSchema.safeParse({ working: "gear::skin" }).success).toBe(false);
    expect(StatusReactionOverridesSchema.safeParse({ working: "gear rm" }).success).toBe(false);
    expect(StatusReactionOverridesSchema.safeParse({ working: "Gear" }).success).toBe(false);
  });

  it("rejects unknown status keys", () => {
    expect(StatusReactionOverridesSchema.safeParse({ bogus: "eyes" }).success).toBe(false);
  });
});
