import { z } from "zod";

export const FEATURE_FLAG_KEYS = [
  "merge_enabled",
  "intent_judge",
  "idle_reconciler_enforce",
  "orphan_sweep_enforce",
  "reply_rewrite",
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];

export const FEATURE_FLAG_ENV_VARS = [
  "PIT_MERGE_ENABLED",
  "PIT_JUDGE_ENABLED",
  "IDLE_SESSION_RECONCILER_ENFORCE",
  "SANDBOX_ORPHAN_SWEEP_ENFORCE",
  "PIT_REPLY_REWRITE_ENABLED",
] as const;

export type FeatureFlagEnvVar = (typeof FEATURE_FLAG_ENV_VARS)[number];

export type FeatureFlagRisk = "high" | "standard";

export interface FeatureFlagDefinition {
  key: FeatureFlagKey;
  label: string;
  description: string;
  risk: FeatureFlagRisk;
  envVar: FeatureFlagEnvVar;
  consumer: string;
}

export const FEATURE_FLAG_REGISTRY: Record<FeatureFlagKey, FeatureFlagDefinition> = {
  merge_enabled: {
    key: "merge_enabled",
    label: "Pull request merging",
    description:
      "Lets the agent merge pull requests it is asked to merge. On, merges run without a second manual step.",
    risk: "high",
    envVar: "PIT_MERGE_ENABLED",
    consumer: "control-plane pull request actions",
  },
  intent_judge: {
    key: "intent_judge",
    label: "Intent judge",
    description:
      "Asks a model to confirm whether a soft merge or close refusal was really requested. On, it spends model tokens and changes which requests are acted on.",
    risk: "high",
    envVar: "PIT_JUDGE_ENABLED",
    consumer: "control-plane session runtime",
  },
  idle_reconciler_enforce: {
    key: "idle_reconciler_enforce",
    label: "Idle session enforcement",
    description:
      "Lets the idle session sweep stop idle sessions. Off, the sweep only reports what it would stop. On, sessions that are still wanted can be ended.",
    risk: "high",
    envVar: "IDLE_SESSION_RECONCILER_ENFORCE",
    consumer: "control-plane scheduled jobs",
  },
  orphan_sweep_enforce: {
    key: "orphan_sweep_enforce",
    label: "Orphan sandbox enforcement",
    description:
      "Lets the sandbox orphan sweep terminate sandboxes no session owns. Off, it only reports them. On, running sandboxes can be destroyed.",
    risk: "high",
    envVar: "SANDBOX_ORPHAN_SWEEP_ENFORCE",
    consumer: "control-plane scheduled jobs",
  },
  reply_rewrite: {
    key: "reply_rewrite",
    label: "Slack reply rewrite",
    description:
      "Reserved for rewriting Slack replies before they post. The consumer is not shipped yet, so this setting has no effect today.",
    risk: "standard",
    envVar: "PIT_REPLY_REWRITE_ENABLED",
    consumer: "slack-bot (not shipped)",
  },
};

export const FEATURE_FLAG_DEFINITIONS: readonly FeatureFlagDefinition[] = FEATURE_FLAG_KEYS.map(
  (key) => FEATURE_FLAG_REGISTRY[key]
);

export const FEATURE_FLAG_NOTE_MAX_LENGTH = 200;

export const featureFlagKeySchema = z.enum(FEATURE_FLAG_KEYS);

export const setFeatureFlagBodySchema = z
  .object({
    enabled: z.boolean(),
    note: z.string().max(FEATURE_FLAG_NOTE_MAX_LENGTH).optional(),
    confirm: z.string().optional(),
  })
  .strict();

export type SetFeatureFlagBody = z.infer<typeof setFeatureFlagBodySchema>;

export type FeatureFlagSource =
  "env-off" | "override" | "env-default" | "stale-override" | "fail-closed";

export interface FeatureFlagState {
  key: FeatureFlagKey;
  label: string;
  description: string;
  risk: FeatureFlagRisk;
  envVar: FeatureFlagEnvVar;
  consumer: string;
  enabled: boolean;
  source: FeatureFlagSource;
  changedBy: string | null;
  changedAt: number | null;
  note: string | null;
}

export interface FeatureFlagPreview {
  key: FeatureFlagKey;
  current: boolean;
  requested: boolean;
  description: string;
  risk: FeatureFlagRisk;
}

export interface FeatureFlagListResponse {
  flags: FeatureFlagState[];
}

export interface InternalFeatureFlagsResponse {
  flags: Record<FeatureFlagKey, boolean>;
}
