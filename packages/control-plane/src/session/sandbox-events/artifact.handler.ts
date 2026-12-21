import type { SessionArtifact } from "@open-inspect/shared/types/artifacts";
import type { SandboxIngressEvent } from "@open-inspect/shared/types/sandbox-events";
import { generateId } from "../../auth/crypto";
import type { ArtifactRepository } from "../artifact-repository";
import { parsePullRequestArtifactMetadata } from "../pull-request-snapshot";
import type { EventRepository } from "../event-repository";
import type { SessionMessenger } from "../messenger";
import type { SandboxEventContext } from "./context";

/**
 * Artifact family: materialize a sandbox-reported artifact (PR, preview,
 * media, ...) into the artifact table and the timeline. The persisted and
 * broadcast event is the augmented copy — normalized type, a guaranteed id,
 * and the resolved message attribution — not the raw wire event.
 */
export class SandboxArtifactEventHandler {
  constructor(
    private readonly artifactRepository: ArtifactRepository,
    private readonly eventRepository: EventRepository,
    private readonly messenger: SessionMessenger,
    private readonly updateLastActivity: (timestamp: number) => void
  ) {}

  handleArtifact(
    event: Extract<SandboxIngressEvent, { type: "artifact" }>,
    context: SandboxEventContext
  ): void {
    const artifactType = event.artifactType;
    this.updateLastActivity(context.now);
    const metadata = event.metadata ?? null;
    const serialized = metadata ? JSON.stringify(metadata) : null;
    const existing =
      artifactType === "pr"
        ? this.artifactRepository.findPullRequestArtifact(
            parsePullRequestArtifactMetadata(serialized)
          )
        : null;
    const artifactId =
      existing !== null
        ? existing.id
        : typeof event.artifactId === "string" && event.artifactId.length > 0
          ? event.artifactId
          : generateId();
    const augmentedEvent: Extract<SandboxIngressEvent, { type: "artifact" }> = {
      ...event,
      artifactType,
      artifactId,
      messageId: context.messageId ?? undefined,
    };
    const artifact: SessionArtifact = {
      id: artifactId,
      type: artifactType,
      url: event.url,
      metadata,
      createdAt: existing !== null ? existing.created_at : context.now,
      updatedAt: context.now,
    };

    if (existing !== null) {
      this.artifactRepository.updateArtifact(existing.id, {
        url: event.url,
        metadata: serialized,
        updatedAt: context.now,
      });
    } else {
      this.artifactRepository.createArtifact({
        id: artifact.id,
        type: artifact.type,
        url: artifact.url,
        metadata: serialized,
        createdAt: context.now,
      });
    }
    this.eventRepository.createEvent({
      id: generateId(),
      type: event.type,
      data: JSON.stringify(augmentedEvent),
      messageId: context.messageId,
      createdAt: context.now,
    });

    this.messenger.broadcast({ type: "artifact_created", artifact });
    this.messenger.broadcast({ type: "sandbox_event", event: augmentedEvent });
  }
}
