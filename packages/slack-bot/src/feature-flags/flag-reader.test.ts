import { describe, expect, it, vi } from "vitest";
import type { ControlPlaneEnv } from "../internal-auth";
import { createFlagReader, FEATURE_FLAG_CACHE_TTL_MS, type FeatureFlagValues } from "./flag-reader";

const ENV = {} as ControlPlaneEnv;

const ALL_ON: FeatureFlagValues = {
  merge_enabled: true,
  intent_judge: true,
  idle_reconciler_enforce: true,
  orphan_sweep_enforce: true,
  reply_rewrite: true,
};

function clock(start: number) {
  let current = start;
  return { now: () => current, advance: (ms: number) => (current += ms) };
}

describe("feature flag reader in slack-bot", () => {
  it("reads once and serves the value from cache for 60 seconds", async () => {
    const time = clock(0);
    const fetchFlags = vi.fn(async () => ALL_ON);
    const getFlag = createFlagReader({ now: time.now, fetchFlags });

    expect(await getFlag(ENV, "merge_enabled")).toBe(true);
    time.advance(FEATURE_FLAG_CACHE_TTL_MS - 1);
    expect(await getFlag(ENV, "intent_judge")).toBe(true);
    expect(fetchFlags).toHaveBeenCalledTimes(1);
  });

  it("fetches again after the 60 seconds", async () => {
    const time = clock(0);
    const fetchFlags = vi
      .fn<() => Promise<FeatureFlagValues | null>>()
      .mockResolvedValueOnce(ALL_ON)
      .mockResolvedValueOnce({ ...ALL_ON, merge_enabled: false });
    const getFlag = createFlagReader({ now: time.now, fetchFlags });

    expect(await getFlag(ENV, "merge_enabled")).toBe(true);
    time.advance(FEATURE_FLAG_CACHE_TTL_MS);
    expect(await getFlag(ENV, "merge_enabled")).toBe(false);
    expect(fetchFlags).toHaveBeenCalledTimes(2);
  });

  it("answers false when the control plane cannot be read, and does not cache that", async () => {
    const time = clock(0);
    const fetchFlags = vi
      .fn<() => Promise<FeatureFlagValues | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(ALL_ON);
    const getFlag = createFlagReader({ now: time.now, fetchFlags });

    expect(await getFlag(ENV, "reply_rewrite")).toBe(false);
    expect(await getFlag(ENV, "reply_rewrite")).toBe(true);
    expect(fetchFlags).toHaveBeenCalledTimes(2);
  });
});
