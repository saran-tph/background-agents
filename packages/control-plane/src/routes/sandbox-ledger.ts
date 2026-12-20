import { Hono } from "hono";
import type { RequestContext } from "../http/request-context";
import { admit, dispatch } from "../routing/admit";
import type { ControlPlaneHonoEnv } from "../routing/hono-env";
import { parsePitOwners } from "../pit/roles";
import { parseSandboxLedgerLimit, readSandboxLedger } from "../sandbox/sandbox-ledger-report";
import type { Env } from "../types";
import { error, json, serviceAuthorized } from "./shared";

async function readLedger(request: Request, env: Env, ctx: RequestContext): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const slackUserId = query.get("slackUserId") ?? "";
  if (slackUserId === "" || !parsePitOwners(env.PIT_OWNER_SLACK_IDS).includes(slackUserId)) {
    return error("owner only", 403);
  }
  const report = await readSandboxLedger(ctx.db, {
    limit: parseSandboxLedgerLimit(query.get("limit")),
    openOnly: query.get("open") === "1",
    now: Date.now(),
  });
  return json(report);
}

export const sandboxLedgerRoutes = new Hono<ControlPlaneHonoEnv>();

sandboxLedgerRoutes.get(
  "/internal/sandbox-ledger",
  admit({
    authentication: { kind: "service" },
    supportedScmProviders: "all",
    cacheControl: "private, no-store",
    authorization: serviceAuthorized("slack-bot"),
  }),
  (c) => dispatch(c, (request, env, _params, ctx) => readLedger(request, env, ctx))
);
