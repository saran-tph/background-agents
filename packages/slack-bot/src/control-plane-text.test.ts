import { describe, expect, it } from "vitest";
import { controlPlaneText } from "./control-plane-text";
import { formatHarnessModelRefusal, formatUnconnectedModelLaunchRefusal } from "./messages/blocks";

const TOKEN = ["sk-or-v1", "abcdefghijklmnopqrstuvwx"].join("-");
const ENV_SECRET = "bare-env-secret-value-4455";

describe("controlPlaneText", () => {
  it("redacts token shapes and env secret values, then escapes mrkdwn", () => {
    const out = controlPlaneText(`key ${TOKEN} and ${ENV_SECRET} <!channel>`, [ENV_SECRET]);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(ENV_SECRET);
    expect(out).not.toContain("<!channel>");
    expect(out).toContain("[redacted]");
  });
});

describe("control-plane refusal messages", () => {
  it("redacts a token-shaped value in an unconnected-model refusal", () => {
    const out = formatUnconnectedModelLaunchRefusal(`Provider key ${TOKEN} is missing.`, "request");
    expect(out).not.toContain(TOKEN);
  });

  it("redacts an env secret value in an unconnected-model refusal", () => {
    const out = formatUnconnectedModelLaunchRefusal(`Set ${ENV_SECRET} first.`, "app-home", [
      ENV_SECRET,
    ]);
    expect(out).not.toContain(ENV_SECRET);
  });

  it("redacts a token-shaped value in a harness model refusal", () => {
    const out = formatHarnessModelRefusal(`Thread key ${TOKEN} cannot run this model.`, [
      ENV_SECRET,
    ]);
    expect(out).not.toContain(TOKEN);
  });
});
