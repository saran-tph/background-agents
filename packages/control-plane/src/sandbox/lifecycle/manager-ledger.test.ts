import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxLaunchRejectedError } from "../provider";
import type { SandboxLedger } from "./sandbox-ledger";
import {
  createMockBroadcaster,
  createMockIdGenerator,
  createMockAlarmScheduler,
  createMockProvider,
  createMockSandbox,
  createMockSession,
  createMockStorage,
  createMockWebSocketManager,
  createTestConfig,
  createTestLifecycleManager,
  createUnmanagedShutdown,
} from "./test-helpers";

type Spy = SandboxLedger & {
  recordStart: ReturnType<typeof vi.fn>;
  recordReady: ReturnType<typeof vi.fn>;
  recordEnd: ReturnType<typeof vi.fn>;
  recordStopFailed: ReturnType<typeof vi.fn>;
};

function spyLedger(): Spy {
  return {
    recordStart: vi.fn(async () => {}),
    recordReady: vi.fn(async () => {}),
    recordEnd: vi.fn(async () => {}),
    recordStopFailed: vi.fn(async () => {}),
  };
}

function hungLedger() {
  const never = () => new Promise<void>(() => {});
  return {
    recordStart: vi.fn(never),
    recordReady: vi.fn(never),
    recordEnd: vi.fn(never),
    recordStopFailed: vi.fn(never),
  };
}

function managerWith(
  status: "ready" | "stopped",
  ledger: SandboxLedger,
  provider = createMockProvider()
) {
  const storage = createMockStorage(
    createMockSession(),
    createMockSandbox({ status, modal_sandbox_id: "sandbox-acme-web-1" })
  );
  return createTestLifecycleManager(
    provider,
    storage,
    storage,
    createMockBroadcaster(),
    createMockWebSocketManager(),
    createMockAlarmScheduler(),
    createMockIdGenerator(),
    createUnmanagedShutdown(),
    { ...createTestConfig(), getSessionId: () => "session-123" },
    undefined,
    undefined,
    ledger
  );
}

