import { describe, expect, it } from "vitest";
import {
  resolvePreviewUrl,
  trustedPreviewHref,
  type PreviewComment,
  type PreviewSources,
} from "./preview-url.js";

const HEAD = ["9f3c2ab4", "1d7e8c05", "b6a1f2e3", "d4c5b6a7", "f8e9d0c1"].join("");
const OLD_HEAD = ["0a1b2c3d", "4e5f6a7b", "8c9d0e1f", "2a3b4c5d", "6e7f8a9b"].join("");
const CF_LOGIN = "cloudflare-workers-and-pages[bot]";
const CF_URL = "https://feature-x-pit-scratch.saran-05e.workers.dev/";
const AMPLIFY_URL = "https://pr-12.d1abc123.amplifyapp.com/";
const EVIL_AMPLIFY_URL = "https://evil.amplifyapp.com/";
const EARLY = "2026-12-21T10:00:00Z";
const LATE = "2026-12-21T11:00:00Z";

function cloudflareComment(rows: unknown[], login = CF_LOGIN): PreviewComment {
  const data = Buffer.from(JSON.stringify({ version: 1, rows })).toString("base64");
  return {
    authorLogin: login,
    authorType: "Bot",
    createdAt: EARLY,
    body: ["Workers Builds summary table", `[cloudflare-bot-data]: #${data}`].join("\n"),
  };
}

function botComment(login: string, body: string, createdAt = EARLY): PreviewComment {
  return { authorLogin: login, authorType: "Bot", createdAt, body };
}

function cfRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    commit_hash: HEAD.slice(0, 7),
    status: "Success",
    deployment_urls: [CF_URL],
    deployment_state: "Deployed",
    modified_at: "2026-12-21T10:00:00Z",
    ...overrides,
  };
}

function sources(overrides: Partial<PreviewSources> = {}): PreviewSources {
  return { headSha: HEAD, comments: [], checkRuns: [], ...overrides };
}

const AMPLIFY_CHECK = { name: "Amplify Hosting", appSlug: "aws-amplify", detailsUrl: AMPLIFY_URL };

describe("resolvePreviewUrl Cloudflare Workers Builds", () => {
  it("returns the deployment URL of a successful row for the head commit", () => {
    expect(resolvePreviewUrl(sources({ comments: [cloudflareComment([cfRow()])] }))).toEqual({
      url: CF_URL,
      provider: "cloudflare",
    });
  });

  it("returns null when the only row failed to build", () => {
    const row = cfRow({ status: "Failed", deployment_urls: [], deployment_state: "Not deployed" });
    expect(resolvePreviewUrl(sources({ comments: [cloudflareComment([row])] }))).toBeNull();
  });

  it("returns null when the row commit hash is not the head sha", () => {
    const row = cfRow({ commit_hash: "1234567" });
    expect(resolvePreviewUrl(sources({ comments: [cloudflareComment([row])] }))).toBeNull();
  });

  it("ignores the same marker posted by another commenter", () => {
    const forged = cloudflareComment([cfRow()], "some-user");
    expect(resolvePreviewUrl(sources({ comments: [forged] }))).toBeNull();
  });

  it("accepts the bot login without the [bot] suffix", () => {
    const comment = cloudflareComment([cfRow()], "cloudflare-workers-and-pages");
    expect(resolvePreviewUrl(sources({ comments: [comment] }))?.url).toBe(CF_URL);
  });

  it("skips a row with no deployment URL and uses the next successful row", () => {
    const rows = [cfRow({ deployment_urls: [] }), cfRow({ deployment_urls: [CF_URL] })];
    expect(resolvePreviewUrl(sources({ comments: [cloudflareComment(rows)] }))?.url).toBe(CF_URL);
  });

  it("ignores a marker whose payload is not valid base64 JSON", () => {
    const comment = botComment(CF_LOGIN, "[cloudflare-bot-data]: #%%%not-base64");
    expect(resolvePreviewUrl(sources({ comments: [comment] }))).toBeNull();
  });

  it("takes the newest successful Cloudflare comment when several match", () => {
    const older = {
      ...cloudflareComment([cfRow({ deployment_urls: ["https://old.workers.dev/"] })]),
      createdAt: EARLY,
    };
    const newer = {
      ...cloudflareComment([cfRow({ deployment_urls: ["https://new.workers.dev/"] })]),
      createdAt: LATE,
    };
    expect(resolvePreviewUrl(sources({ comments: [older, newer] }))?.url).toBe(
      "https://new.workers.dev/"
    );
  });
});

