import { describe, expect, it } from "vitest";
import { isHumanTurn } from "./turn-source";

describe("isHumanTurn", () => {
  it.each([
    ["slack:U1ABC", "slack"],
    ["slack:U0123456", "slack"],
    ["user-1", "web"],
    ["a1b2_c3-4", "web"],
  ])("accepts a real human turn: %s from %s", (authorId, source) => {
    expect(isHumanTurn({ authorId, source })).toBe(true);
  });

  it.each([
    ["slack:U1", "automation"],
    ["slack:U1", "github"],
    ["slack:U1", "linear"],
    ["slack:U1", "agent"],
    ["slack:U1", "api"],
    ["slack:U1", "extension"],
    ["slack:U1", "scheduler"],
    ["slack:U1", "unknown"],
    ["slack:U1", null],
    ["", "slack"],
    ["slack:", "slack"],
    ["slack:u1", "slack"],
    ["slack:U1 ", "slack"],
    ["slack:U1:extra", "slack"],
    ["anonymous", "web"],
    ["slack-bot", "web"],
    ["github-bot", "web"],
    ["linear-bot", "web"],
    ["web", "web"],
    ["slack:U1", "web"],
    ["user-1", "slack"],
    ["", "web"],
  ])("refuses: %j from %s", (authorId, source) => {
    expect(isHumanTurn({ authorId, source })).toBe(false);
  });
});
