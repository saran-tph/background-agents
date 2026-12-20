import { TEST_MODELS } from "@open-inspect/shared/models";
import { vi } from "vitest";
import type { Logger } from "../logger";
import type { PitPolicy } from "../pit/policy";
import type { PullRequestSnapshot, SourceControlProvider } from "../source-control";
import type { ArtifactRepository, CreateArtifactData } from "./artifact-repository";
import {
  PullRequestCreationClaims,
  SessionPullRequestService,
  type CreatePullRequestInput,
  type PullRequestServiceDeps,
} from "./pull-request-service";
import { buildSessionRepositories } from "./repository-target";
import type { ArtifactRow, SessionRepositoryRow, SessionRow } from "./types";

export function createPitInput(
  overrides: Partial<CreatePullRequestInput> = {}
): CreatePullRequestInput {
  return {
    title: "Test PR",
    body: "Body text",
    repoOwner: "acme",
    repoName: "web",
    promptingUserId: "user-1",
    resolvePromptingAuth: async () => ({ auth: null }),
    sessionUrl: "https://app.example.com/session/session-name-1",
    ...overrides,
  };
}

export interface PitHarnessOptions {
  remoteBranches?: string[];
  openPr?: PullRequestSnapshot | null;
  prLifecycle?: PullRequestSnapshot["lifecycleState"];
  mergeableState?: string | null;
}

function snapshotFor(
  number: number,
  lifecycleState: PullRequestSnapshot["lifecycleState"]
): PullRequestSnapshot {
  return {
    number,
    url: `https://github.com/acme/web/pull/${number}`,
    lifecycleState,
    isDraft: false,
    headBranch: "feature/pilot",
    baseBranch: "develop",
    repoOwner: "acme",
    repoName: "web",
  };
}

export function createPitHarness(
  pitPolicy: PitPolicy | null,
  sessionBase = "main",
  options: PitHarnessOptions = {}
) {
  const remote = new Set(
    options.remoteBranches ?? [
      "main",
      "develop",
      "feature/base",
      "feature/pilot",
      "release-1.0",
      sessionBase,
    ]
  );
  const session: SessionRow = {
    id: "session-1",
    session_name: "session-name-1",
    title: null,
    repo_owner: "acme",
    repo_name: "web",
    repo_id: 123,
    base_branch: sessionBase,
    branch_name: null,
    base_sha: null,
    current_sha: null,
    agent_session_id: null,
    harness: "opencode",
    model: TEST_MODELS.default,
    reasoning_effort: null,
    status: "active",
    status_revision: 1,
    parent_session_id: null,
    spawn_source: "user",
    spawn_depth: 0,
    code_server_enabled: 0,
    vnc_enabled: 0,
    total_cost: 0,
    max_cost_usd: null,
    budget_exhausted: 0,
    sandbox_settings: null,
    environment_id: null,
    created_at: 1,
    updated_at: 1,
  };
  const repositoryRows: SessionRepositoryRow[] = [
    {
      position: 0,
      repo_owner: "acme",
      repo_name: "web",
      repo_id: 123,
      base_branch: sessionBase,
      branch_name: null,
      base_sha: null,
      current_sha: null,
    },
  ];
  const provider = {
    name: "github" as const,
    generatePushAuth: vi.fn<SourceControlProvider["generatePushAuth"]>(async () => ({
      authType: "app",
      token: "app-token",
    })),
    getRepository: vi.fn<SourceControlProvider["getRepository"]>(async (_auth, repo) => ({
      ...repo,
      fullName: `${repo.owner}/${repo.name}`,
      defaultBranch: "main",
      isPrivate: true,
      providerRepoId: `${repo.owner}/${repo.name}`,
    })),
    buildGitPushSpec: vi.fn<SourceControlProvider["buildGitPushSpec"]>((config) => ({
      remoteUrl: "https://example.invalid/repo.git",
      redactedRemoteUrl: "https://example.invalid/repo.git",
      refspec: `${config.sourceRef}:refs/heads/${config.targetBranch}`,
      targetBranch: config.targetBranch,
      repoOwner: config.owner,
      repoName: config.name,
      force: config.force ?? false,
    })),
    getBranchHead: vi.fn(async (config: { branch: string }) =>
      remote.has(config.branch) ? `sha-${config.branch}` : null
    ),
    findOpenPullRequest: vi.fn(async () => options.openPr ?? null),
    getPullRequest: vi.fn(async (config: { owner: string; name: string; number: number }) =>
      snapshotFor(config.number, options.prLifecycle ?? "open")
    ),
    getPullRequestMergeState: vi.fn(async () => ({
      mergeableState: options.mergeableState === undefined ? "clean" : options.mergeableState,
    })),
    commentOnPullRequest: vi.fn(async () => undefined),
    closePullRequest: vi.fn(async (config: { number: number }) =>
      snapshotFor(config.number, "closed")
    ),
    mergePullRequest: vi.fn(async (config: { number: number }) =>
      snapshotFor(config.number, "merged")
    ),
    createPullRequest: vi.fn<SourceControlProvider["createPullRequest"]>(async (_auth, config) => ({
      id: 42,
      webUrl: `https://github.com/${config.repository.fullName}/pull/42`,
      apiUrl: `https://api.github.com/repos/${config.repository.fullName}/pulls/42`,
      lifecycleState: "open",
      isDraft: config.draft ?? false,
      sourceBranch: config.sourceBranch,
      targetBranch: config.targetBranch,
    })),
  };
  const artifacts: ArtifactRow[] = [];
  const artifactRepository = {
    listArtifacts: () => [...artifacts],
    createArtifact: (data: CreateArtifactData) => {
      artifacts.push({
        id: data.id,
        type: data.type,
        url: data.url,
        metadata: data.metadata,
        created_at: data.createdAt,
        updated_at: data.createdAt,
      });
    },
  } as unknown as ArtifactRepository;
  const log: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => log,
  };
  let idCounter = 0;
  const deps: PullRequestServiceDeps = {
    repository: {
      getSession: () => session,
      getSessionRepositories: () =>
        buildSessionRepositories({ repoOwner: "acme", repoName: "web" }, repositoryRows),
      updateSessionBranch: (_sessionId, branchName) => {
        session.branch_name = branchName;
      },
      updateSessionRepositoryBranch: (repoOwner, repoName, branchName) => {
        const row = repositoryRows.find(
          (r) => r.repo_owner === repoOwner && r.repo_name === repoName
        );
        if (row) row.branch_name = branchName;
      },
    },
    artifactRepository,
    claims: new PullRequestCreationClaims(),
    sourceControlProvider: provider as unknown as SourceControlProvider,
    resolveCredentialScope: async () => ({ kind: "repositories", repositoryIds: [123] }),
    resolveScmSettings: async () => ({}),
    log,
    generateId: () => `id-${++idCounter}`,
    pushBranchToRemote: vi.fn<PullRequestServiceDeps["pushBranchToRemote"]>(async () => ({
      success: true,
    })),
    messenger: { broadcast: vi.fn(), sendToSandbox: async () => {} },
    appName: "Open-Inspect",
    sessionPullRequests: { upsert: vi.fn(async () => ({ applied: true })) },
    pitPolicy,
  };
  return {
    deps,
    provider,
    artifacts,
    createPullRequest: (input: CreatePullRequestInput = createPitInput()) =>
      new SessionPullRequestService(deps).createPullRequest(input),
  };
}
