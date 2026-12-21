import {
  FEATURE_FLAG_DEFINITIONS,
  type FeatureFlagDefinition,
  type FeatureFlagEnvVar,
  type FeatureFlagKey,
  type FeatureFlagSource,
} from "@open-inspect/shared/feature-flags";
import {
  loadFeatureFlagOverrides,
  type FeatureFlagOverride,
  type FeatureFlagOverrides,
} from "../db/feature-flags";
import type { SqlDatabase } from "../db/sql-database";
import { createLogger } from "../logger";
import type { Env } from "../types";

const logger = createLogger("feature-flags");

export const FEATURE_FLAG_CACHE_TTL_MS = 30_000;
export const FEATURE_FLAG_STALE_MAX_MS = 15 * 60_000;
export const FEATURE_FLAG_RETRY_INTERVAL_MS = 5_000;

export type FeatureFlagEnv = Pick<Env, FeatureFlagEnvVar>;

export interface EffectiveFeatureFlag {
  enabled: boolean;
  source: FeatureFlagSource;
  changedBy?: string;
  changedAt?: number;
  note?: string | null;
}

export type EffectiveFeatureFlags = Record<FeatureFlagKey, EffectiveFeatureFlag>;

export interface FeatureFlagClock {
  now(): number;
}

export type OverrideRead =
  { kind: "ok"; overrides: FeatureFlagOverrides; stale: boolean } | { kind: "unavailable" };

function isEnvOff(value: string | undefined): boolean {
  return value !== undefined && value.trim().toLowerCase() === "off";
}

export function resolveFeatureFlag(
  definition: FeatureFlagDefinition,
  envValue: string | undefined,
  read: OverrideRead
): EffectiveFeatureFlag {
  if (isEnvOff(envValue)) return { enabled: false, source: "env-off" };
  const envDefault = { enabled: envValue === "true", source: "env-default" as const };
  if (read.kind === "unavailable") {
    if (definition.risk === "high") return { enabled: false, source: "fail-closed" };
    return envDefault;
  }
  const override: FeatureFlagOverride | undefined = read.overrides.get(definition.key);
  if (!override) {
    if (read.stale && definition.risk === "high") return { enabled: false, source: "fail-closed" };
    return envDefault;
  }
  return {
    enabled: override.enabled,
    source: read.stale ? "stale-override" : "override",
    changedBy: override.changedBy,
    changedAt: override.changedAt,
    note: override.note,
  };
}

function resolveAll(env: FeatureFlagEnv, read: OverrideRead): EffectiveFeatureFlags {
  const entries = FEATURE_FLAG_DEFINITIONS.map(
    (definition) =>
      [definition.key, resolveFeatureFlag(definition, env[definition.envVar], read)] as const
  );
  return Object.fromEntries(entries) as EffectiveFeatureFlags;
}

export class FeatureFlagReader {
  private fresh: { loadedAt: number; overrides: FeatureFlagOverrides } | null = null;
  private lastGood: { loadedAt: number; overrides: FeatureFlagOverrides } | null = null;
  private retryAfter: number | null = null;

  constructor(
    private readonly clock: FeatureFlagClock,
    private readonly loadOverrides: (
      db: SqlDatabase
    ) => Promise<FeatureFlagOverrides> = loadFeatureFlagOverrides
  ) {}

  async effective(env: FeatureFlagEnv, db: SqlDatabase): Promise<EffectiveFeatureFlags> {
    return resolveAll(env, await this.read(db));
  }

  invalidate(): void {
    this.fresh = null;
  }

  private async read(db: SqlDatabase): Promise<OverrideRead> {
    const now = this.clock.now();
    if (this.fresh && now - this.fresh.loadedAt < FEATURE_FLAG_CACHE_TTL_MS) {
      return { kind: "ok", overrides: this.fresh.overrides, stale: false };
    }
    if (this.retryAfter !== null && now < this.retryAfter) return this.fallback(now);
    try {
      const overrides = await this.loadOverrides(db);
      this.fresh = { loadedAt: now, overrides };
      this.lastGood = { loadedAt: now, overrides };
      this.retryAfter = null;
      return { kind: "ok", overrides, stale: false };
    } catch {
      this.retryAfter = now + FEATURE_FLAG_RETRY_INTERVAL_MS;
      logger.warn("feature_flags.read_failed", {
        event: "feature_flags.read_failed",
        reason: "d1_read_failed",
      });
      return this.fallback(now);
    }
  }

  private fallback(now: number): OverrideRead {
    if (this.lastGood && now - this.lastGood.loadedAt <= FEATURE_FLAG_STALE_MAX_MS) {
      return { kind: "ok", overrides: this.lastGood.overrides, stale: true };
    }
    return { kind: "unavailable" };
  }
}

const sharedReader = new FeatureFlagReader({ now: () => Date.now() });

export function getEffectiveFlags(
  env: FeatureFlagEnv,
  db: SqlDatabase
): Promise<EffectiveFeatureFlags> {
  return sharedReader.effective(env, db);
}

export function invalidateFeatureFlagCache(): void {
  sharedReader.invalidate();
}
