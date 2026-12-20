import { describe, expect, it } from "vitest";
import { HarnessAdmissionError } from "../harness-admission";
import { healthResponse } from "../routes/health";
import { initializeSession, type SessionInitInput } from "../session/initialize";
import type { Env } from "../types";
import type { SqlDatabase } from "../db/sql-database";
import type { Pinned } from "../session/pinned";
import type { SessionSkillManifestInput } from "../session/skill-resolution";
import {
  checkPitSession,
  loadEffectiveSkills,
  pitPolicyRefusal,
  pitPolicyState,
  requiredSkillNames,
} from "./enforcement";

const policy = JSON.stringify({ repos: {} });
const unsafe = { PIT_ALLOW_NO_POLICY: "1" };
const closed = { PIT_ALLOW_NO_POLICY: "" };

describe("pitPolicyState", () => {
  it("fails closed on unset, blank and unparsable policy", () => {
    expect(pitPolicyState(closed)).toBe("missing");
    expect(pitPolicyState({ ...closed, PIT_POLICY: "  " })).toBe("missing");
    expect(pitPolicyState({ PIT_POLICY: "{nope" })).toBe("invalid");
    expect(pitPolicyState({ PIT_POLICY: "{}" })).toBe("invalid");
    expect(pitPolicyRefusal(closed)).toMatch(/PIT_POLICY is not set/);
    expect(pitPolicyRefusal({ PIT_POLICY: "{nope" })).toMatch(/not valid/);
  });
  it("accepts a valid policy", () => {
    expect(pitPolicyState({ PIT_POLICY: policy })).toBe("ok");
    expect(pitPolicyRefusal({ PIT_POLICY: policy })).toBeNull();
  });
  it("PIT_ALLOW_NO_POLICY=1 is the only escape, and only when the policy is unset", () => {
    expect(pitPolicyState(unsafe)).toBe("unsafe-off");
    expect(pitPolicyState({ PIT_ALLOW_NO_POLICY: "true" })).toBe("missing");
    expect(pitPolicyState({ ...unsafe, PIT_POLICY: "{nope" })).toBe("invalid");
  });
});

describe("requiredSkillNames", () => {
  it("is empty only under the unsafe escape", () => {
    expect(requiredSkillNames(unsafe)).toEqual([]);
  });
  it("defaults to 13-mode and pit-agent", () => {
    expect(requiredSkillNames({ PIT_POLICY: policy })).toEqual(["13-mode", "pit-agent"]);
    expect(requiredSkillNames(closed)).toEqual(["13-mode", "pit-agent"]);
  });
  it("treats a list with no names as unset, as the sandbox does", () => {
    expect(requiredSkillNames({ PIT_POLICY: policy, PIT_REQUIRED_SKILLS: " , ," })).toEqual([
      "13-mode",
      "pit-agent",
    ]);
  });
  it("takes an explicit list over the default", () => {
    expect(requiredSkillNames({ PIT_POLICY: policy, PIT_REQUIRED_SKILLS: " a, b ,," })).toEqual([
      "a",
      "b",
    ]);
  });
});

interface CatalogSkill {
  id: string;
  name: string;
  enabled?: boolean;
  global?: boolean;
}

function fakeCatalog(skills: CatalogSkill[], parentManifests: Record<string, string[]> = {}) {
  const reads: string[] = [];
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const stmt = {
        bind(...bound: unknown[]) {
          values = bound;
          return stmt;
        },
        async all() {
          reads.push(sql);
          if (sql.includes("session_skill_revisions")) {
            const ids = parentManifests[values[0] as string] ?? [];
            return { results: ids.map((skill_id) => ({ skill_id })) };
          }
          return {
            results: skills
              .filter((skill) => values.includes(skill.id))
              .map((skill) => ({
                id: skill.id,
                name: skill.name,
                enabled: skill.enabled === false ? 0 : 1,
                is_global: skill.global === false ? 0 : 1,
              })),
          };
        },
      };
      return stmt;
    },
  };
  return { db: db as unknown as SqlDatabase, reads };
}

const resolved = (ids: string[]) =>
  ({
    kind: "resolved",
    value: { skills: ids.map((skillId) => ({ skillId })) },
  }) as unknown as Pinned<SessionSkillManifestInput>;
