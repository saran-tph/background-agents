import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import type * as SandboxStatusModule from "./sandbox-status";

const { handleSandboxStatusCommand, handleAppMention, handleDirectMessage, handleChannelTrigger } =
  vi.hoisted(() => ({
    handleSandboxStatusCommand: vi.fn(async () => {}),
    handleAppMention: vi.fn(async () => {}),
    handleDirectMessage: vi.fn(async () => {}),
    handleChannelTrigger: vi.fn(async () => {}),
  }));

vi.mock("./sandbox-status", async (importOriginal) => ({
  ...(await importOriginal<typeof SandboxStatusModule>()),
  handleSandboxStatusCommand,
}));
vi.mock("./message-handler", () => ({
  handleAppMention,
  handleDirectMessage,
  handleUntaggedThreadReply: vi.fn(async () => false),
}));
vi.mock("../channel-trigger", () => ({ handleChannelTrigger }));
vi.mock("../app-home", () => ({ publishAppHome: vi.fn(async () => {}) }));

import { handleSlackEvent } from "./dispatcher";

const env = {} as Env;
const schedule = (() => {}) as never;

function mention(text: string) {
  return {
    type: "event_callback",
    event: { type: "app_mention", text, user: "U1", channel: "C1", ts: "1700.2" },
  } as never;
}

function dm(text: string) {
  return {
    type: "event_callback",
    event: { type: "message", channel_type: "im", text, user: "U1", channel: "D1", ts: "1700.3" },
  } as never;
}

describe("handleSlackEvent sandbox status routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers an @Pit sandboxes mention without starting a session", async () => {
    await handleSlackEvent(mention("<@U0BOT> sandboxes"), env, "trace-1", schedule);

    expect(handleSandboxStatusCommand).toHaveBeenCalledWith(
      { channel: "C1", user: "U1", threadTs: "1700.2" },
      env,
      "trace-1"
    );
    expect(handleAppMention).not.toHaveBeenCalled();
  });

  it("answers a DM sandbox status without starting a session", async () => {
    await handleSlackEvent(dm("sandbox status"), env, "trace-2", schedule);

    expect(handleSandboxStatusCommand).toHaveBeenCalledTimes(1);
    expect(handleDirectMessage).not.toHaveBeenCalled();
  });

  it("leaves an ordinary request on the normal session path", async () => {
    await handleSlackEvent(mention("<@U0BOT> fix the login bug"), env, "trace-3", schedule);

    expect(handleSandboxStatusCommand).not.toHaveBeenCalled();
    expect(handleAppMention).toHaveBeenCalledTimes(1);
  });
});
