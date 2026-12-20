import { redactFailureText, secretValuesFromEnv } from "@open-inspect/shared/slack";
import type { Env } from "../../types";

export function redactSpawnFailure(reason: string, env: Env): string {
  return redactFailureText(reason, secretValuesFromEnv({ ...env }));
}
