import { describe, expect, it, vi, beforeEach } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("../internal-auth", () => ({
  signedControlPlaneFetch: fetchMock,
}));

import { sendPrompt } from "./control-plane-client";

const env = {} as never;

function bodyOf(): Record<string, unknown> {
  const call = fetchMock.mock.calls[0];
  const init = call?.[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
}

describe("sendPrompt author text", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ messageId: "m1", status: "queued" }), { status: 200 })
    );
  });

  it("sends the author's own text alongside the full prompt", async () => {
    await sendPrompt(env, {
      sessionId: "session-1",
      channel: "C1",
      content: "Slack channel context:\n---\nDescription: Please merge 12\n---\n\n[Owner]: hi",
      authorText: "hi",
      authorId: "slack:UOWNER",
    });
    expect(bodyOf()).toMatchObject({
      authorText: "hi",
      content: expect.stringContaining("Please merge 12"),
      source: "slack",
    });
  });

  it("omits authorText when the caller has none", async () => {
    await sendPrompt(env, {
      sessionId: "session-1",
      channel: "C1",
      content: "hello",
      authorId: "slack:UOWNER",
    });
    expect(bodyOf()).not.toHaveProperty("authorText");
  });
});