describe("resolvePreviewUrl Amplify", () => {
  it("takes the details URL of a check run from the pinned Amplify app", () => {
    expect(resolvePreviewUrl(sources({ checkRuns: [AMPLIFY_CHECK] }))).toEqual({
      url: AMPLIFY_URL,
      provider: "amplify",
    });
  });

  it("refuses a check named like Amplify from an unrelated app with an amplifyapp.com URL", () => {
    const checkRuns = [
      { name: "amplify-preview", appSlug: "some-other-app", detailsUrl: AMPLIFY_URL },
    ];
    expect(resolvePreviewUrl(sources({ checkRuns }))).toBeNull();
  });

  it("refuses lookalike check names from other apps, even with an amplifyapp.com URL", () => {
    const checkRuns = [
      { name: "AWS Amplify (fake)", appSlug: "some-app", detailsUrl: EVIL_AMPLIFY_URL },
      { name: "AWS Amplifyx", appSlug: "aws-amplifyx", detailsUrl: EVIL_AMPLIFY_URL },
    ];
    expect(resolvePreviewUrl(sources({ checkRuns }))).toBeNull();
  });

  it("refuses a sha embedded inside a longer hex run", () => {
    const comments = [botComment("aws-amplify[bot]", `${AMPLIFY_URL} ff${HEAD.slice(0, 7)}99`)];
    expect(resolvePreviewUrl(sources({ comments }))).toBeNull();
  });

  it("accepts the full head sha as a whole token in the same comment body", () => {
    const comments = [botComment("aws-amplify[bot]", `${AMPLIFY_URL} built ${HEAD}`)];
    expect(resolvePreviewUrl(sources({ comments }))?.url).toBe(AMPLIFY_URL);
  });

  it("refuses a URL when the head sha appears only in a different comment", () => {
    const comments = [
      botComment("aws-amplify[bot]", `${AMPLIFY_URL} preview`, EARLY),
      botComment("aws-amplify[bot]", `built ${HEAD.slice(0, 7)}`, LATE),
    ];
    expect(resolvePreviewUrl(sources({ comments }))).toBeNull();
  });

  it("refuses a Cloudflare marker posted by a non-Bot author with the exact login", () => {
    const comment = { ...cloudflareComment([cfRow()]), authorType: "User" };
    expect(resolvePreviewUrl(sources({ comments: [comment] }))).toBeNull();
    const missing = { ...cloudflareComment([cfRow()]), authorType: null };
    expect(resolvePreviewUrl(sources({ comments: [missing] }))).toBeNull();
  });

  it("takes a preview URL from an Amplify bot comment that names the head sha", () => {
    const comments = [
      botComment("aws-amplify[bot]", `Preview ready ${AMPLIFY_URL} for ${HEAD.slice(0, 7)}`),
    ];
    expect(resolvePreviewUrl(sources({ comments }))?.url).toBe(AMPLIFY_URL);
  });

  it("refuses an Amplify-prefixed login that is not the exact Amplify bot", () => {
    const comments = [
      botComment(
        "aws-amplify-attacker",
        `preview https://evil.amplifyapp.com/ ${HEAD.slice(0, 7)}`
      ),
    ];
    expect(resolvePreviewUrl(sources({ comments }))).toBeNull();
  });

  it("refuses an Amplify-named comment whose author is a plain user", () => {
    const comment = {
      ...botComment("aws-amplify", `${AMPLIFY_URL} ${HEAD.slice(0, 7)}`),
      authorType: "User",
    };
    expect(resolvePreviewUrl(sources({ comments: [comment] }))).toBeNull();
  });

  it("refuses an Amplify comment when the author type is missing", () => {
    const comment = {
      ...botComment("aws-amplify", `${AMPLIFY_URL} ${HEAD.slice(0, 7)}`),
      authorType: null,
    };
    expect(resolvePreviewUrl(sources({ comments: [comment] }))).toBeNull();
  });

  it("ignores an Amplify comment that references an older commit", () => {
    const comments = [botComment("aws-amplify", `${AMPLIFY_URL} built ${OLD_HEAD.slice(0, 7)}`)];
    expect(resolvePreviewUrl(sources({ comments }))).toBeNull();
  });

  it("takes the newest matching Amplify comment, not the oldest, for a new head", () => {
    const comments = [
      botComment("aws-amplify", `https://old.amplifyapp.com/ ${HEAD.slice(0, 7)}`, EARLY),
      botComment("aws-amplify", `https://new.amplifyapp.com/ ${HEAD.slice(0, 7)}`, LATE),
    ];
    expect(resolvePreviewUrl(sources({ comments }))?.url).toBe("https://new.amplifyapp.com/");
  });

  it("does not use an old-commit comment after a new head arrives", () => {
    const oldComment = botComment("aws-amplify", `${AMPLIFY_URL} ${OLD_HEAD.slice(0, 7)}`, EARLY);
    expect(resolvePreviewUrl(sources({ headSha: HEAD, comments: [oldComment] }))).toBeNull();
  });

  it("ignores an amplifyapp.com URL from an arbitrary commenter", () => {
    const comments = [botComment("random-user", `try ${AMPLIFY_URL} ${HEAD.slice(0, 7)}`)];
    expect(resolvePreviewUrl(sources({ comments }))).toBeNull();
  });

  it("ignores an Amplify-named check that links to the AWS console", () => {
    const checkRuns = [
      {
        name: "Amplify",
        appSlug: "aws-amplify",
        detailsUrl: "https://console.aws.amazon.com/amplify/home",
      },
    ];
    expect(resolvePreviewUrl(sources({ checkRuns }))).toBeNull();
  });
});

