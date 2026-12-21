import { describe, expect, it } from "vitest";
import { FEATURE_FLAG_TOOLS } from "./feature-flag-tools";
import { fakeToolClient } from "./fake-tool-client.test-support";

const flagList = {
  flags: [
    {
      key: "merge_enabled",
      label: "Pull request merging",
      description: "Lets the agent merge pull requests.",
      risk: "high",
      envVar: "PIT_MERGE_ENABLED",
      consumer: "control-plane pull request actions",
      enabled: false,
      source: "env-default",
      changedBy: null,
      changedAt: null,
      note: null,
    },
    {
      key: "reply_rewrite",
      label: "Slack reply rewrite",
      description: "Reserved.",
      risk: "standard",
      envVar: "PIT_REPLY_REWRITE_ENABLED",
      consumer: "slack-bot (not shipped)",
      enabled: false,
      source: "env-default",
      changedBy: null,
      changedAt: null,
      note: null,
    },
  ],
};

function tool(name: string) {
  const found = FEATURE_FLAG_TOOLS.find((entry) => entry.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe("feature flag tools", () => {
  it("lists flags under the read scope without writing", async () => {
    const { client, get } = fakeToolClient({ get: () => flagList });
    const result = await tool("list_feature_flags").run(client, {});

    expect(get).toHaveBeenCalledWith("/feature-flags");
    expect(result).toEqual(flagList);
    expect(tool("list_feature_flags").scopes).toEqual(["feature_flags.read"]);
    expect(tool("list_feature_flags").readOnly).toBe(true);
  });

  it("lists a flag whose engine settings cannot be read as fail-closed", async () => {
    const degraded = {
      flags: [{ ...flagList.flags[0], enabled: false, source: "fail-closed" }],
    };
    const { client } = fakeToolClient({ get: () => degraded });
    expect(await tool("list_feature_flags").run(client, {})).toEqual(degraded);
  });

  it("answers a high-risk change with a preview and does not write it", async () => {
    const { client, put } = fakeToolClient({ get: () => flagList });
    const result = await tool("set_feature_flag").run(client, {
      key: "merge_enabled",
      enabled: true,
    });

    expect(put).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: "confirmation_required",
      preview: { key: "merge_enabled", current: false, requested: true, risk: "high" },
    });
  });

  it("applies a high-risk change once confirm repeats the key", async () => {
    const saved = { flag: { ...flagList.flags[0], enabled: true, source: "override" } };
    const { client, put } = fakeToolClient({ get: () => flagList, put: () => saved });
    const result = await tool("set_feature_flag").run(client, {
      key: "merge_enabled",
      enabled: true,
      confirm: "merge_enabled",
      note: "owner approved",
    });

    expect(put).toHaveBeenCalledWith("/feature-flags/merge_enabled", {
      enabled: true,
      confirm: "merge_enabled",
      note: "owner approved",
    });
    expect(result).toEqual(saved);
  });

  it("applies a standard-risk change without confirm", async () => {
    const saved = { flag: { ...flagList.flags[1], enabled: true, source: "override" } };
    const { client, put } = fakeToolClient({ get: () => flagList, put: () => saved });
    const result = await tool("set_feature_flag").run(client, {
      key: "reply_rewrite",
      enabled: true,
    });

    expect(put).toHaveBeenCalledWith("/feature-flags/reply_rewrite", {
      enabled: true,
      confirm: undefined,
      note: undefined,
    });
    expect(result).toEqual(saved);
  });

  it("previews again when confirm does not match the key", async () => {
    const { client, put } = fakeToolClient({ get: () => flagList });
    const result = await tool("set_feature_flag").run(client, {
      key: "merge_enabled",
      enabled: true,
      confirm: "yes",
    });

    expect(put).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "confirmation_required" });
  });

  it("takes the manage scope and states that it is not in the hand-off preset", () => {
    const set = tool("set_feature_flag");
    expect(set.scopes).toEqual(["feature_flags.manage"]);
    expect(set.readOnly).toBe(false);
    expect(set.description).toContain("not in the Hand off work consent preset");
  });
});
