import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as AuthenticateModule from "../auth/authenticate";
import { invalidateFeatureFlagCache } from "../flags/feature-flags";
import {
  authorizationDatabase,
  createTestEnv,
  createTestRequestHandler,
  emptyStatement,
  TEST_BACKGROUND_TASK_CONTEXT,
  TEST_SERVICE_SECRETS,
  TEST_USER_ID,
} from "../router.test-support";
import type { PermissionId } from "@open-inspect/shared/rbac";
import type { SqlDatabase, SqlStatement } from "../db/sql-database";
import { featureFlagRoutes, viaOf } from "./feature-flags";

const mocks = vi.hoisted(() => ({ authenticate: vi.fn() }));

vi.mock("../auth/authenticate", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthenticateModule>()),
  authenticate: mocks.authenticate,
}));

const handleRequest = createTestRequestHandler([featureFlagRoutes]);

interface DbOptions {
  permissions?: readonly PermissionId[];
  recentWrites?: number;
}

function flagDatabase(options: DbOptions = {}) {
  const writes: SqlStatement[][] = [];
  const admitted = (options.recentWrites ?? 0) < 20;
  const batch: SqlDatabase["batch"] = async <T = unknown>(statements: SqlStatement[]) => {
    writes.push(statements);
    return statements.map((_statement, index) => ({
      results: [] as T[],
      meta: { changes: index === 0 && !admitted ? 0 : 1 },
    }));
  };
  const db: SqlDatabase = authorizationDatabase({
    userId: TEST_USER_ID,
    ...(options.permissions ? { permissions: options.permissions } : {}),
    statement: () => emptyStatement(),
    batch,
  });
  return { db, writes };
}

function callRoute(
  path: string,
  init: { method?: string; body?: unknown; db: SqlDatabase }
): Promise<Response> {
  const env = createTestEnv({ ...TEST_SERVICE_SECRETS, DB: init.db });
  const request = new Request(`https://test.local${path}`, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return handleRequest(request, env, TEST_BACKGROUND_TASK_CONTEXT);
}

describe("feature flag routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateFeatureFlagCache();
    mocks.authenticate.mockImplementation(async (request: Request) => ({
      principal: { kind: "user", userId: TEST_USER_ID },
      request,
    }));
  });

  it("lists every flag for an owner, each defaulting to its env value", async () => {
    const { db } = flagDatabase();
    const response = await callRoute("/feature-flags", { db });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      flags: { key: string; enabled: boolean; source: string }[];
    };
    expect(body.flags.map((flag) => flag.key).sort()).toEqual(
      [
        "idle_reconciler_enforce",
        "intent_judge",
        "merge_enabled",
        "orphan_sweep_enforce",
        "reply_rewrite",
      ].sort()
    );
    expect(
      body.flags.every((flag) => flag.enabled === false && flag.source === "env-default")
    ).toBe(true);
  });

  it("lets a role with only feature_flags.read list but not change a flag", async () => {
    const readOnly = flagDatabase({ permissions: ["feature_flags.read"] });
    expect((await callRoute("/feature-flags", { db: readOnly.db })).status).toBe(200);

    const put = await callRoute("/feature-flags/reply_rewrite", {
      method: "PUT",
      body: { enabled: true },
      db: readOnly.db,
    });
    expect(put.status).toBe(403);
    expect(readOnly.writes).toHaveLength(0);
  });

  it("refuses a role without feature_flags.read", async () => {
    const { db } = flagDatabase({ permissions: ["sessions.read"] });
    expect((await callRoute("/feature-flags", { db })).status).toBe(403);
  });

  it("answers a high-risk change without confirm with a 409 preview and writes nothing", async () => {
    const { db, writes } = flagDatabase();
    const response = await callRoute("/feature-flags/merge_enabled", {
      method: "PUT",
      body: { enabled: true },
      db,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "confirmation_required",
      preview: { key: "merge_enabled", current: false, requested: true, risk: "high" },
    });
    expect(writes).toHaveLength(0);
  });

  it("applies a high-risk change when confirm repeats the key, in one batch", async () => {
    const { db, writes } = flagDatabase();
    const response = await callRoute("/feature-flags/merge_enabled", {
      method: "PUT",
      body: { enabled: true, confirm: "merge_enabled", note: "turning merge on for the release" },
      db,
    });

    expect(response.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toHaveLength(2);
    expect(await response.json()).toMatchObject({ flag: { key: "merge_enabled" } });
  });

  it("applies a standard-risk change without confirm", async () => {
    const { db, writes } = flagDatabase();
    const response = await callRoute("/feature-flags/reply_rewrite", {
      method: "PUT",
      body: { enabled: true },
      db,
    });

    expect(response.status).toBe(200);
    expect(writes).toHaveLength(1);
  });

  it("refuses an unknown key with 404", async () => {
    const { db } = flagDatabase();
    const response = await callRoute("/feature-flags/not_a_flag", {
      method: "PUT",
      body: { enabled: true },
      db,
    });
    expect(response.status).toBe(404);
  });

  it("refuses extra fields in the body", async () => {
    const { db, writes } = flagDatabase();
    const response = await callRoute("/feature-flags/reply_rewrite", {
      method: "PUT",
      body: { enabled: true, secret: "x" },
      db,
    });
    expect(response.status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it("rate limits writes per actor after twenty in an hour", async () => {
    const { db, writes } = flagDatabase({ recentWrites: 20 });
    const response = await callRoute("/feature-flags/reply_rewrite", {
      method: "PUT",
      body: { enabled: true },
      db,
    });

    expect(response.status).toBe(429);
    expect(writes).toHaveLength(1);
  });
});

describe("viaOf", () => {
  it("records a browser session as web and a personal access token or OAuth client as mcp", () => {
    expect(viaOf({ kind: "user", userId: TEST_USER_ID })).toBe("web");
    expect(
      viaOf({
        kind: "personal-access-token",
        userId: TEST_USER_ID,
        tokenId: "token-1",
        grant: ["feature_flags.manage"],
        oauthClientId: "client-1",
      })
    ).toBe("mcp");
    expect(
      viaOf({ kind: "personal-access-token", userId: TEST_USER_ID, tokenId: "token-2", grant: [] })
    ).toBe("mcp");
  });

  it("refuses any other principal", () => {
    expect(viaOf(undefined)).toBeNull();
    expect(viaOf({ kind: "service", service: "slack-bot", actor: null })).toBeNull();
  });
});