describe("resolvePreviewUrl provider order and purity", () => {
  it("prefers Cloudflare when both providers report a preview", () => {
    const result = resolvePreviewUrl(
      sources({ comments: [cloudflareComment([cfRow()])], checkRuns: [AMPLIFY_CHECK] })
    );
    expect(result).toEqual({ url: CF_URL, provider: "cloudflare" });
  });

  it("returns the same answer for the same input and does not mutate it", () => {
    const input = sources({ comments: [cloudflareComment([cfRow()])] });
    const snapshot = JSON.stringify(input);
    const first = resolvePreviewUrl(input);
    expect(resolvePreviewUrl(input)).toEqual(first);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe("trustedPreviewHref", () => {
  const suffixes = ["workers.dev"];

  it("accepts an https URL on an allowlisted subdomain and returns the normalised href", () => {
    expect(trustedPreviewHref("https://X.workers.dev", suffixes)).toBe("https://x.workers.dev/");
  });

  it("rejects a non-allowlisted host", () => {
    expect(trustedPreviewHref("https://evil.example.com/", suffixes)).toBeNull();
  });

  it("rejects a host that only contains the suffix", () => {
    expect(trustedPreviewHref("https://workers.dev.evil.example.com/", suffixes)).toBeNull();
  });

  it("rejects http", () => {
    expect(trustedPreviewHref("http://x.workers.dev/", suffixes)).toBeNull();
  });

  it("rejects embedded credentials", () => {
    expect(trustedPreviewHref("https://user:pass@x.workers.dev/", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://user@x.workers.dev/", suffixes)).toBeNull();
  });

  it("rejects a URL over 300 characters", () => {
    const long = `https://${"a".repeat(290)}.workers.dev/`;
    expect(trustedPreviewHref(long, suffixes)).toBeNull();
  });

  it("rejects whitespace and unparseable input", () => {
    expect(trustedPreviewHref("https://x.workers.dev/ extra", suffixes)).toBeNull();
    expect(trustedPreviewHref("not a url", suffixes)).toBeNull();
  });

  it("refuses pipe, angle brackets, asterisk, and control characters", () => {
    expect(trustedPreviewHref("https://x.workers.dev/a|b", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://x.workers.dev/a>b", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://x.workers.dev/a<b", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://x.workers.dev/*bold*", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://x.workers.dev/a\u0007b", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://x.workers.dev/a\u007fb", suffixes)).toBeNull();
    expect(trustedPreviewHref("https://x.workers.dev/a\tb", suffixes)).toBeNull();
  });

  it("drops a Cloudflare URL that fails validation and keeps the search going", () => {
    const rows = [cfRow({ deployment_urls: ["http://x.workers.dev/"] })];
    expect(resolvePreviewUrl(sources({ comments: [cloudflareComment(rows)] }))).toBeNull();
  });
});
