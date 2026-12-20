import { afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_INGEST_HEADERS, verifyErrorIngest } from "@open-inspect/shared/slack";
import { reportFailure } from "./error-messages";
import type { Env } from "./types";

const INGEST_URL = "https://janitor.example/errors";
const PORTAL = "https://portal.example";
const INGEST_SECRET = "link-ingest-secret-value";

type Call = { url: string; body: string; headers: Record<string, string> };

function mockFetch(ingestStatus = 201) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === "string" ? init.body : "";
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      calls.push({ url, body, headers });
      if (url === INGEST_URL) {
        const id = (JSON.parse(body) as { id: string }).id;
        return ingestStatus === 201
          ? Response.json({ id }, { status: 201 })
          : new Response("", { status: ingestStatus });
      }
      if (url.includes("files.getUploadURLExternal")) {
        return Response.json({
          ok: true,
          upload_url: "https://files.example/upload",
          file_id: "F1",
        });
      }
      if (url.startsWith("https://files.example/")) return new Response("", { status: 200 });
      return Response.json({ ok: true, channel: "C1", ts: "1.0" });
    })
  );
  return calls;
}

function env(overrides: Partial<Env> = {}): Env {
  return {
    SLACK_BOT_TOKEN: ["xoxb", "token-value-123456"].join("-"),
    DEPLOYMENT_NAME: "pit-test",
    PIT_ERROR_INGEST_URL: INGEST_URL,
    PIT_ERROR_INGEST_SECRET: INGEST_SECRET,
    PIT_PORTAL_URL: PORTAL,
    ERROR_REPORTS_MODE: "link",
    ...overrides,
  } as unknown as Env;
}

const failure = (threadTs: string) => ({
  channel: "C9",
  threadTs,
  error: {
    source: "control-plane" as const,
    httpStatus: 500,
    message: "boom",
    traceId: "trace-link",
  },
  component: "control-plane",
});

const methodOf = (c: Call) => c.url.split("?")[0]!.split("/").pop() ?? c.url;

describe("reportFailure link mode", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ingests a signed report, links it in the thread, and skips the snippet", async () => {
    const calls = mockFetch();
    await reportFailure(env(), failure("9001.1"));
    const ingest = calls.find((c) => c.url === INGEST_URL);
    expect(ingest).toBeDefined();
    const ts = ingest!.headers[ERROR_INGEST_HEADERS.timestamp]!;
    expect(
      await verifyErrorIngest(
        INGEST_SECRET,
        ts,
        ingest!.headers[ERROR_INGEST_HEADERS.signature]!,
        ingest!.body,
        Number(ts)
      )
    ).toBe(true);
    const id = (JSON.parse(ingest!.body) as { id: string }).id;
    const post = calls.find((c) => methodOf(c) === "chat.postMessage");
    expect(post?.body).toContain(`${PORTAL}/errors/${id}`);
    expect(calls.map(methodOf)).not.toContain("files.getUploadURLExternal");
  });

  it("falls back to the snippet when no ingest secret is set", async () => {
    const calls = mockFetch();
    await reportFailure(env({ PIT_ERROR_INGEST_SECRET: undefined }), failure("9002.1"));
    expect(calls.some((c) => c.url === INGEST_URL)).toBe(false);
    expect(calls.map(methodOf)).toContain("files.completeUploadExternal");
  });

  it("still posts the message and uploads the snippet when ingest fails", async () => {
    const calls = mockFetch(500);
    await reportFailure(env(), failure("9003.1"));
    const post = calls.find((c) => methodOf(c) === "chat.postMessage");
    expect(post).toBeDefined();
    expect(post?.body).not.toContain(`${PORTAL}/errors/`);
    expect(calls.map(methodOf)).toContain("files.completeUploadExternal");
  });

  it("never sends the ingest secret or the bot token in the message", async () => {
    const calls = mockFetch();
    await reportFailure(env(), failure("9004.1"));
    for (const c of calls.filter((x) => methodOf(x) === "chat.postMessage")) {
      expect(c.body).not.toContain(INGEST_SECRET);
      expect(c.body).not.toContain(["xoxb", "token-value-123456"].join("-"));
    }
  });
});
