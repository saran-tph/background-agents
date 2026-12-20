import { sanitiseFailureReason, secretValuesFromEnv } from "@open-inspect/shared/slack";

const MAX_CONTROL_PLANE_TEXT_CHARS = 1000;

export function envSecretValues(env: object): string[] {
  return secretValuesFromEnv(env as Record<string, unknown>);
}

export function controlPlaneText(text: string, secretValues: readonly string[] = []): string {
  return sanitiseFailureReason(text, secretValues, MAX_CONTROL_PLANE_TEXT_CHARS) ?? "";
}
