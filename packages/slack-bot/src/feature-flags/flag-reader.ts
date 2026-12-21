import { featureFlagKeySchema, type FeatureFlagKey } from "@open-inspect/shared/feature-flags";
import { z } from "zod";
import { signedControlPlaneFetch, type ControlPlaneEnv } from "../internal-auth";
import { OUTBOUND_REQUEST_TIMEOUT_MS } from "../request-options";

export const FEATURE_FLAG_CACHE_TTL_MS = 60_000;

export type FeatureFlagValues = Record<FeatureFlagKey, boolean>;

const flagsResponseSchema = z.object({ flags: z.record(featureFlagKeySchema, z.boolean()) });

export async function fetchFeatureFlags(env: ControlPlaneEnv): Promise<FeatureFlagValues | null> {
  try {
    const response = await signedControlPlaneFetch(
      env,
      { method: "GET", url: "https://internal/internal/feature-flags" },
      { signal: AbortSignal.timeout(OUTBOUND_REQUEST_TIMEOUT_MS) }
    );
    if (!response.ok) return null;
    const parsed = flagsResponseSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.flags : null;
  } catch {
    return null;
  }
}

export function createFlagReader(options: {
  now: () => number;
  fetchFlags: (env: ControlPlaneEnv) => Promise<FeatureFlagValues | null>;
}): (env: ControlPlaneEnv, key: FeatureFlagKey) => Promise<boolean> {
  let cached: { loadedAt: number; flags: FeatureFlagValues } | null = null;
  return async (env, key) => {
    const now = options.now();
    if (cached && now - cached.loadedAt < FEATURE_FLAG_CACHE_TTL_MS) return cached.flags[key];
    const flags = await options.fetchFlags(env);
    if (flags === null) return false;
    cached = { loadedAt: now, flags };
    return flags[key];
  };
}

export const getFlag = createFlagReader({ now: () => Date.now(), fetchFlags: fetchFeatureFlags });
