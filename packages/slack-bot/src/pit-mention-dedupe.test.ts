import { describe, expect, it } from "vitest";
import { claimMessage } from "./pit-mention-dedupe";

function kv() {
  const m = new Map<string, string>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
  } as unknown as KVNamespace;
}

describe("claimMessage", () => {
  it("first claim wins, second loses, other messages are independent", async () => {
    const env = { SLACK_KV: kv() };
    expect(await claimMessage(env, "C1", "1.1")).toBe(true);
    expect(await claimMessage(env, "C1", "1.1")).toBe(false);
    expect(await claimMessage(env, "C1", "1.2")).toBe(true);
    expect(await claimMessage(env, "C2", "1.1")).toBe(true);
  });

  it("fails open when KV throws", async () => {
    const broken = {
      SLACK_KV: {
        get: async () => {
          throw new Error("kv");
        },
        put: async () => {},
      } as unknown as KVNamespace,
    };
    expect(await claimMessage(broken, "C1", "1.1")).toBe(true);
  });
});
