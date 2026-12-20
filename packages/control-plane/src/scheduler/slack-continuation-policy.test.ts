import { describe, expect, it, vi } from "vitest";
import type { SlackAutomationEvent } from "@open-inspect/shared/triggers";
import type { AutomationRow, AutomationRunRow } from "../db/automation-store";
import { SlackContinuationPolicy } from "./slack-continuation-policy";

const EVENT = {
  channelId: "C123",
  ts: "111.333",
  threadTs: "111.222",
  text: "follow up",
  actorUserId: "U1",
} as unknown as SlackAutomationEvent;

const RUN = { id: "run-1", repo_owner: "acme", repo_name: "app" } as unknown as AutomationRunRow;
const AUTOMATION = {
  id: "auto-1",
  model: "model-1",
  reasoning_effort: null,
} as unknown as AutomationRow;
const ACTOR = { userId: "user-1", authorId: "slack:U1", context: {} } as never;

function policy(statusReactionsFor?: (automationId: string) => unknown) {
  return new SlackContinuationPolicy(
    {
      users: { getIdentity: vi.fn() },
      continuity: { resolveActor: vi.fn() },
      attribution: { resolve: vi.fn(async () => null) },
      scmProvider: "github",
      statusReactionsFor,
    } as never,
    EVENT
  );
}

describe("SlackContinuationPolicy callback context", () => {
  it("keeps the thread parent and the user message for the follow-up completion", async () => {
    const prompt = await policy().buildPrompt(RUN, ACTOR, AUTOMATION);
    const context = (prompt.body as { callbackContext: Record<string, unknown> }).callbackContext;

    expect(context).toMatchObject({ threadTs: "111.222", reactionMessageTs: "111.333" });
  });

  it("copies the per-project status overrides for the automation", async () => {
    const overrides = { working: "robot_face" };
    const prompt = await policy(() => overrides).buildPrompt(RUN, ACTOR, AUTOMATION);
    const context = (prompt.body as { callbackContext: Record<string, unknown> }).callbackContext;

    expect(context.statusReactions).toEqual(overrides);
  });

  it("carries no overrides when none are configured", async () => {
    const prompt = await policy().buildPrompt(RUN, ACTOR, AUTOMATION);
    const context = (prompt.body as { callbackContext: Record<string, unknown> }).callbackContext;

    expect(context).not.toHaveProperty("statusReactions");
  });
});
