import {
  checkClassificationSettings,
  pinnedClassificationApiKeyId,
} from "@open-inspect/shared/classification";
import {
  extractProviderAndModel,
  getValidModelOrReplacement,
  isNoopProviderEnabled,
} from "@open-inspect/shared/models";
import { IntegrationSettingsStore } from "../db/integration-settings";
import { readProviderApiKey } from "../db/provider-api-keys";
import type { SqlDatabase } from "../db/sql-database";
import { getProviderConnections } from "../model-providers/connection-status";
import {
  ANTHROPIC_API_VERSION,
  ClassificationUpstreamError,
  classifierAnthropicBaseUrl,
  post,
} from "../classification/clients";
import type { Env } from "../types";

export const TEXT_COMPLETION_MAX_OUTPUT_CHARS = 4000;

export type TextCompletionErrorKind =
  "unavailable" | "unsupported_provider" | "timeout" | "failed" | "oversized";

export class TextCompletionError extends Error {
  constructor(
    message: string,
    readonly kind: TextCompletionErrorKind
  ) {
    super(message);
    this.name = "TextCompletionError";
  }
}

export interface TextCompletionRequest {
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs: number;
}

export type TextCompletion = (request: TextCompletionRequest) => Promise<string>;

export interface TextCompletionDeps {
  db: SqlDatabase;
  env: Pick<
    Env,
    | "PROVIDER_ACCOUNTS_ENCRYPTION_KEY"
    | "ENABLE_NOOP_PROVIDER"
    | "PIT_CLASSIFIER_ANTHROPIC_BASE_URL"
  >;
  fetchImpl?: typeof fetch;
}

const CLASSIFICATION_SETTINGS_INTEGRATION = "slack";

function textOf(body: unknown): string {
  if (typeof body !== "object" || body === null || !("content" in body)) {
    throw new TextCompletionError("Malformed provider response", "failed");
  }
  const blocks = body.content;
  if (!Array.isArray(blocks))
    throw new TextCompletionError("Malformed provider response", "failed");
  return blocks
    .map((block: unknown) =>
      typeof block === "object" &&
      block !== null &&
      "type" in block &&
      block.type === "text" &&
      "text" in block &&
      typeof block.text === "string"
        ? block.text
        : ""
    )
    .join("");
}

export function createTextCompletion(deps: TextCompletionDeps): TextCompletion {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  return async ({ system, user, maxTokens, timeoutMs }) => {
    let settings;
    let connections;
    try {
      [settings, connections] = await Promise.all([
        new IntegrationSettingsStore(deps.db).getGlobal(CLASSIFICATION_SETTINGS_INTEGRATION),
        getProviderConnections(deps.db, deps.env),
      ]);
    } catch {
      throw new TextCompletionError("Completion settings are unavailable", "unavailable");
    }
    const defaults = settings?.defaults;
    const issue = checkClassificationSettings(defaults, connections, {
      noopEnabled: isNoopProviderEnabled(deps.env),
    });
    if (issue) throw new TextCompletionError(issue.message, "unavailable");
    const model = getValidModelOrReplacement(defaults?.classificationModel);
    if (!model) throw new TextCompletionError("No completion model", "unavailable");
    const { provider, model: providerModel } = extractProviderAndModel(model);
    if (provider !== "anthropic") {
      throw new TextCompletionError(
        `Completion is not wired for ${provider}`,
        "unsupported_provider"
      );
    }
    const stored = await readProviderApiKey(
      deps.db,
      deps.env,
      "anthropic",
      pinnedClassificationApiKeyId("anthropic", defaults?.providerSelections)
    );
    const apiKey = stored?.fields["ANTHROPIC_API_KEY"];
    if (typeof apiKey !== "string" || apiKey === "") {
      throw new TextCompletionError("No Anthropic key for completion", "unavailable");
    }
    const baseUrl = classifierAnthropicBaseUrl(deps.env.PIT_CLASSIFIER_ANTHROPIC_BASE_URL);
    let body: unknown;
    try {
      body = await post(
        fetchImpl,
        `${baseUrl}/v1/messages`,
        { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_API_VERSION },
        {
          model: providerModel,
          max_tokens: maxTokens,
          temperature: 0,
          system,
          messages: [{ role: "user", content: user }],
        },
        "Anthropic",
        timeoutMs
      );
    } catch (error) {
      const timedOut = error instanceof ClassificationUpstreamError && error.kind === "timeout";
      throw new TextCompletionError("Completion request failed", timedOut ? "timeout" : "failed");
    }
    const text = textOf(body);
    if (text.length > TEXT_COMPLETION_MAX_OUTPUT_CHARS) {
      throw new TextCompletionError("Completion output is too large", "oversized");
    }
    return text;
  };
}
