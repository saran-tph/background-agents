import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../logger";
import { ScmCredentialsService } from "../session/scm-credentials-service";
import type { SourceControlProvider } from "../source-control";
import { PIT_FIXER_CREDENTIAL_PERMISSIONS } from "./policy";

describe("fixer credentials", () => {
  it("drops pull_requests to read and keeps contents write", async () => {
    const generate = vi.fn().mockResolvedValue({ username: "x-access-token", password: "tok", expiresAtEpochMs: Date.now() + 600_000 });
    const provider = { name: "github", generateCredentialHelperAuth: generate } as unknown as SourceControlProvider;
    const log = { error() {}, warn() {}, info() {}, debug() {} } as unknown as Logger;
    await new ScmCredentialsService(
      provider,
      log,
      async () => ({ kind: "repositories", repositoryIds: [1] }) as never,
      PIT_FIXER_CREDENTIAL_PERMISSIONS
    ).getCredentials();
    expect(generate).toHaveBeenLastCalledWith(expect.anything(), {
      permissions: { contents: "write", pull_requests: "read", metadata: "read" },
    });
  });
});
