import type { SlackGlobalConfig } from "@open-inspect/shared/types/integrations";
import { DEFAULT_HARNESS, harnessIdSchema, type HarnessId } from "@open-inspect/shared/harnesses";
import { isValidModel } from "@open-inspect/shared/models";
import { z } from "zod";
import { signedControlPlaneFetch } from "./internal-auth";
import { createLogger } from "./logger";
import type { Env } from "./types";

const log = createLogger("slack-settings");

const slackSettingsResponseSchema = z.object({
  settings: z
    .object({
      defaults: z
        .object({
          harness: harnessIdSchema.optional(),
          model: z.string().optional(),
          sessionInstructions: z.string().optional(),
        })
        .optional(),
    })
    .nullable(),
}) satisfies z.ZodType<{ settings: Pick<SlackGlobalConfig, "defaults"> | null }>;

export interface SlackSettings {
  /** Harness for new sessions; incompatible models are refused. */
  harness: HarnessId;
  defaultModel?: string;
  sessionInstructions?: string;
}

function slackDefaultHarness(env: Pick<Env, "PIT_POLICY">): HarnessId {
  return env.PIT_POLICY?.trim() ? "claude" : DEFAULT_HARNESS;
}

/** Fetch and normalize workspace Slack settings without blocking callers on failure. */
export async function getSlackSettings(env: Env, traceId?: string): Promise<SlackSettings> {
  return (
    (await getAuthoritativeSlackSettings(env, traceId)) ?? {
      harness: slackDefaultHarness(env),
    }
  );
}

/** Return null on failure, distinct from successfully reading absent settings. */
export async function getAuthoritativeSlackSettings(
  env: Env,
  traceId?: string
): Promise<SlackSettings | null> {
  try {
    const response = await signedControlPlaneFetch(env, {
      method: "GET",
      url: "https://internal/integration-settings/slack",
      traceId,
    });
    if (!response.ok) {
      log.warn("slack_settings.fetch_failed", {
        trace_id: traceId,
        http_status: response.status,
      });
      return null;
    }

    const parsed = slackSettingsResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      log.warn("slack_settings.invalid_response", { trace_id: traceId });
      return null;
    }
    const defaults = parsed.data.settings?.defaults;
    if (!defaults) return { harness: slackDefaultHarness(env) };
    const { harness, model, sessionInstructions: instructions } = defaults;
    return {
      harness: harness ?? slackDefaultHarness(env),
      defaultModel: model && isValidModel(model) ? model : undefined,
      sessionInstructions: instructions?.trim() ? instructions : undefined,
    };
  } catch (error) {
    log.warn("slack_settings.fetch_error", {
      trace_id: traceId,
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return null;
  }
}
