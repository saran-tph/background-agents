import { describe, expect, it } from "vitest";
import { parseSlackOrigin, resolveNotifyThread } from "./pit-slack-thread";

const origin = { channel: "C1", threadTs: "100.1" };

describe("resolveNotifyThread", () => {
  it("uses the origin thread when posting to the request channel, ignoring the agent's value", () => {
    expect(
      resolveNotifyThread({ targetChannelId: "C1", requestThreadTs: undefined, origin })
    ).toEqual({ threadTs: "100.1", source: "origin" });
    expect(
      resolveNotifyThread({ targetChannelId: "C1", requestThreadTs: "999.9", origin })
    ).toEqual({ threadTs: "100.1", source: "origin" });
  });
  it("uses the agent's thread in another channel", () => {
    expect(
      resolveNotifyThread({ targetChannelId: "C2", requestThreadTs: "50.5", origin })
    ).toEqual({ threadTs: "50.5", source: "request" });
  });
  it("no thread in another channel: empty thread, which the client turns into the permalink fallback", () => {
    expect(
      resolveNotifyThread({ targetChannelId: "C2", requestThreadTs: undefined, origin })
    ).toEqual({ threadTs: "", source: "none" });
  });
  it("no Slack origin and no thread given: same fallback path", () => {
    expect(
      resolveNotifyThread({ targetChannelId: "C1", requestThreadTs: undefined, origin: null })
    ).toEqual({ threadTs: "", source: "none" });
  });
});

describe("parseSlackOrigin", () => {
  it("reads channel and threadTs from the stored callback context", () => {
    expect(parseSlackOrigin(JSON.stringify({ channel: "C1", threadTs: "1.1", x: 1 }))).toEqual({
      channel: "C1",
      threadTs: "1.1",
    });
  });
  it.each([null, "", "not json", "[]", JSON.stringify({ channel: "C1" })])(
    "returns null for %j",
    (value) => {
      expect(parseSlackOrigin(value)).toBeNull();
    }
  );
});
