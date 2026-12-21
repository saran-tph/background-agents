import { FEATURE_FLAG_KEYS, type FeatureFlagKey } from "@open-inspect/shared/feature-flags";
import type { SqlDatabase } from "./sql-database";

export interface FeatureFlagOverride {
  enabled: boolean;
  changedBy: string;
  changedAt: number;
  note: string | null;
}

export type FeatureFlagOverrides = ReadonlyMap<FeatureFlagKey, FeatureFlagOverride>;

interface OverrideRow {
  key: string;
  enabled: number;
  changed_by: string;
  changed_at: number;
  note: string | null;
}

export interface FeatureFlagWrite {
  eventId: string;
  key: FeatureFlagKey;
  previousEnabled: boolean;
  enabled: boolean;
  actorId: string;
  changedAt: number;
  via: "web" | "mcp";
  note: string | null;
}

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return (FEATURE_FLAG_KEYS as readonly string[]).includes(value);
}

export async function loadFeatureFlagOverrides(db: SqlDatabase): Promise<FeatureFlagOverrides> {
  const { results } = await db
    .prepare("SELECT key, enabled, changed_by, changed_at, note FROM feature_flags")
    .all<OverrideRow>();
  const overrides = new Map<FeatureFlagKey, FeatureFlagOverride>();
  for (const row of results) {
    if (!isFeatureFlagKey(row.key)) continue;
    overrides.set(row.key, {
      enabled: row.enabled === 1,
      changedBy: row.changed_by,
      changedAt: row.changed_at,
      note: row.note,
    });
  }
  return overrides;
}

export async function writeFeatureFlag(
  db: SqlDatabase,
  write: FeatureFlagWrite,
  limit: { windowStartMs: number; maxWrites: number }
): Promise<boolean> {
  const enabled = write.enabled ? 1 : 0;
  const [event] = await db.batch([
    db
      .prepare(
        `INSERT INTO feature_flag_events
           (id, key, old_enabled, new_enabled, changed_by, changed_at, via, note)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM feature_flag_events
                WHERE changed_by = ? AND changed_at >= ?) < ?`
      )
      .bind(
        write.eventId,
        write.key,
        write.previousEnabled ? 1 : 0,
        enabled,
        write.actorId,
        write.changedAt,
        write.via,
        write.note,
        write.actorId,
        limit.windowStartMs,
        limit.maxWrites
      ),
    db
      .prepare(
        `INSERT INTO feature_flags (key, enabled, changed_by, changed_at, note)
         SELECT ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM feature_flag_events WHERE id = ?)
         ON CONFLICT (key) DO UPDATE SET
           enabled = excluded.enabled,
           changed_by = excluded.changed_by,
           changed_at = excluded.changed_at,
           note = excluded.note`
      )
      .bind(write.key, enabled, write.actorId, write.changedAt, write.note, write.eventId),
  ]);
  return event !== undefined && event.meta.changes === 1;
}
