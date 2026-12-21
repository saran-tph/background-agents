import { StatusReactionOverridesSchema } from "@open-inspect/shared/slack";
import { z } from "zod";

const optionalStatusReactions = z
  .unknown()
  .optional()
  .transform((value) => {
    const parsed = StatusReactionOverridesSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  });

const optionalPullRequestState = z
  .unknown()
  .optional()
  .transform((value) => (value === "open" || value === "unknown" ? value : undefined));

const optionalPreviewUrl = z
  .unknown()
  .optional()
  .transform((value) =>
    typeof value === "string" && value.length > 0 && value.length <= 300 ? value : undefined
  );

export const slackCallbackContextSchema = z.looseObject({
  source: z.literal("slack"),
  channel: z.string(),
  threadTs: z.string(),
  repoFullName: z.string(),
  model: z.string(),
  reasoningEffort: z.string().optional(),
  reactionMessageTs: z.string().optional(),
  automationId: z.string().optional(),
  statusReactions: optionalStatusReactions,
  pullRequestState: optionalPullRequestState,
  previewUrl: optionalPreviewUrl,
});
