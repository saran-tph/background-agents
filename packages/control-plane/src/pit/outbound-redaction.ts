const SECRET_NAME_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
export const PIT_MIN_SECRET_LENGTH = 8;
export const PIT_REDACTED = "[redacted]";

function jsonEscaped(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function base64Of(value: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64UrlOf(value: string): string {
  return base64Of(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hexOf(value: string): string {
  return Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function percentEscapedLowerOf(value: string): string {
  return encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
}

function variantsOf(value: string): string[] {
  const forms = new Set<string>();
  for (const base of [value, jsonEscaped(value)]) {
    for (const form of [base, encodeURIComponent(base), percentEscapedLowerOf(base), base64Of(base), base64UrlOf(base), hexOf(base), jsonEscaped(base)]) {
      forms.add(form);
      forms.add(form.toUpperCase());
    }
  }
  return [...forms];
}

export function outboundSecretValues(env: object): string[] {
  const found = new Set<string>();
  for (const [name, raw] of Object.entries(env)) {
    if (typeof raw !== "string" || !SECRET_NAME_RE.test(name) || raw.length < PIT_MIN_SECRET_LENGTH) continue;
    for (const variant of variantsOf(raw)) found.add(variant);
  }
  return [...found].sort((a, b) => b.length - a.length);
}

export function redactOutbound(text: string, values: readonly string[]): string {
  let redacted = text;
  const longestFirst = [...values].sort((a, b) => b.length - a.length);
  for (const value of longestFirst) redacted = redacted.split(value).join(PIT_REDACTED);
  return redacted;
}
