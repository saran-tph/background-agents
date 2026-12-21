import { describe, expect, it } from "vitest";
import {
  authorizationDatabase,
  createTestEnv,
  createTestRequestHandler,
  signedServiceRequest,
  TEST_BACKGROUND_TASK_CONTEXT,
  TEST_SERVICE_SECRETS,
} from "../router.test-support";
import { featureFlagRoutes } from "./feature-flags";

const handleRequest = createTestRequestHandler([featureFlagRoutes]);
const env = createTestEnv({ ...TEST_SERVICE_SECRETS, DB: authorizationDatabase() });

describe("GET /internal/feature-flags", () => {
  it("answers the slack-bot with booleans for every flag and nothing else", async () => {
    const request = await signedServiceRequest("https://test.local/internal/feature-flags", {
      service: "slack-bot",
    });

    const response = await handleRequest(request, env, TEST_BACKGROUND_TASK_CONTEXT);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { flags: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(["flags"]);
    expect(Object.keys(body.flags).sort()).toEqual(
      [
        "idle_reconciler_enforce",
        "intent_judge",
        "merge_enabled",
        "orphan_sweep_enforce",
        "reply_rewrite",
      ].sort()
    );
    expect(Object.values(body.flags).every((value) => typeof value === "boolean")).toBe(true);
  });

  it("refuses a service other than slack-bot", async () => {
    const request = await signedServiceRequest("https://test.local/internal/feature-flags", {
      service: "linear-bot",
    });

    const response = await handleRequest(request, env, TEST_BACKGROUND_TASK_CONTEXT);

    expect(response.status).toBe(403);
  });

  it("refuses an unsigned request", async () => {
    const response = await handleRequest(
      new Request("https://test.local/internal/feature-flags"),
      env,
      TEST_BACKGROUND_TASK_CONTEXT
    );

    expect(response.status).toBe(401);
  });
});
