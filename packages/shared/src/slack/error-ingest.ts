export const ERROR_INGEST_WINDOW_MS = 120_000;
export const ERROR_INGEST_HEADERS = {
  timestamp: "x-pit-error-timestamp",
  signature: "x-pit-error-signature",
} as const;

const encoder = new TextEncoder();
const SIGNATURE_RE = /^[0-9a-f]{64}$/;
const TIMESTAMP_RE = /^\d{1,15}$/;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signErrorIngest(
  secret: string,
  timestampMs: number,
  body: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestampMs}.${body}`));
  return toHex(new Uint8Array(mac));
}

export async function verifyErrorIngest(
  secret: string,
  timestampHeader: string | null,
  signatureHeader: string | null,
  body: string,
  nowMs: number
): Promise<boolean> {
  if (!timestampHeader || !signatureHeader) return false;
  if (!TIMESTAMP_RE.test(timestampHeader) || !SIGNATURE_RE.test(signatureHeader)) return false;
  const timestampMs = Number(timestampHeader);
  if (Math.abs(nowMs - timestampMs) > ERROR_INGEST_WINDOW_MS) return false;
  const expected = await signErrorIngest(secret, timestampMs, body);
  return constantTimeEqual(expected, signatureHeader);
}
