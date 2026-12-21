import { FEATURE_FLAG_REGISTRY, type FeatureFlagKey } from "@open-inspect/shared/feature-flags";
import type { FeatureFlagOverride, FeatureFlagOverrides } from "../db/feature-flags";
import type { SqlDatabase } from "../db/sql-database";
import { describe, expect, it, vi } from "vitest";
import {
  FEATURE_FLAG_CACHE_TTL_MS,
  FEATURE_FLAG_RETRY_INTERVAL_MS,
  FEATURE_FLAG_STALE_MAX_MS,
  FeatureFlagReader,
  resolveFeatureFlag,
  type FeatureFlagClock,
  type FeatureFlagEnv,
  type OverrideRead,
} from "./feature-flags";

const NO_DB = {} as SqlDatabase;
const OK_EMPTY: OverrideRead = { kind: "ok", overrides: new Map(), stale: false };

function clockAt(start: number): FeatureFlagClock & { advance(ms: number): void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function overridesWith(entries: readonly [FeatureFlagKey, boolean][]): FeatureFlagOverrides {
  return new Map(
    entries.map(([key, enabled]) => [
      key,
      { enabled, changedBy: "owner-1", changedAt: 42, note: null },
    ])
  );
}

function failingLoader() {
  return vi.fn(async (): Promise<FeatureFlagOverrides> => {
    throw new Error("D1 unavailable");
  });
}

const HIGH: FeatureFlagKey = "orphan_sweep_enforce";
const LOW: FeatureFlagKey = "reply_rewrite";

describe("resolveFeatureFlag precedence", () => {
  const override: FeatureFlagOverride = {
    enabled: true,
    changedBy: "owner-1",
    changedAt: 42,
    note: null,
  };
  const offOverride: FeatureFlagOverride = {
    enabled: false,
    changedBy: "owner-1",
    changedAt: 42,
    note: null,
  };
  const read = (overrides: FeatureFlagOverrides): OverrideRead => ({
    kind: "ok",
    overrides,
    stale: false,
  });
  const rowFor = (key: FeatureFlagKey, row: typeof override) => read(new Map([[key, row]]));
  const definition = FEATURE_FLAG_REGISTRY.merge_enabled;

  it.each([
    ["env off floor beats an on override", "off", override, { enabled: false, source: "env-off" }],
    ["OFF in capitals is the floor", "OFF", override, { enabled: false, source: "env-off" }],
    ["padded off is the floor", " off ", override, { enabled: false, source: "env-off" }],
    [
      "on override wins over an unset env",
      undefined,
      override,
      { enabled: true, source: "override" },
    ],
    [
      "off override wins over env true",
      "true",
      offOverride,
      { enabled: false, source: "override" },
    ],
    ["env true with no row is on", "true", undefined, { enabled: true, source: "env-default" }],
    [
      "unset env with no row is off",
      undefined,
      undefined,
      { enabled: false, source: "env-default" },
    ],
    ["env 1 is off", "1", undefined, { enabled: false, source: "env-default" }],
    ["env TRUE is not on", "TRUE", undefined, { enabled: false, source: "env-default" }],
    ["padded true is not on", " true", undefined, { enabled: false, source: "env-default" }],
  ])("%s", (_name, envValue, row, expected) => {
    const read_ = row ? rowFor("merge_enabled", row) : OK_EMPTY;
    expect(resolveFeatureFlag(definition, envValue, read_)).toMatchObject(expected);
  });

  it("carries who changed an override, when, and its note", () => {
    expect(
      resolveFeatureFlag(
        definition,
        undefined,
        rowFor("merge_enabled", { ...override, note: "release" })
      )
    ).toEqual({
      enabled: true,
      source: "override",
      changedBy: "owner-1",
      changedAt: 42,
      note: "release",
    });
  });

  it("marks rows served from the last good read as stale-override", () => {
    const stale: OverrideRead = {
      kind: "ok",
      overrides: overridesWith([["merge_enabled", false]]),
      stale: true,
    };
    expect(resolveFeatureFlag(definition, "true", stale)).toMatchObject({
      enabled: false,
      source: "stale-override",
    });
  });
});

describe("FeatureFlagReader", () => {
  const env: FeatureFlagEnv = {};

  it("reads D1 once and serves the next call within the TTL from memory", async () => {
    const clock = clockAt(1_000);
    const loadOverrides = vi.fn(async () => overridesWith([["merge_enabled", true]]));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(env, NO_DB);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS - 1);
    const second = await reader.effective(env, NO_DB);

    expect(loadOverrides).toHaveBeenCalledTimes(1);
    expect(second.merge_enabled.enabled).toBe(true);
  });

  it("reloads after the TTL has passed", async () => {
    const clock = clockAt(1_000);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(overridesWith([["merge_enabled", true]]))
      .mockResolvedValueOnce(overridesWith([["merge_enabled", false]]));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    expect((await reader.effective(env, NO_DB)).merge_enabled.enabled).toBe(true);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
    expect((await reader.effective(env, NO_DB)).merge_enabled.enabled).toBe(false);
    expect(loadOverrides).toHaveBeenCalledTimes(2);
  });

  it("drops the fresh cache on invalidate so the next read goes to D1", async () => {
    const clock = clockAt(1_000);
    const loadOverrides = vi.fn(async () => new Map());
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(env, NO_DB);
    reader.invalidate();
    await reader.effective(env, NO_DB);

    expect(loadOverrides).toHaveBeenCalledTimes(2);
  });

  it("applies the env off floor on every read, even while the cache is warm", async () => {
    const clock = clockAt(1_000);
    const loadOverrides = vi.fn(async () => overridesWith([["intent_judge", true]]));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    expect(
      (await reader.effective({ PIT_JUDGE_ENABLED: "true" }, NO_DB)).intent_judge.enabled
    ).toBe(true);
    const floored = await reader.effective({ PIT_JUDGE_ENABLED: "Off" }, NO_DB);

    expect(floored.intent_judge).toEqual({ enabled: false, source: "env-off" });
    expect(loadOverrides).toHaveBeenCalledTimes(1);
  });

  it("keeps an owner OFF override OFF while D1 is failing, after a good read", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(overridesWith([[HIGH, false]]))
      .mockRejectedValue(new Error("D1 unavailable"));
    const reader = new FeatureFlagReader(clock, loadOverrides);
    const sweepEnv: FeatureFlagEnv = { SANDBOX_ORPHAN_SWEEP_ENFORCE: "true" };

    expect((await reader.effective(sweepEnv, NO_DB)).orphan_sweep_enforce.enabled).toBe(false);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
    const stale = await reader.effective(sweepEnv, NO_DB);

    expect(stale.orphan_sweep_enforce).toEqual({
      enabled: false,
      source: "stale-override",
      changedBy: "owner-1",
      changedAt: 42,
      note: null,
    });
  });

  it("keeps an owner OFF override OFF in a fresh isolate whose D1 read fails", async () => {
    const reader = new FeatureFlagReader(clockAt(0), failingLoader());
    const flags = await reader.effective({ SANDBOX_ORPHAN_SWEEP_ENFORCE: "true" }, NO_DB);

    expect(flags.orphan_sweep_enforce).toEqual({ enabled: false, source: "fail-closed" });
  });

  it.each([
    "merge_enabled",
    "intent_judge",
    "idle_reconciler_enforce",
    "orphan_sweep_enforce",
  ] as const)(
    "resolves high-risk %s OFF when env is on, there are no rows, and D1 is down",
    async (key) => {
      const reader = new FeatureFlagReader(clockAt(0), failingLoader());
      const envs: FeatureFlagEnv = {
        PIT_MERGE_ENABLED: "true",
        PIT_JUDGE_ENABLED: "true",
        IDLE_SESSION_RECONCILER_ENFORCE: "true",
        SANDBOX_ORPHAN_SWEEP_ENFORCE: "true",
      };
      const flags = await reader.effective(envs, NO_DB);

      expect(flags[key]).toEqual({ enabled: false, source: "fail-closed" });
    }
  );

  it("keeps a low-risk flag on its env default when D1 is down", async () => {
    const reader = new FeatureFlagReader(clockAt(0), failingLoader());
    const flags = await reader.effective({ PIT_REPLY_REWRITE_ENABLED: "true" }, NO_DB);

    expect(FEATURE_FLAG_REGISTRY[LOW].risk).toBe("standard");
    expect(flags[LOW]).toEqual({ enabled: true, source: "env-default" });
  });

  it("stops serving a stale map after the 15 minute window and fails closed", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(overridesWith([[HIGH, false]]))
      .mockRejectedValue(new Error("D1 unavailable"));
    const reader = new FeatureFlagReader(clock, loadOverrides);
    const sweepEnv: FeatureFlagEnv = { SANDBOX_ORPHAN_SWEEP_ENFORCE: "true" };

    await reader.effective(sweepEnv, NO_DB);
    clock.advance(FEATURE_FLAG_STALE_MAX_MS + 1);
    expect((await reader.effective(sweepEnv, NO_DB)).orphan_sweep_enforce.source).toBe(
      "fail-closed"
    );
  });

  it("retries a failed read at most once per 5 seconds, without a D1 hit on each call", async () => {
    const clock = clockAt(0);
    const loadOverrides = failingLoader();
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(env, NO_DB);
    await reader.effective(env, NO_DB);
    await reader.effective(env, NO_DB);
    expect(loadOverrides).toHaveBeenCalledTimes(1);

    clock.advance(FEATURE_FLAG_RETRY_INTERVAL_MS);
    await reader.effective(env, NO_DB);
    expect(loadOverrides).toHaveBeenCalledTimes(2);
  });

  it("recovers when D1 returns: the next read after the retry window is fresh again", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockRejectedValueOnce(new Error("D1 unavailable"))
      .mockResolvedValueOnce(overridesWith([[HIGH, true]]));
    const reader = new FeatureFlagReader(clock, loadOverrides);
    const sweepEnv: FeatureFlagEnv = { SANDBOX_ORPHAN_SWEEP_ENFORCE: "true" };

    expect((await reader.effective(sweepEnv, NO_DB)).orphan_sweep_enforce.source).toBe(
      "fail-closed"
    );
    clock.advance(FEATURE_FLAG_RETRY_INTERVAL_MS);
    expect(await reader.effective(sweepEnv, NO_DB)).toMatchObject({
      orphan_sweep_enforce: { enabled: true, source: "override" },
    });
  });

  it("answers every registry key", async () => {
    const reader = new FeatureFlagReader(clockAt(0), async () => new Map());
    const flags = await reader.effective({}, NO_DB);
    expect(Object.keys(flags).sort()).toEqual(Object.keys(FEATURE_FLAG_REGISTRY).sort());
  });
});

