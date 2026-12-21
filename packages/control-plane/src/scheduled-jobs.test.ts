import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkAutofixQueueHealth } from "./autofix/queue-health";
import { SessionIndexStore } from "./db/session-index";
import type { SqlDatabase } from "./db/sql-database";
import type * as ImageBuildScheduler from "./image-builds/scheduler";
import { IMAGE_BUILD_SCHEDULER_CRON, runImageBuildScheduler } from "./image-builds/scheduler";
import type { Logger } from "./logger";
import type { BackgroundTasks } from "./platform-ports";
import { createScheduler } from "./scheduler/factory";
import type * as AbandonedDraftSweepModule from "./session/abandoned-draft-sweep";
import type * as IdleSessionReconcilerModule from "./session/idle-session-reconciler";
import type * as SandboxOrphanSweepModule from "./sandbox/sandbox-orphan-sweep";
import { createSandboxOrphanSweep } from "./sandbox/sandbox-orphan-sweep";
import {
  ABANDONED_DRAFT_SWEEP_CRON,
  AbandonedDraftSweep,
  SessionDraftExpiryClient,
} from "./session/abandoned-draft-sweep";
import { IDLE_SESSION_SWEEP_CRON, createIdleSessionSweep } from "./session/idle-session-reconciler";
import type { SessionRuntimeClient } from "./session/runtime-client";
import {
  SCHEDULED_JOBS,
  SCHEDULER_TICK_CRON,
  findScheduledJob,
  findScheduledJobs,
  type ScheduledJobDeps,
} from "./scheduled-jobs";
import type { Env } from "./types";

// The job bodies are mocked; the cron constants stay the production values so
// the deploy-config parity check below reads what the Worker really registers.
vi.mock("./autofix/queue-health", () => ({ checkAutofixQueueHealth: vi.fn(async () => {}) }));
vi.mock("./image-builds/scheduler", async (importOriginal) => ({
  ...(await importOriginal<typeof ImageBuildScheduler>()),
  runImageBuildScheduler: vi.fn(async () => ({})),
}));
vi.mock("./scheduler/factory", () => ({
  createScheduler: vi.fn(function () {
    return { tick: schedulerTick };
  }),
}));
vi.mock("./session/abandoned-draft-sweep", async (importOriginal) => ({
  ...(await importOriginal<typeof AbandonedDraftSweepModule>()),
  AbandonedDraftSweep: vi.fn(function () {
    return { run: sweepRun };
  }),
  SessionDraftExpiryClient: vi.fn(),
}));

vi.mock("./session/idle-session-reconciler", async (importOriginal) => ({
  ...(await importOriginal<typeof IdleSessionReconcilerModule>()),
  createIdleSessionSweep: vi.fn(() => ({ run: idleSweepRun })),
}));

vi.mock("./sandbox/sandbox-orphan-sweep", async (importOriginal) => ({
  ...(await importOriginal<typeof SandboxOrphanSweepModule>()),
  createSandboxOrphanSweep: vi.fn(() => ({ run: orphanSweepRun })),
}));

const { schedulerTick, sweepRun, idleSweepRun, orphanSweepRun } = vi.hoisted(() => ({
  schedulerTick: vi.fn(async () => ({})),
  sweepRun: vi.fn(async () => ({})),
  idleSweepRun: vi.fn(async () => ({})),
  orphanSweepRun: vi.fn(async () => ({})),
}));

const DEPLOY_CONFIG = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/cloudflare-deploy/config.mjs"
);

