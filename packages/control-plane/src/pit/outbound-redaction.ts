const SECRET_NAME_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
/** Matches the sandbox's pit_redact.py MIN_SECRET_LENGTH so both sides redact the same values. */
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

function variantsOf(value: string): string[] {
  const forms = new Set<string>();
  const bases = [value, jsonEscaped(value)];
  for (const base of bases) {
    forms.add(base);
    forms.add(encodeURIComponent(base));
    forms.add(base64Of(base));
    forms.add(jsonEscaped(base));
  }
  return [...forms];
}

/** Every secret-looking env value, in the raw, URL, base64 and JSON-escaped forms it can leave in text. */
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