const inherited = (parentSessionId: string) =>
  ({ kind: "inherited", parentSessionId }) as Pinned<SessionSkillManifestInput>;

const globalPair: CatalogSkill[] = [
  { id: "s-13", name: "13-mode" },
  { id: "s-pit", name: "pit-agent" },
];

describe("checkPitSession", () => {
  const env = { PIT_POLICY: policy };
  const never = async () => {
    throw new Error("skills must not be loaded");
  };
  const admit = (
    skills: CatalogSkill[],
    pin: Pinned<SessionSkillManifestInput>,
    parents: Record<string, string[]> = {},
    harness = "claude"
  ) => {
    const { db } = fakeCatalog(skills, parents);
    return checkPitSession(env, { harness }, () => loadEffectiveSkills(db, pin));
  };

  it("is a no-op only under the unsafe escape", async () => {
    expect(await checkPitSession(unsafe, { harness: "opencode" }, never)).toBeNull();
  });
  it("refuses every session when the policy is unset or invalid", async () => {
    expect(await checkPitSession(closed, { harness: "claude" }, never)).toMatch(/PIT_POLICY/);
    expect(await checkPitSession({ PIT_POLICY: "{nope" }, { harness: "claude" }, never)).toMatch(
      /PIT_POLICY/
    );
  });
  it.each(["vercel", "e2b", "daytona", "ec2", "boat", "docker", " Vercel "])(
    "refuses sandbox provider %s when a policy is set, before reading the catalog",
    async (SANDBOX_PROVIDER) => {
      const refusal = await checkPitSession(
        { ...env, SANDBOX_PROVIDER },
        { harness: "claude" },
        never
      );
      expect(refusal).toMatch(/only on Modal/);
    }
  );
  it.each([undefined, "", "modal", "MODAL", "modal-vm"])(
    "admits sandbox provider %j",
    async (SANDBOX_PROVIDER) => {
      const { db } = fakeCatalog(globalPair);
      expect(
        await checkPitSession({ ...env, SANDBOX_PROVIDER }, { harness: "claude" }, () =>
          loadEffectiveSkills(db, resolved(["s-13", "s-pit"]))
        )
      ).toBeNull();
    }
  );
  it("admits the claude harness carrying the enabled global skills", async () => {
    expect(
      await admit([...globalPair, { id: "x", name: "x" }], resolved(["s-13", "s-pit", "x"]))
    ).toBeNull();
  });
  it("refuses any other harness before reading the catalog", async () => {
    expect(await checkPitSession(env, { harness: "opencode" }, never)).toMatch(
      /only the claude harness/
    );
    expect(await checkPitSession(env, { harness: "codex" }, never)).toMatch(/codex/);
  });
  it("refuses a session missing a required skill, naming it", async () => {
    expect(await admit(globalPair, resolved(["s-13"]))).toMatch(/pit-agent/);
    expect(await admit(globalPair, resolved([]))).toMatch(/13-mode, pit-agent/);
  });
  it("refuses an inherited pin whose parent manifest lacks 13-mode", async () => {
    const parents = { parent: ["s-pit"] };
    expect(await admit(globalPair, inherited("parent"), parents)).toMatch(/13-mode/);
    expect(await admit(globalPair, inherited("unknown"), parents)).toMatch(/13-mode, pit-agent/);
  });
  it("admits an inherited pin whose parent manifest carries the global skills", async () => {
    const parents = { parent: ["s-13", "s-pit"] };
    expect(await admit(globalPair, inherited("parent"), parents)).toBeNull();
  });
  it("refuses a repository-scoped skill named 13-mode", async () => {
    const skills = [{ id: "s-13", name: "13-mode", global: false }, globalPair[1]];
    expect(await admit(skills, resolved(["s-13", "s-pit"]))).toMatch(/13-mode/);
  });
  it("refuses a disabled skill named 13-mode, resolved or inherited", async () => {
    const skills = [{ id: "s-13", name: "13-mode", enabled: false }, globalPair[1]];
    expect(await admit(skills, resolved(["s-13", "s-pit"]))).toMatch(/13-mode/);
    expect(await admit(skills, inherited("p"), { p: ["s-13", "s-pit"] })).toMatch(/13-mode/);
  });
  it("refuses a deleted skill still named in the pin", async () => {
    expect(await admit([globalPair[1]], resolved(["s-13", "s-pit"]))).toMatch(/13-mode/);
  });
});

