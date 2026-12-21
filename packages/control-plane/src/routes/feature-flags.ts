import { Hono } from "hono";
import {
  FEATURE_FLAG_DEFINITIONS,
  FEATURE_FLAG_KEYS,
  FEATURE_FLAG_REGISTRY,
  featureFlagKeySchema,
  setFeatureFlagBodySchema,
  type FeatureFlagKey,
  type FeatureFlagListResponse,
  type FeatureFlagState,
  type InternalFeatureFlagsResponse,
} from "@open-inspect/shared/feature-flags";
import { writeFeatureFlag, type FeatureFlagWrite } from "../db/feature-flags";
import {
  getEffectiveFlags,
  invalidateFeatureFlagCache,
  type EffectiveFeatureFlag,
  type EffectiveFeatureFlags,
} from "../flags/feature-flags";
import type { Principal } from "../auth/principal";
import type { RequestContext } from "../http/request-context";
import { createLogger } from "../logger";
import { admit, dispatch } from "../routing/admit";
import type { ControlPlaneHonoEnv } from "../routing/hono-env";
import type { Env } from "../types";
import { generateId } from "../auth/crypto";
import { parseBody } from "./body";
import {
  GITHUB_USER_OR_SERVICE_ROUTE,
  error,
  json,
  requirePermission,
  serviceAuthorized,
} from "./shared";

const logger = createLogger("router:feature-flags");

export const FEATURE_FLAG_WRITE_WINDOW_MS = 60 * 60 * 1000;
export const FEATURE_FLAG_WRITE_LIMIT = 20;

function toState(key: FeatureFlagKey, flag: EffectiveFeatureFlag): FeatureFlagState {
  const definition = FEATURE_FLAG_REGISTRY[key];
  return {
    ...definition,
    enabled: flag.enabled,
    source: flag.source,
    changedBy: flag.changedBy ?? null,
    changedAt: flag.changedAt ?? null,
    note: flag.note ?? null,
  };
}

function booleanFlags(flags: EffectiveFeatureFlags): Record<FeatureFlagKey, boolean> {
  const entries = FEATURE_FLAG_KEYS.map((key) => [key, flags[key].enabled] as const);
  return Object.fromEntries(entries) as Record<FeatureFlagKey, boolean>;
}

export function viaOf(principal: Principal | undefined): FeatureFlagWrite["via"] | null {
  if (principal?.kind === "user") return "web";
  if (principal?.kind === "personal-access-token") return "mcp";
  return null;
}

async function listFlags(
  _request: Request,
  env: Env,
  _params: object,
  ctx: RequestContext
): Promise<Response> {
  const flags = await getEffectiveFlags(env, ctx.db);
  const body: FeatureFlagListResponse = {
    flags: FEATURE_FLAG_DEFINITIONS.map((definition) =>
      toState(definition.key, flags[definition.key])
    ),
  };
  return json(body);
}

async function setFlag(
  request: Request,
  env: Env,
  params: { key: string },
  ctx: RequestContext
): Promise<Response> {
  const parsedKey = featureFlagKeySchema.safeParse(params.key);
  if (!parsedKey.success) return error(`Unknown feature flag: ${params.key}`, 404);
  const key = parsedKey.data;

  const body = await parseBody(request, setFeatureFlagBodySchema);
  if (body instanceof Response) return body;

  const actorId = ctx.authorization?.userId;
  if (!actorId) return error("Feature flags need a signed-in owner", 403);

  const definition = FEATURE_FLAG_REGISTRY[key];
  const current = (await getEffectiveFlags(env, ctx.db))[key].enabled;

  if (definition.risk === "high" && body.confirm !== key) {
    return json(
      {
        error: `Confirm by sending confirm: "${key}"`,
        code: "confirmation_required",
        preview: {
          key,
          current,
          requested: body.enabled,
          description: definition.description,
          risk: definition.risk,
        },
      },
      409
    );
  }

  const now = Date.now();
  const via = viaOf(ctx.principal);
  if (via === null) return error("Feature flags need a signed-in owner", 403);
  const accepted = await writeFeatureFlag(
    ctx.db,
    {
      eventId: generateId(),
      key,
      previousEnabled: current,
      enabled: body.enabled,
      actorId,
      changedAt: now,
      via,
      note: body.note ?? null,
    },
    { windowStartMs: now - FEATURE_FLAG_WRITE_WINDOW_MS, maxWrites: FEATURE_FLAG_WRITE_LIMIT }
  );
  if (!accepted) return error("Too many feature flag changes this hour; try again later", 429);
  invalidateFeatureFlagCache();

  logger.info("feature_flag.changed", {
    event: "feature_flag.changed",
    key,
    from: current,
    to: body.enabled,
    actor_id: actorId,
    via,
  });

  const updated = await getEffectiveFlags(env, ctx.db);
  return json({ flag: toState(key, updated[key]) });
}

async function internalFlags(
  _request: Request,
  env: Env,
  _params: object,
  ctx: RequestContext
): Promise<Response> {
  const body: InternalFeatureFlagsResponse = {
    flags: booleanFlags(await getEffectiveFlags(env, ctx.db)),
  };
  return json(body);
}

export const featureFlagRoutes = new Hono<ControlPlaneHonoEnv>();

featureFlagRoutes.get(
  "/feature-flags",
  admit({
    ...GITHUB_USER_OR_SERVICE_ROUTE,
    authorization: requirePermission("feature_flags.read"),
    personalAccessTokens: "accept",
    cacheControl: "private, no-store",
  }),
  (c) => dispatch(c, listFlags)
);

featureFlagRoutes.put(
  "/feature-flags/:key",
  admit({
    ...GITHUB_USER_OR_SERVICE_ROUTE,
    authorization: requirePermission("feature_flags.manage"),
    personalAccessTokens: "accept",
    cacheControl: "private, no-store",
  }),
  (c) => dispatch(c, setFlag)
);

featureFlagRoutes.get(
  "/internal/feature-flags",
  admit({
    authentication: { kind: "service" },
    supportedScmProviders: "all",
    cacheControl: "private, no-store",
    authorization: serviceAuthorized("slack-bot"),
  }),
  (c) => dispatch(c, internalFlags)
);
