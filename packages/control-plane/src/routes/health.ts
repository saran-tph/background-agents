import { Hono } from "hono";
import { admit, dispatch } from "../routing/admit";
import type { ControlPlaneHonoEnv } from "../routing/hono-env";
import { pitPolicyState } from "../pit/enforcement";
import { json, NO_AUTHORIZATION, type RequestContext } from "./shared";
import type { Env } from "../types";

export function healthResponse(env: Env): Response {
  const pit = pitPolicyState(env);
  if (pit === "missing" || pit === "invalid") {
    return json({ status: "unhealthy", service: "open-inspect-control-plane", pit }, 503);
  }
  return json({ status: "healthy", service: "open-inspect-control-plane", pit });
}

async function handleHealth(
  _request: Request,
  env: Env,
  _params: object,
  _ctx: RequestContext
): Promise<Response> {
  return healthResponse(env);
}

export const healthRoutes = new Hono<ControlPlaneHonoEnv>();

healthRoutes.get(
  "/health",
  admit({
    authentication: { kind: "public" },
    supportedScmProviders: "all",
    authorization: NO_AUTHORIZATION,
  }),
  (c) => dispatch(c, handleHealth)
);
