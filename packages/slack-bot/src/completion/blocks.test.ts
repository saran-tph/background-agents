import { TEST_MODELS } from "@open-inspect/shared/models";
import { describe, expect, it } from "vitest";
import { MARKDOWN_BLOCK_MAX_CHARS } from "@open-inspect/shared/slack";
import { buildCompletionBlocks, FINAL_REPLY_MAX_CHARS } from "./blocks";
import type { AgentResponse } from "@open-inspect/shared/types/artifacts";
import type { SlackCallbackContext } from "@open-inspect/shared/types/session-api";

const BASE_CONTEXT: SlackCallbackContext = {
  source: "slack",
  channel: "C123",
  threadTs: "1234567890.123456",
  repoFullName: "octocat/hello-world",
  model: TEST_MODELS.default,
};

const BASE_RESPONSE: AgentResponse = {
  textContent: "Done.",
  toolCalls: [],
  artifacts: [],
  mediaArtifacts: [],
  success: true,
};

function ctaText(blocks: ReturnType<typeof buildCompletionBlocks>): string {
  return blocks
    .map((block) =>
      block.type === "section" ? (block as { text: { text: string } }).text.text : ""
    )
    .filter((text) => text.length > 0)
    .join("\n");
}

function getActionElements(
  blocks: ReturnType<typeof buildCompletionBlocks>
): Array<Record<string, unknown>> {
  const actionsBlock = blocks.find((block) => block.type === "actions");
  if (!actionsBlock || !actionsBlock.elements) {
    return [];
  }
  return actionsBlock.elements as Array<Record<string, unknown>>;
}

