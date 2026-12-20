import { describe, expect, it } from "vitest";
import { parseStopAudit, stopAuditEvent, STOP_AUDIT_EVENT_TYPE } from "./stop-audit";

describe("stop audit", () => {
  it("accepts the stop detail the Slack bot sends and an unattributed stop", () => {
    expect(
      parseStopAudit({ actor: "slack:U123", displayName: "Ajan", via: "slack_stop_button" })
    ).toEqual({ actor: "slack:U123", displayName: "Ajan", via: "slack_stop_button" });
    expect(parseStopAudit({ actor: null, displayName: null, via: null })).toEqual({
      actor: null,
      displayName: null,
      via: null,
    });
  });

  it("rejects a body that is not the stop detail", () => {
    expect(parseStopAudit(null)).toBeNull();
    expect(parseStopAudit({ actor: 7 })).toBeNull();
    expect(parseStopAudit({ actor: "x".repeat(201), displayName: null, via: null })).toBeNull();
  });

  it("records a session.stopped_by event with the actor and the time, on no message", () => {
    const event = stopAuditEvent(
      { actor: "slack:U123", displayName: "Ajan", via: "slack_stop_button" },
      "event-1",
      1_700_000_000_000
    );
    expect(event).toEqual({
      id: "event-1",
      type: STOP_AUDIT_EVENT_TYPE,
      data: JSON.stringify({
        actor: "slack:U123",
        displayName: "Ajan",
        via: "slack_stop_button",
        at: 1_700_000_000_000,
      }),
      messageId: null,
      createdAt: 1_700_000_000_000,
    });
  });
});
