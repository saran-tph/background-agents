import { createKvCacheStore } from "@open-inspect/shared/cache-store";
import type { Env } from "./types";

const CLAIM_TTL_MS = 10 * 60 * 1000;

export async function claimMessage(
  env: Pick<Env, "SLACK_KV">,
  channel: string,
  ts: string
): Promise<boolean> {
  const key = `msg:${channel}:${ts}`;
  try {
    const store = createKvCacheStore(env.SLACK_KV);
    if (await store.get(key)) return false;
    await store.put(key, "1", { ttlMs: CLAIM_TTL_MS });
    return true;
  } catch {
    return true;
  }
}
