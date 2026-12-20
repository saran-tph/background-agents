import { z } from "zod";
import type { CreateEventData } from "./event-repository";

export const STOP_AUDIT_EVENT_TYPE = "session.stopped_by";

export const stopAuditSchema = z.object({
  actor: z.string().max(200).nullable(),
  displayName: z.string().max(200).nullable(),
  via: z.string().max(64).nullable(),
});

export type StopAudit = z.infer<typeof stopAuditSchema>;

export function parseStopAudit(raw: unknown): StopAudit | null {
  const parsed = stopAuditSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function stopAuditEvent(audit: StopAudit, id: string, now: number): CreateEventData {
  return {
    id,
    type: STOP_AUDIT_EVENT_TYPE,
    data: JSON.stringify({ ...audit, at: now }),
    messageId: null,
    createdAt: now,
  };
}
