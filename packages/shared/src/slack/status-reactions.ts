import { z } from "zod";

export const REQUEST_STATUSES = [
  "received",
  "needs-choice",
  "starting",
  "working",
  "testing",
  "pr-waiting",
  "done",
  "failed",
  "blocked",
  "stopped",
] as const;

export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const DEFAULT_STATUS_EMOJI: Record<RequestStatus, string> = {
  received: "eyes",
  "needs-choice": "question",
  starting: "hourglass_flowing_sand",
  working: "gear",
  testing: "test_tube",
  "pr-waiting": "raising_hand",
  done: "white_check_mark",
  failed: "x",
  blocked: "no_entry_sign",
  stopped: "octagonal_sign",
};

export const EMOJI_ALLOWLIST = z.enum([
  ...Object.values(DEFAULT_STATUS_EMOJI),
  "robot_face",
  "speech_balloon",
  "warning",
  "hourglass",
  "lock",
]);

export const StatusReactionOverridesSchema = z.partialRecord(
  z.enum(REQUEST_STATUSES),
  EMOJI_ALLOWLIST
);

export type StatusReactionOverrides = z.infer<typeof StatusReactionOverridesSchema>;

export function resolveStatusEmoji(
  status: RequestStatus,
  overrides?: StatusReactionOverrides
): string {
  return overrides?.[status] ?? DEFAULT_STATUS_EMOJI[status];
}
