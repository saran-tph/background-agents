import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SqlDatabase } from "../db/sql-database";
import {
  createTextCompletion,
  TextCompletionError,
  type TextCompletionRequest,
} from "./text-completion";

const mocks = vi.hoisted(() => ({
  getGlobal: vi.fn(),
  readKey: vi.fn(),
  connections: vi.fn(),
}));

vi.mock("../db/integration-settings", () => ({
  IntegrationSettingsStore: class {
    getGlobal = mocks.getGlobal;
  },
}));

vi.mock("../db/provider-api-keys", () => ({
  readProviderApiKey: mocks.readKey,
}));

vi.mock("../model-providers/connection-status", () => ({
  getProviderConnections: mocks.connections,
}));

vi.mock("@open-inspect/shared/classification", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, checkClassificationSettings: () => undefined };
});

vi.mock("@open-inspect/shared/models", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getValidModelOrReplacement: (model: string) => model };
});

const DB = {} as unknown as SqlDatabase;
const ENV = {
  PROVIDER_ACCOUNTS_ENCRYPTION_KEY: "fixture",
  ENABLE_NOOP_PROVIDER: undefined,
  PIT_CLASSIFIER_ANTHROPIC_BASE_URL: undefined,
};

const REQUEST: TextCompletionRequest = {
  system: "system text",
  user: "user text",
  maxTokens: 400,
  timeoutMs: 8000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fetchStub(respond: (url: string, init: RequestInit) => Promise<Response>) {
  return vi.fn(respond);
}

function completion(fetchImpl: ReturnType<typeof fetchStub>) {
  return createTextCompletion({
    db: DB,
    env: ENV,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
}

beforeEach(() => {
  mocks.getGlobal.mockReset().mockResolvedValue({
    defaults: { classificationModel: "anthropic/claude-haiku-5-5" },
  });
  mocks.connections.mockReset().mockResolvedValue([]);
  mocks.readKey.mockReset().mockResolvedValue({
    id: "key-1",
    fields: { ANTHROPIC_API_KEY: "fixture-key" },
    displayName: "fixture",
  });
});

describe("createTextCompletion", () => {
  it("returns the text of the reply and sends temperature 0 and the token cap", async () => {
    const fetchImpl = fetchStub(async () =>
      jsonResponse({ content: [{ type: "text", text: "hello" }] })
    );
    await expect(completion(fetchImpl)(REQUEST)).resolves.toBe("hello");
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toMatch(/\/v1\/messages$/);
    expect(init?.headers).toMatchObject({ "x-api-key": "fixture-key" });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      temperature: 0,
      max_tokens: 400,
      system: "system text",
      messages: [{ role: "user", content: "user text" }],
    });
  });

  it("joins only the text blocks of the reply", async () => {
    const fetchImpl = fetchStub(async () =>
      jsonResponse({
        content: [
          { type: "tool_use", name: "x", input: {} },
          { type: "text", text: "{" },
          { type: "text", text: "}" },
        ],
      })
    );
    await expect(completion(fetchImpl)(REQUEST)).resolves.toBe("{}");
  });

  it("settles a timed out request as a timeout error and never hangs", async () => {
    const fetchImpl = fetchStub(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        })
    );
    const error = await completion(fetchImpl)({ ...REQUEST, timeoutMs: 20 }).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(TextCompletionError);
    expect((error as TextCompletionError).kind).toBe("timeout");
  });

  it("fails a non-2xx reply", async () => {
    const fetchImpl = fetchStub(async () => jsonResponse({ error: "nope" }, 500));
    await expect(completion(fetchImpl)(REQUEST)).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails a non-JSON reply", async () => {
    const fetchImpl = fetchStub(async () => new Response("not json", { status: 200 }));
    await expect(completion(fetchImpl)(REQUEST)).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails a reply without a content array", async () => {
    const fetchImpl = fetchStub(async () => jsonResponse({ content: "text" }));
    await expect(completion(fetchImpl)(REQUEST)).rejects.toMatchObject({ kind: "failed" });
  });

  it("refuses output over the size cap", async () => {
    const fetchImpl = fetchStub(async () =>
      jsonResponse({ content: [{ type: "text", text: "x".repeat(4001) }] })
    );
    await expect(completion(fetchImpl)(REQUEST)).rejects.toMatchObject({ kind: "oversized" });
  });

  it("fails closed for a provider other than Anthropic", async () => {
    mocks.getGlobal.mockResolvedValue({ defaults: { classificationModel: "openai/gpt-5" } });
    const fetchImpl = fetchStub(async () => jsonResponse({ content: [] }));
    await expect(completion(fetchImpl)(REQUEST)).rejects.toMatchObject({
      kind: "unsupported_provider",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed when no Anthropic key is stored", async () => {
    mocks.readKey.mockResolvedValue(null);
    const fetchImpl = fetchStub(async () => jsonResponse({ content: [] }));
    await expect(completion(fetchImpl)(REQUEST)).rejects.toMatchObject({ kind: "unavailable" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
