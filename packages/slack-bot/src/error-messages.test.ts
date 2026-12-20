import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportFailure, resolveReportMode } from "./error-messages";
import type { Env } from "./types";

const SECRET_TOKEN = ["xoxb", "123456789012-abcdefghijklmnop"].join("-");

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    SLACK_BOT_TOKEN: SECRET_TOKEN,
    DEPLOYMENT_NAME: "pit-test",
    ...overrides,
  } as unknown as Env;
}

type Call = { url: string; body: string };

function mockSlack(options: { uploadOk?: boolean; urlOk?: boolean } = {}) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, body });
    if (url.includes("files.getUploadURLExternal")) {
      if (options.urlOk === false) return Response.json({ ok: false, error: "missing_scope" });
      return Response.json({ ok: true, upload_url: "https://files.example/upload", file_id: "F1" });
    }
    if (url.startsWith("https://files.example/")) {
      return new Response("", { status: options.uploadOk === false ? 500 : 200 });
    }
    return Response.json({ ok: true, channel: "C1", ts: "1.0", files: [{ id: "F1" }] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

function methodsOf(calls: Call[]): string[] {
  return calls.map((c) => c.url.split("?")[0]!.split("/").pop() ?? c.url);
}

describe("resolveReportMode", () => {
  it("defaults to snippet for unset or unknown values", () => {
    expect(resolveReportMode(undefined)).toBe("snippet");
    expect(resolveReportMode("nonsense")).toBe("snippet");
    expect(resolveReportMode(" OFF ")).toBe("off");
  });
});

describe("reportFailure", () => {
  let thread = 0;
  beforeEach(() => {
    thread += 1;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts one short message in the thread, then uploads the debug report", async () => {
    const { calls } = mockSlack();
    await reportFailure(makeEnv(), {
      channel: "C1",
      threadTs: `${thread}.1`,
      error: {
        source: "control-plane",
        httpStatus: 409,
        message: "Session refused: Pit runs only the claude harness, not opencode",
        traceId: "trace-abc",
      },
      component: "control-plane",
      context: { repo: "acme/app", harness: "opencode", requestText: "fix tests" },
    });
    const methods = methodsOf(calls);
    expect(methods.filter((m) => m === "chat.postMessage")).toHaveLength(1);
    const post = calls.find((c) => c.url.endsWith("chat.postMessage"));
    expect(post?.body).toContain("only runs the Claude Agent harness");
    expect(post?.body).toContain("trace-abc");
    expect(methods).toEqual(
      expect.arrayContaining(["files.getUploadURLExternal", "files.completeUploadExternal"])
    );
    for (const call of calls) expect(call.body).not.toContain(SECRET_TOKEN);
  });

  it("posts the short message even when the snippet upload fails", async () => {
    const { calls } = mockSlack({ urlOk: false });
    await expect(
      reportFailure(makeEnv(), {
        channel: "C1",
        threadTs: `${thread}.2`,
        error: { source: "slack-bot", message: "boom", traceId: "trace-x" },
        component: "slack-bot",
      })
    ).resolves.toBeUndefined();
    expect(methodsOf(calls)).toContain("chat.postMessage");
    expect(methodsOf(calls)).not.toContain("files.completeUploadExternal");
  });

  it("sends no report when the mode is off", async () => {
    const { calls } = mockSlack();
    await reportFailure(makeEnv({ ERROR_REPORTS_MODE: "off" }), {
      channel: "C1",
      threadTs: `${thread}.3`,
      error: { source: "slack-bot", message: "boom", traceId: "trace-y" },
      component: "slack-bot",
    });
    expect(methodsOf(calls)).toEqual(["chat.postMessage"]);
  });

  it("throttles repeat posts for the same thread and code", async () => {
    const { calls } = mockSlack();
    const threadTs = `${thread}.4`;
    const error = { source: "slack-bot" as const, code: "same", message: "boom", traceId: "t" };
    await reportFailure(makeEnv(), { channel: "C1", threadTs, error, component: "slack-bot" });
    await reportFailure(makeEnv(), { channel: "C1", threadTs, error, component: "slack-bot" });
    expect(methodsOf(calls).filter((m) => m === "chat.postMessage")).toHaveLength(1);
  });
});