/** The cron triggers the Cloudflare deploy declares for the control-plane Worker. */
function deployedCronTriggers(): string[] {
  const match = /CONTROL_PLANE_CRONS = Object\.freeze\(\[([^\]]*)\]/.exec(
    readFileSync(DEPLOY_CONFIG, "utf8")
  );
  if (!match) throw new Error(`No CONTROL_PLANE_CRONS in ${DEPLOY_CONFIG}`);
  return [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

function fakeDeps(): ScheduledJobDeps & {
  submitted: Array<{ name: string; task: () => Promise<unknown> }>;
} {
  const submitted: Array<{ name: string; task: () => Promise<unknown> }> = [];
  const backgroundTasks: BackgroundTasks = {
    submit(task, metadata) {
      submitted.push({ name: metadata.name, task });
    },
  };
  return {
    env: { LOG_LEVEL: "error" } as unknown as Env,
    db: {} as SqlDatabase,
    sessions: {} as SessionRuntimeClient,
    backgroundTasks,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger,
    correlation: { trace_id: "trace-1", request_id: "request-1" },
    submitted,
  };
}

vi.mock("./flags/feature-flags", () => ({
  getEffectiveFlags: async (env: {
    IDLE_SESSION_RECONCILER_ENFORCE?: string;
    SANDBOX_ORPHAN_SWEEP_ENFORCE?: string;
  }) => ({
    idle_reconciler_enforce: {
      enabled: env.IDLE_SESSION_RECONCILER_ENFORCE === "true",
      source: "env-default",
    },
    orphan_sweep_enforce: {
      enabled: env.SANDBOX_ORPHAN_SWEEP_ENFORCE === "true",
      source: "env-default",
    },
  }),
}));

describe("SCHEDULED_JOBS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("binds each cron expression to exactly one job, and the deploy's triggers to exactly those", () => {
    const crons = SCHEDULED_JOBS.map((job) => job.cron);
    expect(new Set(SCHEDULED_JOBS.map((job) => job.name)).size).toBe(SCHEDULED_JOBS.length);
    expect([...new Set(crons)].sort()).toEqual(
      [
        SCHEDULER_TICK_CRON,
        IMAGE_BUILD_SCHEDULER_CRON,
        ABANDONED_DRAFT_SWEEP_CRON,
        IDLE_SESSION_SWEEP_CRON,
      ].sort()
    );
    expect([...deployedCronTriggers()].sort()).toEqual([...new Set(crons)].sort());
    for (const job of SCHEDULED_JOBS) expect(findScheduledJob(job.cron)).toBeDefined();
    expect(findScheduledJob("0 0 * * *")).toBeUndefined();
  });

  it("lists every job bound to a shared cron, in registration order", () => {
    expect(findScheduledJobs(IDLE_SESSION_SWEEP_CRON).map((job) => job.name)).toEqual([
      "idle_session_sweep",
      "sandbox_orphan_sweep",
      "preview_announcement_sweep",
    ]);
    expect(findScheduledJobs("0 0 * * *")).toEqual([]);
  });

  it("runs the orphan sweep on the idle cron in dry run unless the enforce flag is exactly true", async () => {
    const deps = fakeDeps();
    await findScheduledJobs(IDLE_SESSION_SWEEP_CRON)
      .find((job) => job.name === "sandbox_orphan_sweep")!
      .run(deps, 7_000);

    expect(createSandboxOrphanSweep).toHaveBeenCalledWith(deps.db, deps.sessions, deps.log);
    expect(orphanSweepRun).toHaveBeenCalledWith(7_000, false);

    deps.env = { ...deps.env, SANDBOX_ORPHAN_SWEEP_ENFORCE: "true" } as Env;
    await findScheduledJobs(IDLE_SESSION_SWEEP_CRON)
      .find((job) => job.name === "sandbox_orphan_sweep")!
      .run(deps, 8_000);
    expect(orphanSweepRun).toHaveBeenLastCalledWith(8_000, true);
  });

  it("runs the every-minute tick: queue health in the background, the scheduler tick awaited", async () => {
    const deps = fakeDeps();

    await findScheduledJob(SCHEDULER_TICK_CRON)!.run(deps, 1_000);

    expect(createScheduler).toHaveBeenCalledWith(deps.db, deps.env, deps.backgroundTasks);
    expect(schedulerTick).toHaveBeenCalledTimes(1);
    expect(deps.submitted.map((entry) => entry.name)).toEqual(["autofix_queue_health"]);
    expect(checkAutofixQueueHealth).not.toHaveBeenCalled();
    await deps.submitted[0]!.task();
    expect(checkAutofixQueueHealth).toHaveBeenCalledWith(deps.env, deps.log);
  });

  it("runs the image-build scheduler with the run's correlation", async () => {
    const deps = fakeDeps();

    await findScheduledJob(IMAGE_BUILD_SCHEDULER_CRON)!.run(deps, 1_000);

    expect(runImageBuildScheduler).toHaveBeenCalledWith(deps.env, deps.db, deps.correlation);
    expect(deps.submitted).toEqual([]);
  });

  it("runs the abandoned-draft sweep over the index store and the session client at the run's time", async () => {
    const deps = fakeDeps();

    await findScheduledJob(ABANDONED_DRAFT_SWEEP_CRON)!.run(deps, 1_234_567);

    expect(SessionDraftExpiryClient).toHaveBeenCalledWith(deps.sessions);
    const [index, client, log] = vi.mocked(AbandonedDraftSweep).mock.calls[0]!;
    expect(index).toBeInstanceOf(SessionIndexStore);
    expect(client).toBe(vi.mocked(SessionDraftExpiryClient).mock.instances[0]);
    expect(log).toBe(deps.log);
    expect(sweepRun).toHaveBeenCalledWith(1_234_567);
  });

  it("runs the idle sweep in dry run when the enforce flag is unset", async () => {
    const deps = fakeDeps();

    await findScheduledJob(IDLE_SESSION_SWEEP_CRON)!.run(deps, 5_000);

    expect(createIdleSessionSweep).toHaveBeenCalledWith(
      expect.any(SessionIndexStore),
      deps.sessions,
      deps.log
    );
    expect(idleSweepRun).toHaveBeenCalledWith(5_000, true);
  });

  it("enforces the idle sweep only when the enforce flag is exactly true", async () => {
    const deps = fakeDeps();
    deps.env = { ...deps.env, IDLE_SESSION_RECONCILER_ENFORCE: "true" } as Env;

    await findScheduledJob(IDLE_SESSION_SWEEP_CRON)!.run(deps, 5_000);

    expect(idleSweepRun).toHaveBeenCalledWith(5_000, false);
  });

  it("ignores the retired dry-run flag, so enforcement stays off unless the enforce flag is set", async () => {
    const deps = fakeDeps();
    deps.env = { ...deps.env, IDLE_SESSION_RECONCILER_DRY_RUN: "false" } as unknown as Env;

    await findScheduledJob(IDLE_SESSION_SWEEP_CRON)!.run(deps, 5_000);

    expect(idleSweepRun).toHaveBeenCalledWith(5_000, true);
  });
});
