import { describe, expect, it, vi } from "vitest";
import type { SlackEnvelope } from "./client";
import {
  clearRequestStatus,
  createStatusState,
  setRequestStatus,
  type StatusDeps,
} from "./request-status";

const CHANNEL = "C123";
const MSG = "1700000000.000100";
const PARENT = "1700000000.000001";
const OK: SlackEnvelope = { ok: true };

function fakeDeps(
  overrides: Partial<Pick<StatusDeps, "add" | "remove" | "wait">> = {}
): StatusDeps & {
  add: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  wait: ReturnType<typeof vi.fn>;
} {
  return {
    state: createStatusState(),
    add: vi.fn(async (): Promise<SlackEnvelope> => OK),
    remove: vi.fn(async (): Promise<SlackEnvelope> => OK),
    wait: vi.fn(async () => {}),
    ...overrides,
  } as never;
}

const target = { channel: CHANNEL, messageTs: MSG };

describe("setRequestStatus", () => {
  it("adds the new reaction before removing the previous one", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "received");
    await setRequestStatus(deps, target, "working");

    expect(deps.add.mock.calls.map((c) => c[2])).toEqual(["eyes", "gear"]);
    expect(deps.remove.mock.calls.map((c) => c[2])).toEqual(["eyes"]);
    const order = [...deps.add.mock.invocationCallOrder, ...deps.remove.mock.invocationCallOrder];
    expect(deps.add.mock.invocationCallOrder[1]!).toBeLessThan(
      deps.remove.mock.invocationCallOrder[0]!
    );
    expect(order.length).toBe(3);
  });

  it("does nothing when the same status is applied twice", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "working");
    await setRequestStatus(deps, target, "working");

    expect(deps.add).toHaveBeenCalledTimes(1);
    expect(deps.remove).not.toHaveBeenCalled();
  });

  it("keeps the previous reaction when the add fails", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "received");
    deps.add.mockResolvedValueOnce({ ok: false, error: "invalid_name" });
    await expect(setRequestStatus(deps, target, "working")).resolves.toBeUndefined();

    expect(deps.remove).not.toHaveBeenCalled();
  });

  it("treats already_reacted and delivery_unknown on add as success", async () => {
    const deps = fakeDeps();
    deps.add.mockResolvedValueOnce({ ok: false, error: "already_reacted" });
    await setRequestStatus(deps, target, "received");
    deps.add.mockResolvedValueOnce({ ok: false, error: "delivery_unknown" });
    await setRequestStatus(deps, target, "working");

    expect(deps.remove.mock.calls.map((c) => c[2])).toEqual(["eyes"]);
  });

  it("treats no_reaction on remove as success", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "received");
    deps.remove.mockResolvedValueOnce({ ok: false, error: "no_reaction" });
    await setRequestStatus(deps, target, "working");

    expect(deps.add).toHaveBeenCalledTimes(2);
  });

  it("waits once on ratelimited, capped at 10 seconds, then applies the latest status", async () => {
    const deps = fakeDeps();
    deps.add.mockResolvedValueOnce({ ok: false, error: "ratelimited", retryAfter: 2 });
    await setRequestStatus(deps, target, "received");

    expect(deps.wait).toHaveBeenCalledWith(2000);
    expect(deps.add.mock.calls.map((c) => c[2])).toEqual(["eyes", "eyes"]);
  });

  it("caps the ratelimit wait at 10 seconds", async () => {
    const deps = fakeDeps();
    deps.add.mockResolvedValueOnce({ ok: false, error: "ratelimited", retryAfter: 60 });
    await setRequestStatus(deps, target, "received");

    expect(deps.wait).toHaveBeenCalledWith(10_000);
  });

  it("coalesces statuses queued while a call is in flight", async () => {
    const deps = fakeDeps();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    deps.add.mockImplementationOnce(async () => {
      await gate;
      return OK;
    });

    const first = setRequestStatus(deps, target, "received");
    const working = setRequestStatus(deps, target, "working");
    const testing = setRequestStatus(deps, target, "testing");
    const prWaiting = setRequestStatus(deps, target, "pr-waiting");
    release();
    await Promise.all([first, working, testing, prWaiting]);

    expect(deps.add.mock.calls.map((c) => c[2])).toEqual(["eyes", "raising_hand"]);
    expect(deps.remove.mock.calls.map((c) => c[2])).toEqual(["eyes"]);
  });

  it("reacts on the thread parent too when it differs from the message", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, { ...target, threadParentTs: PARENT }, "working");

    const tsSeen = deps.add.mock.calls.map((c) => c[1]).sort();
    expect(tsSeen).toEqual([MSG, PARENT].sort());
  });

  it("reacts on the message only when the thread parent equals it", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, { ...target, threadParentTs: MSG }, "working");

    expect(deps.add.mock.calls.map((c) => c[1])).toEqual([MSG]);
  });

  it("reacts on the message only when no thread parent is given", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "working");

    expect(deps.add.mock.calls.map((c) => c[1])).toEqual([MSG]);
  });

  it("uses the override emoji when one is given", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "working", { working: "robot_face" });

    expect(deps.add.mock.calls[0]?.[2]).toBe("robot_face");
  });

  it("swallows a thrown client error and never throws", async () => {
    const deps = fakeDeps();
    deps.add.mockRejectedValueOnce(new Error("network down"));
    await expect(setRequestStatus(deps, target, "working")).resolves.toBeUndefined();
  });
});

