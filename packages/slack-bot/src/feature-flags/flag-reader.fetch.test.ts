import { describe, expect, it, vi } from "vitest";
import type { ControlPlaneEnv } from "../internal-auth";

const mocks = vi.hoisted(() => ({ signedControlPlaneFetch: vi.fn() }));

vi.mock("../internal-auth", () => ({
  signedControlPlaneFetch: mocks.signedControlPlaneFetch,
}));

import { fetchFeatureFlags, getFlag } from "./flag-reader";

const ENV = {} as ControlPlaneEnv;

describe("slack-bot feature flag fetch", () => {
  it("answers null and false for every flag when the control plane is unreachable", async () => {
    mocks.signedControlPlaneFetch.mockRejectedValue(new Error("network down"));

    expect(await fetchFeatureFlags(ENV)).toBeNull();
    expect(await getFlag(ENV, "reply_rewrite")).toBe(false);
  });

  it("answers null when the control plane refuses or returns a malformed body", async () => {
    mocks.signedControlPlaneFetch.mockResolvedValueOnce(new Response("nope", { status: 403 }));
    expect(await fetchFeatureFlags(ENV)).toBeNull();

    mocks.signedControlPlaneFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ flags: { merge_enabled: "yes" } }), { status: 200 })
    );
    expect(await fetchFeatureFlags(ENV)).toBeNull();
  });
});
