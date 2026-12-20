import { escapeMrkdwnText, stripBroadcastMentions, truncateForSlack } from "./mrkdwn";

const PEM =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const PEM_BLOCK = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g;
const AUTH_HEADER = /\b((?:Proxy-)?Authorization\s*:\s*(?:[A-Za-z]+\s+)?)[^\s"',}\]\\]+/gi;
const COOKIE_HEADER = /\b((?:Set-)?Cookie\s*:\s*)[^\r\n"\\]+/gi;
const SECRET_ASSIGNMENT =
  /\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|DSN|CONN)[A-Za-z0-9_]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',}\]]+)/gi;
const TOKEN_SHAPES: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\b(?:A(?:KIA)|ASIA)[A-Z0-9]{16}\b/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@]+@/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
];
const HOME_PATH = /(?:\/Users\/[^/\s"'`)]+|\/home\/[^/\s"'`)]+|\/root)(?=\/|\s|$|["'`)])/g;
const STACK_LINE = /^\s*at\s.*$/gm;
const REDACTED = "[redacted]";
const MAX_REASON_CHARS = 300;

export const MIN_SECRET_VALUE_LENGTH = 8;
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;

export function secretValuesFromEnv(env: Record<string, unknown>): string[] {
  const values = new Set<string>();
  for (const [name, raw] of Object.entries(env)) {
    if (typeof raw !== "string" || !SECRET_NAME.test(name) || raw.length < MIN_SECRET_VALUE_LENGTH)
      continue;
    values.add(raw);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactFailureText(text: string, secretValues: readonly string[] = []): string {
  let out = text.replace(PEM_BLOCK, REDACTED).replace(PEM, REDACTED);
  out = out.replace(AUTH_HEADER, (_m, head: string) => `${head}${REDACTED}`);
  out = out.replace(COOKIE_HEADER, (_m, head: string) => `${head}${REDACTED}`);
  out = out.replace(SECRET_ASSIGNMENT, (_m, key: string, sep: string) => `${key}${sep}${REDACTED}`);
  for (const value of [...secretValues].sort((a, b) => b.length - a.length)) {
    if (value.length >= MIN_SECRET_VALUE_LENGTH) out = out.split(value).join(REDACTED);
  }
  for (const pattern of TOKEN_SHAPES) out = out.replace(pattern, REDACTED);
  return out.replace(HOME_PATH, "~");
}

export function sanitiseFailureReason(
  text: string | undefined,
  secretValues: readonly string[] = [],
  maxChars = MAX_REASON_CHARS
): string | undefined {
  if (!text) return undefined;
  const withoutFrames = text
    .replace(STACK_LINE, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  const redacted = redactFailureText(withoutFrames, secretValues).replace(/\s+/g, " ").trim();
  if (redacted.length === 0) return undefined;
  const bounded = truncateForSlack(stripBroadcastMentions(redacted), maxChars).text;
  return escapeMrkdwnText(bounded);
}