describe("clearRequestStatus", () => {
  it("removes the applied reaction and forgets it", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "received");
    await clearRequestStatus(deps, target);

    expect(deps.remove.mock.calls.map((c) => c[2])).toEqual(["eyes"]);
    await setRequestStatus(deps, target, "received");
    expect(deps.add).toHaveBeenCalledTimes(2);
  });
});

describe("driver bounds and logs", () => {
  it("drops the desired entry once the status has converged", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "working");

    expect(deps.state.desired.size).toBe(0);
  });

  it("caps tracked messages and evicts the oldest first", async () => {
    const deps = fakeDeps();
    for (let i = 0; i < 501; i++) {
      await setRequestStatus(
        deps,
        { channel: CHANNEL, messageTs: `1.${String(i).padStart(4, "0")}` },
        "working"
      );
    }

    expect(deps.state.applied.size).toBe(500);
    expect(deps.state.applied.has(`${CHANNEL}:1.0000`)).toBe(false);
    expect(deps.state.applied.has(`${CHANNEL}:1.0500`)).toBe(true);
  });

  it("logs the trace id on a failure and never the message text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = fakeDeps();
    deps.add.mockResolvedValueOnce({ ok: false, error: "invalid_name" });
    await setRequestStatus(deps, { ...target, traceId: "trace-abc" }, "working");

    const lines = [...warn.mock.calls, ...log.mock.calls, ...error.mock.calls].map((c) =>
      String(c[0])
    );
    warn.mockRestore();
    log.mockRestore();
    error.mockRestore();
    expect(lines.some((l) => l.includes("trace-abc"))).toBe(true);
    expect(lines.some((l) => l.includes("hello secret text"))).toBe(false);
  });
});

describe("setRequestStatus after a fresh isolate", () => {
  it("removes the statuses named in from when this isolate never recorded them", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, { ...target, from: ["received", "working"] }, "done");

    expect(deps.add.mock.calls.map((c) => c[2])).toEqual(["white_check_mark"]);
    expect(deps.remove.mock.calls.map((c) => c[2]).sort()).toEqual(["eyes", "gear"]);
  });

  it("removes only the recorded reaction when this isolate applied one", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, target, "received");
    await setRequestStatus(deps, { ...target, from: ["received", "working"] }, "working");

    expect(deps.remove.mock.calls.map((c) => c[2])).toEqual(["eyes"]);
  });

  it("never removes the emoji it is adding", async () => {
    const deps = fakeDeps();
    await setRequestStatus(deps, { ...target, from: ["received"] }, "received");

    expect(deps.remove).not.toHaveBeenCalled();
  });
});
