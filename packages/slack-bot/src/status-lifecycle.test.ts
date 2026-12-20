import { TEST_MODELS } from "@open-inspect/shared/models";
import { afterEach, describe, expect, it, vi } from "vitest";
import { processSlackCompletion } from "./completion/delivery";
import type { SlackCompletionJob } from "./completion/job";
import { extractAgentResponse } from "./completion/extractor";
import { deliverMediaArtifacts } from "./completion/media-upload";
import { addWorkingReaction, resetWorkingStatusForTests, setStatusReaction } from "./reactions";
import type { Env } from "./types";
import type * as ExtractorModule from "./completion/extractor";
import type * as MediaUploadModule from "./completion/media-upload";

vi.mock("./completion/extractor", async (importOriginal) => {
  const actual = await importOriginal<typeof ExtractorModule>();
  return { ...actual, extractAgentResponse: vi.fn() };
});

vi.mock("./completion/media-upload", async (importOriginal) => {
  const actual = await importOriginal<typeof MediaUploadModule>();
  return { ...actual, deliverMediaArtifacts: vi.fn() };
});

const CHANNEL = "C123";
const PARENT = "111.000";
const MESSAGE = "111.222";

/** A Slack that keeps the reaction set per message, like the real one. */
function fakeSlack() {
  const reactions = new Map<string, Set<string>>();
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const method = String(url).split("/").pop() ?? "";
    if (!["reactions.add", "reactions.remove", "chat.postMessage"].includes(method)) {
      return Response.json({ ok: true });
    }
    if (method === "chat.postMessage")
      return Response.json({ ok: true, channel: CHANNEL, ts: "999.1" });
    const body = JSON.parse(String(init?.body)) as { timestamp: string; name: string };
    const set = reactions.get(body.timestamp) ?? new Set<string>();
    reactions.set(body.timestamp, set);
    if (method === "reactions.add") {
      if (set.has(body.name)) return Response.json({ ok: false, error: "already_reacted" });
      set.add(body.name);
    } else {
      if (!set.has(body.name)) return Response.json({ ok: false, error: "no_reaction" });
      set.delete(body.name);
    }
    return Response.json({ ok: true });
  });
  return { fetchMock, present: (ts: string) => [...(reactions.get(ts) ?? [])].sort() };
}

function env(): Env {
  return {
    SLACK_KV: {
      get: vi.fn(async () => null),
      put: vi.fn(),
      delete: vi.fn(),
    } as unknown as KVNamespace,
    SLACK_COMPLETION_QUEUE: {} as Queue,
    CONTROL_PLANE: {
      fetch: vi.fn(async () => Response.json({ artifacts: [] })),
    } as unknown as Fetcher,
    DEPLOYMENT_NAME: "test",
    CONTROL_PLANE_URL: "https://control-plane.test",
    WEB_APP_URL: "https://app.test",
    DEFAULT_MODEL: TEST_MODELS.default,
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: "signing-secret",
    SERVICE_AUTH_SECRET: "internal-secret",
    LOG_LEVEL: "error",
  };
}

function completion(overrides: Partial<SlackCompletionJob> = {}): SlackCompletionJob {
  return {
    version: 1,
    deliveryId: "11111111-1111-4111-8111-111111111111",
    source: "session",
    sessionId: "session-1",
    messageId: "message-1",
    success: true,
    channel: CHANNEL,
    threadTs: PARENT,
    reactionMessageTs: MESSAGE,
    context: { repoFullName: "acme/app", model: TEST_MODELS.default },
    traceId: "trace-1",
    ...overrides,
  };
}

describe("request status lifecycle in Slack", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetWorkingStatusForTests();
  });

  it("ends with one done status on the user message and the thread parent", async () => {
    vi.mocked(extractAgentResponse).mockResolvedValue({
      textContent: "Done.",
      toolCalls: [],
      artifacts: [],
      mediaArtifacts: [],
      success: true,
    });
    vi.mocked(deliverMediaArtifacts).mockResolvedValue({ uploaded: 0, failed: 0, omitted: 0 });
    const slack = fakeSlack();
    const target = {
      channel: CHANNEL,
      messageTs: MESSAGE,
      threadParentTs: PARENT,
      traceId: "trace-1",
    };

    await addWorkingReaction(env(), CHANNEL, MESSAGE, "trace-1");
    resetWorkingStatusForTests();
    await setStatusReaction(env(), target, "starting", { from: ["received"] });
    resetWorkingStatusForTests();
    await setStatusReaction(env(), target, "working", { from: ["received", "starting"] });
    resetWorkingStatusForTests();
    await processSlackCompletion(completion(), env());

    expect(slack.present(MESSAGE)).toEqual(["white_check_mark"]);
    expect(slack.present(PARENT)).toEqual(["white_check_mark"]);
  });

  it.each([
    { state: "open" as const, expected: ["raising_hand"] },
    { state: "unknown" as const, expected: ["gear"] },
  ])(
    "completion with pullRequestState $state leaves the status at $expected",
    async ({ state, expected }) => {
      vi.mocked(extractAgentResponse).mockResolvedValue({
        textContent: "Done.",
        toolCalls: [],
        artifacts: [],
        mediaArtifacts: [],
        success: true,
      });
      vi.mocked(deliverMediaArtifacts).mockResolvedValue({ uploaded: 0, failed: 0, omitted: 0 });
      const slack = fakeSlack();

      await setStatusReaction(env(), { channel: CHANNEL, messageTs: MESSAGE }, "working", {
        from: ["received"],
      });
      resetWorkingStatusForTests();
      await processSlackCompletion(
        completion({
          context: {
            repoFullName: "acme/app",
            model: TEST_MODELS.default,
            pullRequestState: state,
          },
        }),
        env()
      );

      expect(slack.present(MESSAGE)).toEqual(expected);
    }
  );

  it("ends with one failed status when the completion reports failure", async () => {
    vi.mocked(extractAgentResponse).mockResolvedValue({
      textContent: "",
      toolCalls: [],
      artifacts: [],
      mediaArtifacts: [],
      success: false,
    });
    vi.mocked(deliverMediaArtifacts).mockResolvedValue({ uploaded: 0, failed: 0, omitted: 0 });
    const slack = fakeSlack();

    await setStatusReaction(env(), { channel: CHANNEL, messageTs: MESSAGE }, "working", {
      from: ["received"],
    });
    resetWorkingStatusForTests();
    await processSlackCompletion(completion({ success: false, error: "boom" }), env());

    expect(slack.present(MESSAGE)).toEqual(["x"]);
  });
});
