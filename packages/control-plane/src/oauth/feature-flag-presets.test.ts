import { describe, expect, it } from "vitest";
import {
  isPersonalAccessTokenReadOnlyPermission,
  PERSONAL_ACCESS_TOKEN_GRANTABLE_PERMISSIONS,
  PERSONAL_ACCESS_TOKEN_HAND_OFF_PERMISSIONS,
} from "@open-inspect/shared/types/personal-access-tokens";
import { TOOL_READ_SCOPES } from "../mcp-tools/permissions";
import { readOnlyScopes } from "./server";

const OPEN = {
  enabled: true,
  mcpEnabled: true,
  oauthEnabled: true,
  maxLifetimeDays: null,
  allowedPermissions: null,
};

describe("feature flag permissions in consent presets", () => {
  it("never puts feature_flags.manage in the sign-in read scopes or the read-only choice", () => {
    expect(TOOL_READ_SCOPES).toContain("feature_flags.read");
    expect(TOOL_READ_SCOPES).not.toContain("feature_flags.manage");
    expect(readOnlyScopes(OPEN)).toContain("feature_flags.read");
    expect(readOnlyScopes(OPEN)).not.toContain("feature_flags.manage");
    const readOnlyChoice = PERSONAL_ACCESS_TOKEN_GRANTABLE_PERMISSIONS.filter(
      isPersonalAccessTokenReadOnlyPermission
    );
    expect(readOnlyChoice).not.toContain("feature_flags.manage");
  });

  it("keeps the Hand off work preset free of feature_flags.manage, and the TOOL_READ_SCOPES addition adds only a read", () => {
    expect(PERSONAL_ACCESS_TOKEN_HAND_OFF_PERMISSIONS).not.toContain("feature_flags.manage");
    expect(PERSONAL_ACCESS_TOKEN_HAND_OFF_PERMISSIONS).not.toContain("feature_flags.read");
    const handOff = new Set<string>([
      ...PERSONAL_ACCESS_TOKEN_GRANTABLE_PERMISSIONS.filter(
        isPersonalAccessTokenReadOnlyPermission
      ),
      ...PERSONAL_ACCESS_TOKEN_HAND_OFF_PERMISSIONS,
    ]);
    expect(handOff.has("feature_flags.manage")).toBe(false);
    const flagGrantsInHandOff = [...handOff].filter((permission) =>
      permission.startsWith("feature_flags.")
    );
    expect(flagGrantsInHandOff).toEqual(["feature_flags.read"]);
  });
});
