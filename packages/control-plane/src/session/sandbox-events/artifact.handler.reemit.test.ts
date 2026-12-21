import { describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { SandboxIngressEvent } from "@open-inspect/shared/types/sandbox-events";
import { createNodeSqlStorage } from "../../node/sqlite-storage";
import { ArtifactRepository } from "../artifact-repository";
import { EventRepository } from "../event-repository";
import type { SessionMessenger } from "../messenger";
import { initSchema } from "../schema";
import { SandboxArtifactEventHandler } from "./artifact.handler";

type ArtifactIngress = Extract<SandboxIngressEvent, { type: "artifact" }>;

function setup() {
  const sql = createNodeSqlStorage(new DatabaseSync(":memory:")).sql;
  initSchema(sql);
  const artifacts = new ArtifactRepository(sql);
  const messenger = { broadcast: vi.fn() } as unknown as SessionMessenger;
  const handler = new SandboxArtifactEventHandler(
    artifacts,
    new EventRepository(sql, (closure) => closure()),
    messenger,
    vi.fn()
  );
  return { artifacts, handler };
}

function prEvent(artifactId: string): ArtifactIngress {
  return {
    type: "artifact",
    artifactType: "pr",
    artifactId,
    url: "https://github.com/acme/web/pull/12",
    metadata: { number: 12, repoOwner: "acme", repoName: "web" },
  } as unknown as ArtifactIngress;
}

describe("re-emitted PR artifacts keep their first opened time", () => {
  it("updates the existing row and keeps its created_at", () => {
    const { artifacts, handler } = setup();
    handler.handleArtifact(prEvent("a-1"), { now: 1000, messageId: null, processingMessage: null });
    handler.handleArtifact(prEvent("a-2"), {
      now: 9_000_000,
      messageId: null,
      processingMessage: null,
    });
    const rows = artifacts.listArtifacts().filter((row) => row.type === "pr");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "a-1", created_at: 1000, updated_at: 9_000_000 });
  });
});
