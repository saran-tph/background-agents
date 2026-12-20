import { describe, expect, it } from "vitest";
import { outboundSecretValues, redactOutbound } from "./outbound-redaction";

const SECRET = "sk-live-abcdef123456";

describe("outboundSecretValues", () => {
  it("collects secret-named values of at least the sandbox minimum length, in every encoded form", () => {
    const values = outboundSecretValues({ API_TOKEN: SECRET, PLAIN: "visible-value-here" });
    expect(values).toContain(SECRET);
    expect(values).toContain(encodeURIComponent(SECRET));
    expect(values).toContain(Buffer.from(SECRET).toString("base64"));
    expect(values.some((v) => v.includes("visible-value"))).toBe(false);
  });

  it("ignores short secret-named values and non-string entries", () => {
    expect(outboundSecretValues({ DB_PASSWORD: "short", ENABLED_KEY: 42 as unknown as string })).toEqual([]);
  });
});

describe("redactOutbound", () => {
  it("replaces every raw and encoded form of a secret in outbound text", () => {
    const values = outboundSecretValues({ API_TOKEN: SECRET });
    const text = `title ${SECRET} body ${encodeURIComponent(SECRET)} b64 ${Buffer.from(SECRET).toString("base64")}`;
    const out = redactOutbound(text, values);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(encodeURIComponent(SECRET));
    expect(out).not.toContain(Buffer.from(SECRET).toString("base64"));
  });

  it("replaces base64url, lowercase hex and uppercased forms of a secret", () => {
    const values = outboundSecretValues({ API_TOKEN: SECRET });
    const base64url = Buffer.from(SECRET).toString("base64url");
    const hex = Buffer.from(SECRET).toString("hex");
    const text = `a ${base64url} b ${hex} c ${SECRET.toUpperCase()} d ${hex.toUpperCase()}`;
    const out = redactOutbound(text, values);
    expect(out).not.toContain(base64url);
    expect(out).not.toContain(hex);
    expect(out).not.toContain(SECRET.toUpperCase());
    expect(out).not.toContain(hex.toUpperCase());
  });

  it("replaces lowercase percent-escapes of a secret", () => {
    const slashed = "sk/live+abcdef123456";
    const lower = encodeURIComponent(slashed).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
    const out = redactOutbound(`x ${lower} y`, outboundSecretValues({ API_TOKEN: slashed }));
    expect(lower).toContain("%2f");
    expect(out).not.toContain(lower);
  });
});
