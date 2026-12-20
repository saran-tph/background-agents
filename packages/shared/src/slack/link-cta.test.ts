import { describe, expect, it } from "vitest";
import { linkCtaBlock, sessionPageUrl, slackLink } from "./link-cta";

describe("slackLink", () => {
  it("renders an https link with an escaped label", () => {
    expect(slackLink("View session", "https://app.example.com/session/s1")).toBe(
      "<https://app.example.com/session/s1|View session>"
    );
  });

  it("escapes broadcast and user-mention lookalikes in the label", () => {
    expect(slackLink("<!channel>", "https://app.example.com/s")).toBe(
      "<https://app.example.com/s|&lt;!channel&gt;>"
    );
    expect(slackLink("<@U123>", "https://app.example.com/s")).toBe(
      "<https://app.example.com/s|&lt;@U123&gt;>"
    );
  });

  it("percent-encodes a pipe in the URL and escapes ampersands and angle brackets", () => {
    expect(slackLink("x", "https://x.example/session/s|1>")).toBe(
      "<https://x.example/session/s%7C1%3E|x>"
    );
    expect(slackLink("x", "https://x.example/a?b=1&c=2")).toBe(
      "<https://x.example/a?b=1&amp;c=2|x>"
    );
  });

  it("renders a javascript: URL as plain escaped text, never as a link", () => {
    expect(slackLink("Run <me>", "javascript:alert(1)")).toBe("Run &lt;me&gt;");
  });

  it("renders a non-https URL as plain text", () => {
    expect(slackLink("Old", "http://x.example/a")).toBe("Old");
  });

  it("renders a URL with embedded credentials as plain text", () => {
    expect(slackLink("Old", "https://user:pw@github.com/a/b/pull/1")).toBe("Old");
  });

  it("renders a URL outside the allowed hosts as plain text", () => {
    expect(slackLink("PR", "https://evil.example/pull/1", ["github.com"])).toBe("PR");
    expect(slackLink("PR", "https://github.com/a/b/pull/1", ["github.com"])).toBe(
      "<https://github.com/a/b/pull/1|PR>"
    );
  });

  it("renders a malformed URL as plain text", () => {
    expect(slackLink("Bad", "not a url")).toBe("Bad");
  });
});

describe("linkCtaBlock", () => {
  it("is one mrkdwn section holding every link, joined with a separator", () => {
    expect(
      linkCtaBlock([
        { label: "View session", url: "https://app.example.com/session/s1" },
        { label: "Create PR", url: "https://github.com/a/b/pull/new/x", hosts: ["github.com"] },
      ])
    ).toEqual({
      type: "section",
      text: {
        type: "mrkdwn",
        text: "<https://app.example.com/session/s1|View session>  ·  <https://github.com/a/b/pull/new/x|Create PR>",
      },
    });
  });
});

describe("sessionPageUrl", () => {
  it("normalises trailing slashes on the web app URL", () => {
    expect(sessionPageUrl("https://app.example.com/", "s1")).toBe(
      "https://app.example.com/session/s1"
    );
    expect(sessionPageUrl("https://app.example.com///", "s1")).toBe(
      "https://app.example.com/session/s1"
    );
    expect(sessionPageUrl("https://app.example.com", "s1")).toBe(
      "https://app.example.com/session/s1"
    );
  });
});
