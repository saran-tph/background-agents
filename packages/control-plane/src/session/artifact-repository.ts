import { parsePullRequestArtifactMetadata } from "./pull-request-snapshot";
import type { ArtifactType } from "@open-inspect/shared/types/artifacts";
import type { SqlStorage } from "./sql-storage";
import { artifactRowSchema, SessionStorageIntegrityError, type ArtifactRow } from "./types";

/** Data for creating an artifact. */
export interface CreateArtifactData {
  id: string;
  type: ArtifactType;
  url: string | null;
  metadata: string | null;
  createdAt: number;
}

/** Data for updating an artifact's content in place (PR lifecycle updates). */
export interface UpdateArtifactData {
  url: string;
  metadata: string | null;
  updatedAt: number;
}

/** Persistence for artifacts scoped to one session. */
export class ArtifactRepository {
  constructor(private readonly sql: SqlStorage) {}

  createArtifact(data: CreateArtifactData): void {
    // updated_at starts at created_at; only content changes advance it.
    this.sql.exec(
      `INSERT INTO artifacts (id, type, url, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      data.id,
      data.type,
      data.url,
      data.metadata,
      data.createdAt,
      data.createdAt
    );
  }

  findPullRequestArtifact(metadata: Record<string, unknown>): ArtifactRow | null {
    const number = metadata.number;
    const owner = typeof metadata.repoOwner === "string" ? metadata.repoOwner.toLowerCase() : null;
    const repo = typeof metadata.repoName === "string" ? metadata.repoName.toLowerCase() : null;
    if (typeof number !== "number" || owner === null || repo === null) return null;
    return (
      this.listArtifacts().find((artifact) => {
        if (artifact.type !== "pr") return false;
        const existing = parsePullRequestArtifactMetadata(artifact.metadata);
        return (
          existing.number === number &&
          String(existing.repoOwner ?? "").toLowerCase() === owner &&
          String(existing.repoName ?? "").toLowerCase() === repo
        );
      }) ?? null
    );
  }

  updateArtifact(artifactId: string, data: UpdateArtifactData): void {
    this.sql.exec(
      `UPDATE artifacts SET url = ?, metadata = ?, updated_at = ? WHERE id = ?`,
      data.url,
      data.metadata,
      data.updatedAt,
      artifactId
    );
  }

  listArtifacts(): ArtifactRow[] {
    const result = this.sql.exec(`SELECT * FROM artifacts ORDER BY created_at DESC`);
    return result.toArray().map((row) => parseArtifactRow(row));
  }

  getArtifactById(artifactId: string): ArtifactRow | null {
    const result = this.sql.exec(`SELECT * FROM artifacts WHERE id = ?`, artifactId);
    const row = result.toArray()[0];
    return row === undefined ? null : parseArtifactRow(row);
  }
}

function parseArtifactRow(row: unknown): ArtifactRow {
  const parsed = artifactRowSchema.safeParse(row);
  if (parsed.success) return parsed.data;
  throw new SessionStorageIntegrityError("Malformed persisted artifact row");
}