describe("buildCompletionBlocks", () => {
  it("escapes the target label in the mrkdwn status footer", () => {
    // Environment-launched sessions carry the raw environment name here.
    const blocks = buildCompletionBlocks(
      "session-123",
      BASE_RESPONSE,
      { ...BASE_CONTEXT, repoFullName: "<!channel> & co" },
      "https://app.openinspect.dev"
    );

    const footer = blocks.find((block) => block.type === "context");
    const footerText = (footer?.elements as Array<{ text: string }>)[0]?.text ?? "";
    expect(footerText).toContain("&lt;!channel&gt; &amp; co");
    expect(footerText).not.toContain("<!channel>");
  });

  it("puts a View session text link under the reply, not a button", () => {
    const blocks = buildCompletionBlocks(
      "session-123",
      BASE_RESPONSE,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(getActionElements(blocks)).toHaveLength(0);
    expect(ctaText(blocks)).toBe("<https://app.openinspect.dev/session/session-123|View session>");
  });

  it("shows the PR preview as a Preview text link above the View session link", () => {
    const previewUrl = "https://pr-12.d1abc123.amplifyapp.com/?a=1&b=2";
    const blocks = buildCompletionBlocks(
      "session-123",
      BASE_RESPONSE,
      { ...BASE_CONTEXT, previewUrl },
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).toBe(
      [
        "Preview: <https://pr-12.d1abc123.amplifyapp.com/?a=1&amp;b=2|https://pr-12.d1abc123.amplifyapp.com/?a=1&amp;b=2>",
        "<https://app.openinspect.dev/session/session-123|View session>",
      ].join("\n")
    );
  });

  it("leaves the completion message unchanged when there is no preview", () => {
    const blocks = buildCompletionBlocks(
      "session-123",
      BASE_RESPONSE,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).not.toContain("Preview:");
  });

  it("adds Create PR button for manual PR branch artifacts", () => {
    const response: AgentResponse = {
      ...BASE_RESPONSE,
      artifacts: [
        {
          type: "branch",
          url: "https://github.com/octocat/hello-world/pull/new/main...open-inspect%2Fsession-123",
          label: "Branch: open-inspect/session-123",
          metadata: {
            mode: "manual_pr",
            createPrUrl:
              "https://github.com/octocat/hello-world/pull/new/main...open-inspect%2Fsession-123",
          },
        },
      ],
    };

    const blocks = buildCompletionBlocks(
      "session-123",
      response,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).toContain("|Create PR>");
  });

  it("does not add Create PR button when a PR artifact exists", () => {
    const response: AgentResponse = {
      ...BASE_RESPONSE,
      artifacts: [
        {
          type: "branch",
          url: "https://github.com/octocat/hello-world/pull/new/main...open-inspect%2Fsession-123",
          label: "Branch: open-inspect/session-123",
          metadata: {
            mode: "manual_pr",
            createPrUrl:
              "https://github.com/octocat/hello-world/pull/new/main...open-inspect%2Fsession-123",
          },
        },
        {
          type: "pr",
          url: "https://github.com/octocat/hello-world/pull/99",
          label: "PR #99",
          metadata: { number: 99 },
        },
      ],
    };

    const blocks = buildCompletionBlocks(
      "session-123",
      response,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).not.toContain("Create PR");
  });

  it("does not add Create PR button for non-manual branch artifacts", () => {
    const response: AgentResponse = {
      ...BASE_RESPONSE,
      artifacts: [
        {
          type: "branch",
          url: "https://github.com/octocat/hello-world/tree/feature-branch",
          label: "Branch: feature-branch",
          metadata: {
            mode: "auto_branch",
            createPrUrl: "https://github.com/octocat/hello-world/pull/new/main...feature-branch",
          },
        },
      ],
    };

    const blocks = buildCompletionBlocks(
      "session-123",
      response,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).not.toContain("Create PR");
  });

  it("does not add Create PR button for wrong-type manual PR metadata", () => {
    const response: AgentResponse = {
      ...BASE_RESPONSE,
      artifacts: [
        {
          type: "branch",
          url: "https://github.com/octocat/hello-world/tree/feature-branch",
          label: "Branch: feature-branch",
          metadata: {
            mode: null,
            createPrUrl: 42,
          },
        },
      ],
    };

    const blocks = buildCompletionBlocks(
      "session-123",
      response,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).not.toContain("Create PR");
  });

  it("falls back to branch artifact URL when createPrUrl is missing", () => {
    const fallbackUrl = "https://github.com/octocat/hello-world/pull/new/main...feature-branch";
    const response: AgentResponse = {
      ...BASE_RESPONSE,
      artifacts: [
        {
          type: "branch",
          url: fallbackUrl,
          label: "Branch: feature-branch",
          metadata: {
            mode: "manual_pr",
          },
        },
      ],
    };

    const blocks = buildCompletionBlocks(
      "session-123",
      response,
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    expect(ctaText(blocks)).toContain("|Create PR>");
  });
});

describe("response block", () => {
  // Regression: agent replies are standard Markdown, but they were posted as mrkdwn
  // sections, so headings, **bold**, lists and links showed up as literal syntax.
  const build = (textContent: string, overrides: Partial<AgentResponse> = {}) =>
    buildCompletionBlocks(
      "sess-1",
      { ...BASE_RESPONSE, textContent, ...overrides },
      BASE_CONTEXT,
      "https://inspect.example.com"
    );
  const markdownBlocks = (blocks: ReturnType<typeof buildCompletionBlocks>) =>
    blocks.filter((block) => block.type === "markdown");
  const fenceCount = (text: string) => (text.match(/```/g) ?? []).length;

  it("sends a reply within the limit unchanged as one markdown block", () => {
    const textContent =
      "## Should fix\n\n**1. Deadline** can be bypassed\n\n- point [docs](https://x.dev)";
    expect(build(textContent)[0]).toEqual({ type: "markdown", text: textContent });
  });

  it("cuts a longer reply to one block within Slack's markdown limit, pointing to the session", () => {
    const blocks = build("p".repeat(MARKDOWN_BLOCK_MAX_CHARS * 2));
    const [response] = markdownBlocks(blocks);
    expect(markdownBlocks(blocks)).toHaveLength(1);
    expect(response.text.length).toBeLessThanOrEqual(FINAL_REPLY_MAX_CHARS);
    expect(response.text).toContain("Full output in the session.");
    expect(ctaText(blocks)).toContain("|View session>");
  });

  it("cuts a reply past the final reply limit", () => {
    const [response] = markdownBlocks(build("w ".repeat(2000)));
    expect(response.text.length).toBeLessThanOrEqual(FINAL_REPLY_MAX_CHARS);
    expect(response.text.length).toBeGreaterThan(FINAL_REPLY_MAX_CHARS - 200);
    expect(response.text).toContain("Full output in the session.");
  });

  it("keeps code fences balanced when the cut lands inside a fence", () => {
    const lines = Math.ceil(MARKDOWN_BLOCK_MAX_CHARS / 10);
    const code = [
      "## Code",
      "```ts",
      ...Array.from({ length: lines }, (_, i) => `x${i} = ${i};`),
      "```",
    ];
    const [response] = markdownBlocks(build(code.join("\n")));
    expect(response.text.length).toBeLessThanOrEqual(MARKDOWN_BLOCK_MAX_CHARS);
    expect(response.text).toContain("Full output in the session.");
    expect(fenceCount(response.text) % 2).toBe(0);
  });

  it("cuts an over-cap reply at a line boundary and keeps the session link", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i} of the answer`);
    const blocks = build(lines.join("\n"));
    const [response] = markdownBlocks(blocks);
    expect(response.text.length).toBeLessThanOrEqual(FINAL_REPLY_MAX_CHARS);
    expect(response.text).toMatch(/line \d+ of the answer\n\n_Full output in the session\._$/);
    expect(ctaText(blocks)).toContain("<https://inspect.example.com/session/sess-1|View session>");
  });

  it("cuts an over-cap reply at a paragraph boundary before a line boundary", () => {
    const first = `${"Opening paragraph. ".repeat(35).trim()}`;
    const second = Array.from({ length: 40 }, (_, i) => `second line ${i} of the answer`).join(
      "\n"
    );
    const [response] = markdownBlocks(build(`${first}\n\n${second}`));
    expect(response.text).toBe(`${first}\n\n_Full output in the session._`);
  });

  it("keeps a reply within the cap whole, with no note", () => {
    const text = "x".repeat(FINAL_REPLY_MAX_CHARS);
    expect(build(text)[0]).toEqual({ type: "markdown", text });
  });

  it("normalises a trailing slash on the web app URL in the session link", () => {
    const blocks = buildCompletionBlocks(
      "session-123",
      BASE_RESPONSE,
      BASE_CONTEXT,
      "https://app.openinspect.dev/"
    );
    expect(ctaText(blocks)).toBe("<https://app.openinspect.dev/session/session-123|View session>");
  });

  it("renders an agent-supplied PR URL that is not https on github.com as plain text", () => {
    const createPr = (url: string) =>
      buildCompletionBlocks(
        "session-123",
        {
          ...BASE_RESPONSE,
          artifacts: [
            {
              type: "branch",
              url: "https://github.com/octocat/hello-world/tree/x",
              label: "Branch",
              metadata: { mode: "manual_pr", createPrUrl: url },
            },
          ],
        },
        BASE_CONTEXT,
        "https://app.openinspect.dev"
      );
    for (const url of [
      "https://x.example/session/s|1>",
      "javascript:alert(1)",
      "http://github.com/a",
    ]) {
      const text = ctaText(createPr(url));
      expect(text).toContain("Create PR");
      expect(text).not.toContain(url.split("|")[0] ?? "");
      expect(text).not.toMatch(/<(javascript|http:|https:\/\/x\.example)/);
    }
  });

  it("escapes a mention-like artifact label and keeps the artifact URL as a link", () => {
    const blocks = buildCompletionBlocks(
      "session-123",
      {
        ...BASE_RESPONSE,
        artifacts: [
          {
            type: "pr",
            url: "https://github.com/octocat/hello-world/pull/7",
            label: "<!channel> PR",
            metadata: { number: 7 },
          },
        ],
      },
      BASE_CONTEXT,
      "https://app.openinspect.dev"
    );
    const created = blocks.find(
      (block) => block.type === "section" && block.text.text.startsWith("*Created:*")
    );
    expect(created?.type === "section" && created.text.text).toContain(
      "<https://github.com/octocat/hello-world/pull/7|&lt;!channel&gt; PR>"
    );
  });

  it("posts finalText as the reply, not the whole turn text", () => {
    const blocks = build("Narration.\n\nDone: PR #1 ready.", { finalText: "Done: PR #1 ready." });
    expect(markdownBlocks(blocks)).toEqual([{ type: "markdown", text: "Done: PR #1 ready." }]);
  });

  it("posts the placeholder when finalText is empty, even if the turn text is not", () => {
    const blocks = build("Narration only.", { finalText: "" });
    expect(markdownBlocks(blocks)).toEqual([]);
    expect(blocks[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "_Agent completed._" },
    });
  });

  it("keeps the error in the footer and the View session link on a failed turn", () => {
    const blocks = build("", { finalText: "", success: false, error: "sandbox boom" });
    const footer = blocks.find((block) => block.type === "context");
    expect((footer?.elements as Array<{ text: string }>)[0]?.text).toContain(
      "Failed: sandbox boom"
    );
    expect(ctaText(blocks)).toContain("|View session>");
  });

  it("never splits a surrogate pair at the cut", () => {
    for (let at = 1140; at < 1190; at++) {
      const [response] = markdownBlocks(
        build("a".repeat(at) + "\u{1F600}" + "b".repeat(300), {
          finalText: "a".repeat(at) + "\u{1F600}" + "b".repeat(300),
        })
      );
      expect(response.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(response.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      expect(response.text.length).toBeLessThanOrEqual(FINAL_REPLY_MAX_CHARS);
    }
  });

  it("never cuts a markdown link or a bare URL in half", () => {
    const url = "https://example.com/a/very/long/path/to/the/document/page";
    for (let at = 1100; at < 1200; at++) {
      const text = "a".repeat(at) + ` [docs](${url}) and ${url} end`;
      const [response] = markdownBlocks(build(text, { finalText: text }));
      expect(response.text).not.toMatch(/\]\([^)\n]*$/);
      expect(response.text).not.toMatch(/\]\([^)]*\n\n_Full output/);
      if (response.text.includes("https://"))
        expect(response.text).toMatch(
          /https:\/\/example\.com\/a\/very\/long\/path\/to\/the\/document\/page/
        );
      expect(response.text.length).toBeLessThanOrEqual(FINAL_REPLY_MAX_CHARS);
    }
  });

  it("strips broadcast mentions from replies of every length, keeping user mentions", () => {
    const mentions = "<!here> <!channel> <!everyone> <!subteam^S123|@team> cc <@U123>";
    for (const textContent of [
      mentions,
      `${mentions}\n\n${"q".repeat(MARKDOWN_BLOCK_MAX_CHARS)}`,
    ]) {
      const [response] = markdownBlocks(build(textContent));
      expect(response.text).not.toMatch(/<!(here|channel|everyone|subteam)/);
      expect(response.text).toContain("cc <@U123>");
    }
  });

  it("shows the placeholder when nothing is left after stripping broadcasts", () => {
    expect(build("<!here>")[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "_Agent completed._" },
    });
  });

  // Slack caps the text of all markdown blocks in a message together, so the reply
  // must stay the only one; assert it with every optional block populated, alongside
  // the 50-block message limit.
  it("emits one markdown block and stays within Slack's 50-block limit with every block populated", () => {
    const blocks = build("z".repeat(MARKDOWN_BLOCK_MAX_CHARS * 3), {
      mcpWarnings: Array.from({ length: 5 }, () => "&".repeat(1000)),
      artifacts: [{ type: "branch", label: "feature/x", url: "https://example.com/tree/x" }],
      toolCalls: [
        { tool: "Edit", summary: "Edit src/a.ts" },
        { tool: "Write", summary: "Write src/b.ts" },
        { tool: "Bash", summary: "Bash npm test" },
      ],
      success: false,
      error: "something went wrong",
    } as Partial<AgentResponse>);
    expect(markdownBlocks(blocks)).toHaveLength(1);
    expect(blocks.length).toBeLessThanOrEqual(50);
  });

  it("still renders a placeholder for an empty response", () => {
    expect(build("   ")[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "_Agent completed._" },
    });
  });
});

it("renders escaped personal MCP recovery with a self-service button", () => {
  const blocks = buildCompletionBlocks(
    "s",
    { ...BASE_RESPONSE, mcpWarnings: ["Connect <!channel>"] },
    BASE_CONTEXT,
    "https://app.example.com"
  );
  expect(JSON.stringify(blocks)).toContain("&lt;!channel&gt;");
  expect(getActionElements(blocks)).toContainEqual(
    expect.objectContaining({
      action_id: "mcp_connections",
      url: "https://app.example.com/settings?tab=mcp-connections",
    })
  );
});

it.each(["   ", "<!here>"])(
  "omits the generic placeholder when response %j has MCP warnings but no visible text",
  (textContent) => {
    const blocks = buildCompletionBlocks(
      "s",
      { ...BASE_RESPONSE, textContent, mcpWarnings: ["Reconnect in Settings"] },
      BASE_CONTEXT,
      "https://app.example.com"
    );
    expect(blocks.filter((block) => block.type === "markdown")).toEqual([]);
    const texts = blocks
      .filter((block) => block.type === "section")
      .map((block) => block.text.text)
      .filter((text) => !text.includes("|View session>"));
    expect(texts).toEqual([":warning: Reconnect in Settings"]);
  }
);

it("splits MCP warnings after escaping within Slack's section limit", () => {
  const blocks = buildCompletionBlocks(
    "s",
    { ...BASE_RESPONSE, mcpWarnings: ["&".repeat(1000)] },
    BASE_CONTEXT,
    "https://app.example.com"
  );
  const texts = blocks
    .filter((block) => block.type === "section")
    .map((block) => block.text.text)
    .filter((text) => !text.includes("|View session>"));
  expect(blocks[0]).toEqual({ type: "markdown", text: BASE_RESPONSE.textContent });
  expect(texts.join("")).toBe(`:warning: ${"&amp;".repeat(1000)}`);
  for (const text of texts) expect(text.length).toBeLessThanOrEqual(3000);
});
