export type PitRole = "owner" | "admin" | "member";

const SLACK_ACTOR_PREFIX = "slack:";

export function parsePitOwners(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
}

export function slackMemberIdOf(authorId: string | null): string | null {
  if (authorId === null || !authorId.startsWith(SLACK_ACTOR_PREFIX)) return null;
  const id = authorId.slice(SLACK_ACTOR_PREFIX.length);
  return id === "" ? null : id;
}

export function resolvePitRole(input: {
  authorId: string | null;
  source?: string | null;
  owners: readonly string[];
  webOwners?: readonly string[];
  admins: readonly string[];
}): { role: PitRole; slackId: string | null } {
  if (
    input.source === "web" &&
    input.authorId !== null &&
    !input.authorId.startsWith(SLACK_ACTOR_PREFIX) &&
    (input.webOwners ?? []).includes(input.authorId)
  ) {
    return { role: "owner", slackId: null };
  }
  const slackId = slackMemberIdOf(input.authorId);
  if (slackId === null) return { role: "member", slackId: null };
  if (input.owners.includes(slackId)) return { role: "owner", slackId };
  if (input.admins.includes(slackId)) return { role: "admin", slackId };
  return { role: "member", slackId };
}
