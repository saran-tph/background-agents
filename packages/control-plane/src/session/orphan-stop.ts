import { IDLE_SESSION_WINDOW_MS } from "./idle-session-reconciler";

export interface OrphanStopFacts {
  sessionStatus: string;
  sessionUpdatedAt: number;
  sandboxLastHeartbeat: number | null;
  socketAttached: boolean;
  processing: boolean;
  pendingMessages: number;
}

export type OrphanStopJudgement =
  | "stop"
  | "session_active"
  | "socket_attached"
  | "processing"
  | "pending_messages"
  | "fresh_heartbeat"
  | "recent_activity";

export function judgeOrphanStop(
  facts: OrphanStopFacts,
  now: number,
  windowMs: number = IDLE_SESSION_WINDOW_MS
): OrphanStopJudgement {
  if (facts.sessionStatus === "active") return "session_active";
  if (facts.socketAttached) return "socket_attached";
  if (facts.processing) return "processing";
  if (facts.pendingMessages > 0) return "pending_messages";
  if (facts.sandboxLastHeartbeat !== null && now - facts.sandboxLastHeartbeat <= windowMs) {
    return "fresh_heartbeat";
  }
  if (now - facts.sessionUpdatedAt <= windowMs) return "recent_activity";
  return "stop";
}
