import { z } from "zod";

export type PreviewProvider = "cloudflare" | "amplify";

export interface PreviewComment {
  authorLogin: string;
  authorType: string | null;
  createdAt: string | null;
  body: string;
}

export interface PreviewCheckRun {
  name: string;
  appSlug: string | null;
  detailsUrl: string | null;
}

export interface PreviewSources {
  headSha: string;
  comments: readonly PreviewComment[];
  checkRuns: readonly PreviewCheckRun[];
}

export interface PreviewResolution {
  url: string;
  provider: PreviewProvider;
}

interface PreviewProviderMatcher {
  provider: PreviewProvider;
  hostSuffixes: readonly string[];
  candidateUrls(sources: PreviewSources): string[];
}

const MAX_PREVIEW_URL_LENGTH = 300;
const CLOUDFLARE_LOGIN = "cloudflare-workers-and-pages";
const AMPLIFY_LOGIN = "aws-amplify";
const AMPLIFY_CHECK_APP_SLUG = "aws-amplify";
const SHA_PREFIX_LENGTH = 7;
const CLOUDFLARE_DATA_LINE = /^\[cloudflare-bot-data\]: #([A-Za-z0-9+/=]+)\s*$/gm;
const COMMIT_HASH = /^[0-9a-f]{7,64}$/i;
const URL_IN_TEXT = /https:\/\/[^\s<>"'`)\]]+/g;
const UNSAFE_URL_CHARS = /[\s|<>*"'`\\]/;

const cloudflarePayloadSchema = z.looseObject({
  rows: z.array(z.unknown()),
});

const cloudflareRowSchema = z.looseObject({
  commit_hash: z.string(),
  status: z.string(),
  deployment_urls: z.array(z.string()).nullish(),
});

function normalizedLogin(login: string): string {
  return login
    .trim()
    .toLowerCase()
    .replace(/\[bot\]$/, "");
}

function isBotAuthor(comment: PreviewComment, login: string): boolean {
  return comment.authorType === "Bot" && normalizedLogin(comment.authorLogin) === login;
}

function newestFirst(comments: readonly PreviewComment[]): PreviewComment[] {
  const time = (comment: PreviewComment): number => Date.parse(comment.createdAt ?? "") || 0;
  return [...comments].sort((a, b) => time(b) - time(a));
}

function decodeCloudflarePayload(encoded: string): unknown {
  try {
    return JSON.parse(atob(encoded));
  } catch {
    return null;
  }
}

function cloudflareRowUrls(payload: unknown, headSha: string): string[] {
  const parsed = cloudflarePayloadSchema.safeParse(payload);
  if (!parsed.success) return [];
  const head = headSha.toLowerCase();
  const urls: string[] = [];
  for (const candidate of parsed.data.rows) {
    const row = cloudflareRowSchema.safeParse(candidate);
    if (!row.success) continue;
    const hash = row.data.commit_hash.toLowerCase();
    if (!COMMIT_HASH.test(hash) || !head.startsWith(hash)) continue;
    if (row.data.status.trim().toLowerCase() !== "success") continue;
    const first = row.data.deployment_urls?.[0];
    if (first !== undefined) urls.push(first);
  }
  return urls;
}

function cloudflareCandidates(sources: PreviewSources): string[] {
  const urls: string[] = [];
  for (const comment of newestFirst(sources.comments)) {
    if (!isBotAuthor(comment, CLOUDFLARE_LOGIN)) continue;
    for (const match of comment.body.matchAll(CLOUDFLARE_DATA_LINE)) {
      const payload = decodeCloudflarePayload(match[1] ?? "");
      urls.push(...cloudflareRowUrls(payload, sources.headSha));
    }
  }
  return urls;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentionsHeadSha(body: string, headSha: string): boolean {
  const head = headSha.toLowerCase();
  const alternatives = [head, head.slice(0, SHA_PREFIX_LENGTH)].map(escapeRegExp).join("|");
  return new RegExp(`(?<![0-9a-f])(?:${alternatives})(?![0-9a-f])`, "i").test(body);
}

function urlsInText(text: string): string[] {
  return Array.from(text.matchAll(URL_IN_TEXT), (match) => match[0]);
}

function amplifyCandidates(sources: PreviewSources): string[] {
  const urls: string[] = [];
  for (const run of sources.checkRuns) {
    if (run.appSlug === AMPLIFY_CHECK_APP_SLUG && run.detailsUrl) urls.push(run.detailsUrl);
  }
  for (const comment of newestFirst(sources.comments)) {
    if (!isBotAuthor(comment, AMPLIFY_LOGIN)) continue;
    if (!mentionsHeadSha(comment.body, sources.headSha)) continue;
    urls.push(...urlsInText(comment.body));
  }
  return urls;
}

const PREVIEW_PROVIDERS: readonly PreviewProviderMatcher[] = [
  {
    provider: "cloudflare",
    hostSuffixes: ["workers.dev", "pages.dev"],
    candidateUrls: cloudflareCandidates,
  },
  {
    provider: "amplify",
    hostSuffixes: ["amplifyapp.com"],
    candidateUrls: amplifyCandidates,
  },
];

function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function trustedPreviewHref(raw: string, hostSuffixes: readonly string[]): string | null {
  if (raw.length > MAX_PREVIEW_URL_LENGTH || UNSAFE_URL_CHARS.test(raw)) return null;
  if (hasControlCharacter(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  const allowed = hostSuffixes.some((suffix) => parsed.hostname.endsWith(`.${suffix}`));
  return allowed ? parsed.href : null;
}

export function resolvePreviewUrl(sources: PreviewSources): PreviewResolution | null {
  for (const matcher of PREVIEW_PROVIDERS) {
    for (const candidate of matcher.candidateUrls(sources)) {
      const href = trustedPreviewHref(candidate, matcher.hostSuffixes);
      if (href !== null) return { url: href, provider: matcher.provider };
    }
  }
  return null;
}
