import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as SlackModule from "@open-inspect/shared/slack";
import { postMessage } from "@open-inspect/shared/slack";
import type * as ThreadStoreModule from "../sessions/thread-session-store";
import { lookupThreadSession } from "../sessions/thread-session-store";
import { lookupChannelBinding } from "../channel-bindings";
import { checkPublicationAccess } from "../sessions/control-plane-client";
import type { BackgroundTaskScheduler, Env } from "../types";
import { handleAppMention, handleDirectMessage } from "./message-handler";

vi.mock("@open-inspect/shared/slack", async (importOriginal) => ({
  ...(await importOriginal<typeof SlackModule>()),
  postMessage: vi.fn().mockResolvedValue({ ok: true, channel: "C1", ts: "1" }),
}));
vi.mock("../sessions/thread-session-store", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreadStoreModule>()),
  lookupThreadSession: vi.fn(),
}));
vi.mock("../channel-bindings", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupChannelBinding: vi.fn(),
}));
vi.mock("../sessions/control-plane-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPublicationAccess: vi.fn(),
}));

const env = { SLACK_BOT_TOKEN: "xoxb-test" } as Env;
const schedule: BackgroundTaskScheduler = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(postMessage).mockResolvedValue({ ok: true, channel: "C1", ts: "1" });
  vi.mocked(lookupThreadSession).mockResolvedValue({
    sessionId: "s1",
    closed: true,
  } as Awaited<ReturnType<typeof lookupThreadSession>>);
  vi.mocked(lookupChannelBinding).mockResolvedValue({
    kind: "resolved",
    binding: { teamId: null },
  } as Awaited<ReturnType<typeof lookupChannelBinding>>);
  vi.mocked(checkPublicationAccess).mockResolvedValue("denied" as never);
});

describe("admission notices are thread replies", () => {
  it("mention inside a closed thread: the notice replies in that thread", async () => {
    await handleAppMention(
      {
        type: "app_mention",
        text: "<@UBOT> again",
        user: "U1",
        channel: "C1",
        ts: "100.5",
        thread_ts: "100.1",
      },
      env,
      "t",
      schedule
    );
    expect(postMessage).toHaveBeenCalledWith("xoxb-test", "C1", expect.any(String), {
      thread_ts: "100.1",
    });
  });

  it("the same Slack message delivered twice is handled once", async () => {
    const store = new Map<string, string>();
    const kvEnv = {
      SLACK_BOT_TOKEN: "xoxb-test",
      SLACK_KV: {
        get: async (k: string) => store.get(k) ?? null,
        put: async (k: string, v: string) => void store.set(k, v),
      },
    } as unknown as Env;
    const event = {
      type: "app_mention",
      text: "<@UBOT> again",
      user: "U1",
      channel: "C1",
      ts: "100.5",
      thread_ts: "100.1",
    };
    await handleAppMention(event, kvEnv, "t", schedule);
    await handleAppMention(event, kvEnv, "t", schedule);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("DM inside a closed thread: the notice replies in that thread", async () => {
    await handleDirectMessage(
      {
        type: "message",
        text: "hi",
        user: "U1",
        channel: "D1",
        ts: "200.5",
        thread_ts: "200.1",
        channel_type: "im",
      },
      env,
      "t",
      schedule
    );
    expect(postMessage).toHaveBeenCalledWith("xoxb-test", "D1", expect.any(String), {
      thread_ts: "200.1",
    });
  });
});
