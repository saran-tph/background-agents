import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../logger";
import { ScmCredentialsService } from "../session/scm-credentials-service";
import type { SourceControlProvider } from "../source-control";
import { PIT_REVIEWER_CREDENTIAL_PERMISSIONS, checkPitBase, parsePitPolicy } from "./policy";

const log = { error() {}, warn() {}, info() {}, debug() {} } as unknown as Logger;
const auth = { username: "x-access-token", password: "tok", expiresAtEpochMs: Date.now() + 600_000 };
const scope = async () => ({ kind: "repositories", repositoryIds: [1] }) as never;

describe("reviewer credentials", () => {
  it("passes the narrowed permissions to the provider, and none for a normal session", async () => {
    const generate = vi.fn().mockResolvedValue(auth);
    const provider = { name: "github", generateCredentialHelperAuth: generate } as unknown as SourceControlProvider;
    await new ScmCredentialsService(provider, log, scope, PIT_REVIEWER_CREDENTIAL_PERMISSIONS).getCredentials();
    expect(generate).toHaveBeenLastCalledWith(expect.anything(), {
      permissions: { contents: "read", pull_requests: "read", metadata: "read" },
    });
    await new ScmCredentialsService(provider, log, scope).getCredentials();
    expect(generate).toHaveBeenLastCalledWith(expect.anything());
  });
});

describe("a reviewer cannot open a PR: its session base is the PR head branch", () => {
  const policy = parsePitPolicy(
    JSON.stringify({ repos: { "acme/web": { baseBranch: "feature/base", protectedBranches: ["main"] } } })
  );
  it("is refused by the base guard (patch 0002)", () => {
    const msg = checkPitBase(policy, "acme/web", "pit/fix-login-ab12cd");
    expect(msg).toContain("pit/fix-login-ab12cd");
    expect(msg).toContain("allowed: feature/base");
  });
});