describe("initializeSession refuses before any write", () => {
  const input = (harness: string, managedSkills: Pinned<SessionSkillManifestInput>) =>
    ({ harness, managedSkills }) as unknown as SessionInitInput;
  const run = (env: object, i: SessionInitInput, skills: CatalogSkill[] = globalPair) =>
    initializeSession(env as Env, i, { db: fakeCatalog(skills).db } as never);

  it("without the required skills", async () => {
    const err = await run({ PIT_POLICY: policy }, input("claude", resolved(["s-13"]))).catch(
      (e) => e
    );
    expect(err).toBeInstanceOf(HarnessAdmissionError);
    expect(err.message).toMatch(/pit-agent/);
  });
  it("on a non-claude harness", async () => {
    await expect(
      run({ PIT_POLICY: policy }, input("opencode", resolved(["s-13", "s-pit"])))
    ).rejects.toBeInstanceOf(HarnessAdmissionError);
  });
  it("on an inherited pin without 13-mode", async () => {
    const err = await run({ PIT_POLICY: policy }, input("claude", inherited("nobody"))).catch(
      (e) => e
    );
    expect(err).toBeInstanceOf(HarnessAdmissionError);
    expect(err.message).toMatch(/13-mode/);
  });
  it("on a repository-scoped skill named 13-mode", async () => {
    const skills = [{ id: "s-13", name: "13-mode", global: false }, globalPair[1]];
    const err = await run(
      { PIT_POLICY: policy },
      input("claude", resolved(["s-13", "s-pit"])),
      skills
    ).catch((e) => e);
    expect(err).toBeInstanceOf(HarnessAdmissionError);
  });
  it("for a GitHub-bot review session, which takes the same path as any session", async () => {
    const review = {
      ...input("claude", inherited("nobody")),
      githubReview: true,
      spawnSource: "github-bot",
    } as SessionInitInput;
    const err = await run({ PIT_POLICY: policy }, review).catch((e) => e);
    expect(err).toBeInstanceOf(HarnessAdmissionError);
    expect(err.message).toMatch(/13-mode/);
  });
  it("when PIT_POLICY is unset", async () => {
    const err = await run(closed, input("claude", resolved(["s-13", "s-pit"]))).catch((e) => e);
    expect(err).toBeInstanceOf(HarnessAdmissionError);
    expect(err.message).toMatch(/PIT_POLICY is not set/);
  });
});

describe("GET /health", () => {
  const get = async (env: object) => healthResponse(env as Env);
  it("reports the policy state and goes 503 when it is missing or invalid", async () => {
    const bad = await get(closed);
    expect(bad.status).toBe(503);
    expect(await bad.json()).toMatchObject({ status: "unhealthy", pit: "missing" });
    expect((await get({ PIT_POLICY: "{nope" })).status).toBe(503);
  });
  it("is healthy with a valid policy or the unsafe escape", async () => {
    const ok = await get({ PIT_POLICY: policy });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "healthy", pit: "ok" });
    expect(await (await get(unsafe)).json()).toMatchObject({ pit: "unsafe-off" });
  });
});

describe("initializeSession refuses a requested base that is not allowed, before any write", () => {
  const basePolicy = JSON.stringify({
    repos: {
      "acme/web": {
        baseBranch: "feature/base",
        allowedBaseBranches: ["feature/base", "develop"],
        neverTargetBranches: ["master", "main", "production"],
        protectedBranches: ["main"],
      },
    },
  });
  const input = (branch: string) =>
    ({
      harness: "claude",
      repoOwner: "acme",
      repoName: "web",
      repoId: 1,
      branch,
      defaultBranch: "master",
      participantCanonicalUserId: "u-1",
      managedSkills: resolved(["s-13", "s-pit"]),
    }) as unknown as SessionInitInput;
  it("with the allowed list in a pit_base_not_allowed admission error", async () => {
    const err = await initializeSession(
      { PIT_POLICY: basePolicy } as unknown as Env,
      input("release-1.0"),
      { db: fakeCatalog(globalPair).db } as never
    ).catch((e) => e);
    expect(err).toBeInstanceOf(HarnessAdmissionError);
    expect(err.status).toBe(400);
    expect(err.code).toBe("pit_base_not_allowed");
    expect(err.message).toContain("feature/base, develop");
  });
});
