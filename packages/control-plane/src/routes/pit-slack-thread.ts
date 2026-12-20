export type SlackOrigin = { channel: string; threadTs: string };

export type NotifyThread = { threadTs: string; source: "origin" | "request" | "none" };

export function resolveNotifyThread(input: {
  targetChannelId: string;
  requestThreadTs: string | undefined;
  origin: SlackOrigin | null;
}): NotifyThread {
  const { targetChannelId, requestThreadTs, origin } = input;
  if (origin && origin.channel === targetChannelId) {
    return { threadTs: origin.threadTs, source: "origin" };
  }
  if (requestThreadTs) return { threadTs: requestThreadTs, source: "request" };
  return { threadTs: "", source: "none" };
}

export function parseSlackOrigin(callbackContext: unknown): SlackOrigin | null {
  if (typeof callbackContext !== "string") return null;
  try {
    const value: unknown = JSON.parse(callbackContext);
    if (typeof value !== "object" || value === null) return null;
    const { channel, threadTs } = value as Record<string, unknown>;
    return typeof channel === "string" && channel && typeof threadTs === "string" && threadTs
      ? { channel, threadTs }
      : null;
  } catch {
    return null;
  }
}
