import { describe, expect, it } from "vitest";
import { IDLE_SESSION_WINDOW_MS } from "./idle-session-reconciler";
import { judgeOrphanStop, type OrphanStopFacts } from "./orphan-stop";

const NOW = 50_000_000;

function facts(overrides: Partial<OrphanStopFacts> = {}): OrphanStopFacts {
  return {
    sessionStatus: "completed",
    sessionUpdatedAt: NOW - IDLE_SESSION_WINDOW_MS - 1,
    sandboxLastHeartbeat: NOW - IDLE_SESSION_WINDOW_MS - 1,
    socketAttached: false,
    processing: false,
    pendingMessages: 0,
    ...overrides,
  };
}

describe("judgeOrphanStop", () => {
  it("stops a completed session whose sandbox is silent, detached and idle for the full window", () => {
    expect(judgeOrphanStop(facts(), NOW)).toBe("stop");
  });

  it("keeps an active session even when the D1 mirror says it is idle", () => {
    expect(judgeOrphanStop(facts({ sessionStatus: "active" }), NOW)).toBe("session_active");
  });

  it("keeps a sandbox with a connected socket", () => {
    expect(judgeOrphanStop(facts({ socketAttached: true }), NOW)).toBe("socket_attached");
  });

  it("keeps a session with a processing prompt", () => {
    expect(judgeOrphanStop(facts({ processing: true }), NOW)).toBe("processing");
  });

  it("keeps a session with queued prompts", () => {
    expect(judgeOrphanStop(facts({ pendingMessages: 1 }), NOW)).toBe("pending_messages");
  });

  it("keeps a sandbox whose heartbeat is inside the window", () => {
    expect(judgeOrphanStop(facts({ sandboxLastHeartbeat: NOW - 1000 }), NOW)).toBe(
      "fresh_heartbeat"
    );
  });

  it("keeps a session updated inside the window when no heartbeat is recorded", () => {
    expect(
      judgeOrphanStop(facts({ sandboxLastHeartbeat: null, sessionUpdatedAt: NOW - 1000 }), NOW)
    ).toBe("recent_activity");
  });

  it("treats exactly the window boundary as still recent", () => {
    expect(
      judgeOrphanStop(
        facts({ sandboxLastHeartbeat: null, sessionUpdatedAt: NOW - IDLE_SESSION_WINDOW_MS }),
        NOW
      )
    ).toBe("recent_activity");
  });
});