function spawnManager(
  ledger: SandboxLedger,
  prior: ReturnType<typeof createMockSandbox> | null,
  provider = createMockProvider()
) {
  const session = createMockSession({ session_name: null });
  const storage = createMockStorage(session, prior);
  const manager = createTestLifecycleManager(
    provider,
    storage,
    storage,
    createMockBroadcaster(),
    createMockWebSocketManager(false),
    createMockAlarmScheduler(),
    createMockIdGenerator(),
    createUnmanagedShutdown(),
    { ...createTestConfig(), getSessionId: () => session.id },
    undefined,
    undefined,
    ledger
  );
  return { manager, session, provider };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SandboxLifecycleManager ledger writes", () => {
  it("records readiness for the live sandbox when its runtime reports ready", async () => {
    const ledger = spyLedger();
    const manager = managerWith("ready", ledger);

    expect(manager.onRuntimeReady(1_750, "opencode")).toBe(true);

    await vi.waitFor(() =>
      expect(ledger.recordReady).toHaveBeenCalledWith("sandbox-acme-web-1", 1_750)
    );
  });

  it("closes the live sandbox with stop_requested when the session is cancelled", async () => {
    const ledger = spyLedger();
    await managerWith("ready", ledger).cancelSandbox();

    await vi.waitFor(() =>
      expect(ledger.recordEnd).toHaveBeenCalledWith(
        "sandbox-acme-web-1",
        "stop_requested",
        expect.any(Number)
      )
    );
  });

  it("passes the caller's reason through, as the idle reconciler does", async () => {
    const ledger = spyLedger();
    await managerWith("ready", ledger).cancelSandbox("reconciler_idle");

    await vi.waitFor(() =>
      expect(ledger.recordEnd).toHaveBeenCalledWith(
        "sandbox-acme-web-1",
        "reconciler_idle",
        expect.any(Number)
      )
    );
  });

  it("writes nothing when there is no live sandbox to stop", async () => {
    const ledger = spyLedger();
    await managerWith("stopped", ledger).cancelSandbox("reconciler_idle");

    expect(ledger.recordEnd).not.toHaveBeenCalled();
  });

  it("opens a row for each new sandbox identity at spawn", async () => {
    const ledger = spyLedger();
    const { manager, session, provider } = spawnManager(
      ledger,
      createMockSandbox({ status: "pending" })
    );

    await manager.spawnSandbox();

    expect(ledger.recordStart).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.stringMatching(/^sandbox-/),
        sessionId: session.id,
        provider: provider.name,
        startedAt: expect.any(Number),
      })
    );
  });

  it("ends the replaced row only after the provider stop is confirmed", async () => {
    const ledger = spyLedger();
    const stopSandbox = vi.fn(async () => ({ success: true }));
    const provider = createMockProvider({
      capabilities: { supportsExplicitStop: true },
      stopSandbox,
    });
    const prior = createMockSandbox({ status: "pending", modal_object_id: "prior-obj" });
    const priorId = prior.modal_sandbox_id;
    const { manager } = spawnManager(ledger, prior, provider);

    await manager.spawnSandbox();

    expect(stopSandbox).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(ledger.recordEnd).toHaveBeenCalledWith(priorId, "unknown", expect.any(Number))
    );
    expect(ledger.recordStopFailed).not.toHaveBeenCalled();
  });

  it("keeps the replaced row open and flagged when the provider stop fails", async () => {
    const ledger = spyLedger();
    const provider = createMockProvider({
      capabilities: { supportsExplicitStop: true },
      stopSandbox: vi.fn(async () => ({ success: false, error: "provider refused" })),
    });
    const prior = createMockSandbox({ status: "pending", modal_object_id: "prior-obj" });
    const priorId = prior.modal_sandbox_id;
    const { manager } = spawnManager(ledger, prior, provider);

    await manager.spawnSandbox();

    await vi.waitFor(() =>
      expect(ledger.recordStopFailed).toHaveBeenCalledWith(priorId, expect.any(Number))
    );
    expect(ledger.recordEnd).not.toHaveBeenCalledWith(
      priorId,
      expect.anything(),
      expect.any(Number)
    );
  });

  it("ends a launch the provider rejected with spawn_failed", async () => {
    const ledger = spyLedger();
    const provider = createMockProvider({
      createSandbox: vi.fn(async () => {
        throw new SandboxLaunchRejectedError("incompatible", "sb-rejected");
      }),
    });
    const { manager } = spawnManager(ledger, createMockSandbox({ status: "pending" }), provider);

    await manager.spawnSandbox();

    await vi.waitFor(() =>
      expect(ledger.recordEnd).toHaveBeenCalledWith(
        expect.stringMatching(/^sandbox-/),
        "spawn_failed",
        expect.any(Number)
      )
    );
  });

  it("completes a spawn and a cancel even when the ledger never answers", async () => {
    const hung = hungLedger();
    const session = createMockSession({ session_name: null });
    const storage = createMockStorage(session, createMockSandbox({ status: "pending" }));
    const provider = createMockProvider();
    const manager = createTestLifecycleManager(
      provider,
      storage,
      storage,
      createMockBroadcaster(),
      createMockWebSocketManager(false),
      createMockAlarmScheduler(),
      createMockIdGenerator(),
      createUnmanagedShutdown(),
      { ...createTestConfig(), getSessionId: () => session.id },
      undefined,
      undefined,
      hung
    );

    const spawned = await Promise.race([
      manager.spawnSandbox().then(() => "done"),
      new Promise((resolve) => setTimeout(() => resolve("stalled"), 9_000)),
    ]);
    expect(spawned).toBe("done");

    const cancelled = await Promise.race([
      managerWith("ready", hung)
        .cancelSandbox()
        .then(() => "done"),
      new Promise((resolve) => setTimeout(() => resolve("stalled"), 9_000)),
    ]);
    expect(cancelled).toBe("done");
    expect(hung.recordStart).toHaveBeenCalledTimes(1);
    expect(hung.recordEnd).toHaveBeenCalled();
  }, 30_000);
});
