import type { SqlDatabase } from "../db/sql-database";
import type { SessionSkillManifestInput } from "../session/skill-resolution";
import type { Pinned } from "../session/pinned";
import { parsePitPolicy } from "./policy";

export const PIT_HARNESS = "claude";
export const DEFAULT_REQUIRED_SKILLS: readonly string[] = ["13-mode", "pit-agent"];

export interface PitEnforcementEnv {
  PIT_POLICY?: string;
  PIT_REQUIRED_SKILLS?: string;
  PIT_ALLOW_NO_POLICY?: string;
  SANDBOX_PROVIDER?: string;
}

const PIT_SANDBOX_PROVIDERS: readonly string[] = ["modal", "modal-vm"];

export type PitPolicyState = "ok" | "missing" | "invalid" | "unsafe-off";

function isSet(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== "";
}

function allowNoPolicy(env: PitEnforcementEnv): boolean {
  const fromProcess = typeof process === "undefined" ? undefined : process.env?.PIT_ALLOW_NO_POLICY;
  return (env.PIT_ALLOW_NO_POLICY ?? fromProcess) === "1";
}

export function pitPolicyState(env: PitEnforcementEnv): PitPolicyState {
  if (!isSet(env.PIT_POLICY)) return allowNoPolicy(env) ? "unsafe-off" : "missing";
  try {
    parsePitPolicy(env.PIT_POLICY);
    return "ok";
  } catch {
    return "invalid";
  }
}

export function pitPolicyRefusal(env: PitEnforcementEnv): string | null {
  const state = pitPolicyState(env);
  if (state === "missing") {
    return "Refused: PIT_POLICY is not set, so Pit guards are off. Set it (pnpm --filter @pit/guards run policy) or, for local engine tests only, PIT_ALLOW_NO_POLICY=1 (unsafe)";
  }
  if (state === "invalid") return "Refused: PIT_POLICY is not valid policy JSON";
  return null;
}

export function requiredSkillNames(env: PitEnforcementEnv): string[] {
  const listed = isSet(env.PIT_REQUIRED_SKILLS)
    ? env.PIT_REQUIRED_SKILLS.split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "")
    : [];
  if (listed.length > 0) return listed;
  return pitPolicyState(env) === "unsafe-off" ? [] : [...DEFAULT_REQUIRED_SKILLS];
}

export interface EffectiveSkill {
  id: string;
  name: string;
  enabled: boolean;
  global: boolean;
}

interface EffectiveSkillRow {
  id: string;
  name: string;
  enabled: number;
  is_global: number;
}

export async function loadEffectiveSkills(
  db: SqlDatabase,
  managedSkills: Pinned<SessionSkillManifestInput>
): Promise<EffectiveSkill[]> {
  const ids =
    managedSkills.kind === "resolved"
      ? managedSkills.value.skills.map((skill) => skill.skillId)
      : (
          await db
            .prepare("SELECT skill_id FROM session_skill_revisions WHERE session_id = ?")
            .bind(managedSkills.parentSessionId)
            .all<{ skill_id: string }>()
        ).results.map((row) => row.skill_id);
  if (ids.length === 0) return [];
  const rows = await db
    .prepare(
      `SELECT s.id, s.name, s.enabled,
              EXISTS (SELECT 1 FROM skill_assignments a
                      WHERE a.skill_id = s.id AND a.scope_type = 'global') AS is_global
       FROM skills s
       WHERE s.deleted_at IS NULL AND s.id IN (${ids.map(() => "?").join(", ")})`
    )
    .bind(...ids)
    .all<EffectiveSkillRow>();
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    global: row.is_global === 1,
  }));
}

export async function checkPitSession(
  env: PitEnforcementEnv,
  session: { harness: string },
  loadSkills: () => Promise<readonly EffectiveSkill[]>
): Promise<string | null> {
  const policyRefusal = pitPolicyRefusal(env);
  if (policyRefusal) return policyRefusal;
  if (pitPolicyState(env) === "unsafe-off" && !isSet(env.PIT_REQUIRED_SKILLS)) return null;
  const provider = env.SANDBOX_PROVIDER?.trim().toLowerCase() || "modal";
  if (!PIT_SANDBOX_PROVIDERS.includes(provider)) {
    return `Session refused: Pit runs only on Modal sandboxes, not SANDBOX_PROVIDER=${provider} (the PIT_ env filter and the sandbox guards ship in the Modal launcher only)`;
  }
  if (session.harness !== PIT_HARNESS) {
    return `Session refused: Pit runs only the ${PIT_HARNESS} harness, not ${session.harness}`;
  }
  const effective = await loadSkills();
  const required = requiredSkillNames(env);
  const missing = required.filter(
    (name) => !effective.some((skill) => skill.name === name && skill.enabled && skill.global)
  );
  if (missing.length > 0) {
    return `Session refused: required skill(s) not enabled and globally assigned for this session: ${missing.join(", ")} (Pit requires ${required.join(", ")})`;
  }
  return null;
}
