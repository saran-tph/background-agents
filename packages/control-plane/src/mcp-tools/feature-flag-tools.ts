import {
  FEATURE_FLAG_KEYS,
  FEATURE_FLAG_NOTE_MAX_LENGTH,
  featureFlagKeySchema,
} from "@open-inspect/shared/feature-flags";
import { z } from "zod";
import { defineTool, parseResponse, type ToolDefinition } from "./definition";

const flagStateSchema = z.object({
  key: featureFlagKeySchema,
  label: z.string(),
  description: z.string(),
  risk: z.enum(["high", "standard"]),
  envVar: z.string(),
  consumer: z.string(),
  enabled: z.boolean(),
  source: z.enum(["env-off", "override", "env-default", "stale-override", "fail-closed"]),
  changedBy: z.string().nullable(),
  changedAt: z.number().nullable(),
  note: z.string().nullable(),
});

const flagListSchema = z.object({ flags: z.array(flagStateSchema) });

const setResponseSchema = z.object({ flag: flagStateSchema });

const flagKey = z
  .enum(FEATURE_FLAG_KEYS)
  .describe(
    "The flag to set: merge_enabled, intent_judge, idle_reconciler_enforce, orphan_sweep_enforce, or reply_rewrite"
  );

export const FEATURE_FLAG_TOOLS: ToolDefinition[] = [
  defineTool({
    name: "list_feature_flags",
    scopes: ["feature_flags.read"],
    title: "List feature flags",
    readOnly: true,
    description:
      "List the engine's feature flags: each flag's label, what it does and its risk, whether " +
      "it is on, why (locked off by the environment, an override, or the environment default), " +
      "and who changed it last and when. Changes take effect within 30 seconds on every instance.",
    inputSchema: {},
    run: async (client) =>
      parseResponse(flagListSchema, await client.get("/feature-flags"), "feature flag list"),
  }),
  defineTool({
    name: "set_feature_flag",
    scopes: ["feature_flags.manage"],
    title: "Set a feature flag",
    readOnly: false,
    destructive: true,
    description:
      "Turn one feature flag on or off. Only the workspace Owner can grant feature_flags.manage, " +
      "and it is not in the Hand off work consent preset: tick it explicitly. A high-risk flag " +
      "(merge_enabled, intent_judge, idle_reconciler_enforce, orphan_sweep_enforce) first returns " +
      "a preview with status confirmation_required and does not change anything; call again with " +
      "confirm set to the flag key to apply it. A flag whose environment variable is set to off is " +
      "locked off by the environment, and changing it has no effect until that is removed. The " +
      "optional note is kept in the change history, up to 200 characters. Changes take effect " +
      "within 30 seconds.",
    inputSchema: {
      key: flagKey,
      enabled: z.boolean().describe("true to turn the flag on, false to turn it off"),
      confirm: z
        .string()
        .optional()
        .describe("For a high-risk flag: the flag key, sent after the preview"),
      note: z
        .string()
        .max(FEATURE_FLAG_NOTE_MAX_LENGTH)
        .optional()
        .describe("Why the flag changed, kept in the change history"),
    },
    run: async (client, args) => {
      const current = parseResponse(
        flagListSchema,
        await client.get("/feature-flags"),
        "feature flag list"
      ).flags.find((flag) => flag.key === args.key);
      if (!current) throw new Error(`Unknown feature flag: ${args.key}`);
      if (current.risk === "high" && args.confirm !== args.key) {
        return {
          status: "confirmation_required",
          preview: {
            key: args.key,
            current: current.enabled,
            requested: args.enabled,
            description: current.description,
            risk: current.risk,
          },
          next: `Call set_feature_flag again with confirm set to "${args.key}" to apply.`,
        };
      }
      const body = { enabled: args.enabled, confirm: args.confirm, note: args.note };
      return parseResponse(
        setResponseSchema,
        await client.put(`/feature-flags/${encodeURIComponent(args.key)}`, body),
        "feature flag change"
      );
    },
  }),
];