describe("FeatureFlagReader with a warm map while D1 is failing", () => {
  const HIGH_KEYS = [
    "merge_enabled",
    "intent_judge",
    "idle_reconciler_enforce",
    "orphan_sweep_enforce",
  ] as const;
  const ALL_ON_ENV: FeatureFlagEnv = {
    PIT_MERGE_ENABLED: "true",
    PIT_JUDGE_ENABLED: "true",
    IDLE_SESSION_RECONCILER_ENFORCE: "true",
    SANDBOX_ORPHAN_SWEEP_ENFORCE: "true",
    PIT_REPLY_REWRITE_ENABLED: "true",
  };

  it.each(HIGH_KEYS)(
    "resolves high-risk %s OFF when the last good map has no row and env is on",
    async (key) => {
      const clock = clockAt(0);
      const loadOverrides = vi
        .fn<() => Promise<FeatureFlagOverrides>>()
        .mockResolvedValueOnce(new Map())
        .mockRejectedValue(new Error("D1 unavailable"));
      const reader = new FeatureFlagReader(clock, loadOverrides);

      await reader.effective(ALL_ON_ENV, NO_DB);
      clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
      const flags = await reader.effective(ALL_ON_ENV, NO_DB);

      expect(flags[key]).toEqual({ enabled: false, source: "fail-closed" });
    }
  );

  it("keeps a low-risk flag on its env default when the last good map has no row", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(new Map())
      .mockRejectedValue(new Error("D1 unavailable"));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(ALL_ON_ENV, NO_DB);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
    const flags = await reader.effective(ALL_ON_ENV, NO_DB);

    expect(flags.reply_rewrite).toEqual({ enabled: true, source: "env-default" });
  });

  it("keeps an OFF row OFF while D1 is failing", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(overridesWith([["merge_enabled", false]]))
      .mockRejectedValue(new Error("D1 unavailable"));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(ALL_ON_ENV, NO_DB);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
    const flags = await reader.effective(ALL_ON_ENV, NO_DB);

    expect(flags.merge_enabled).toMatchObject({ enabled: false, source: "stale-override" });
  });

  it("keeps an ON row ON for 15 minutes while D1 is failing, then resolves OFF", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(overridesWith([["merge_enabled", true]]))
      .mockRejectedValue(new Error("D1 unavailable"));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(ALL_ON_ENV, NO_DB);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
    expect((await reader.effective(ALL_ON_ENV, NO_DB)).merge_enabled).toMatchObject({
      enabled: true,
      source: "stale-override",
    });

    clock.advance(FEATURE_FLAG_STALE_MAX_MS - FEATURE_FLAG_CACHE_TTL_MS - 1);
    expect((await reader.effective(ALL_ON_ENV, NO_DB)).merge_enabled).toMatchObject({
      enabled: true,
      source: "stale-override",
    });

    clock.advance(2);
    expect((await reader.effective(ALL_ON_ENV, NO_DB)).merge_enabled).toEqual({
      enabled: false,
      source: "fail-closed",
    });
  });

  it("returns to fresh values once D1 recovers", async () => {
    const clock = clockAt(0);
    const loadOverrides = vi
      .fn<() => Promise<FeatureFlagOverrides>>()
      .mockResolvedValueOnce(new Map())
      .mockRejectedValueOnce(new Error("D1 unavailable"))
      .mockResolvedValueOnce(overridesWith([["merge_enabled", true]]));
    const reader = new FeatureFlagReader(clock, loadOverrides);

    await reader.effective(ALL_ON_ENV, NO_DB);
    clock.advance(FEATURE_FLAG_CACHE_TTL_MS);
    expect((await reader.effective(ALL_ON_ENV, NO_DB)).merge_enabled.source).toBe("fail-closed");

    clock.advance(FEATURE_FLAG_RETRY_INTERVAL_MS);
    expect((await reader.effective(ALL_ON_ENV, NO_DB)).merge_enabled).toEqual({
      enabled: true,
      source: "override",
      changedBy: "owner-1",
      changedAt: 42,
      note: null,
    });
  });
});
