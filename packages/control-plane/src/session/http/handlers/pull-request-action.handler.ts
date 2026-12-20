import { z } from "zod";
import type { Logger } from "../../../logger";
import { PullRequestActionService, type PrActionResult } from "../../pull-request-actions";

const closeRequestSchema = z.object({
  pr: z.string().min(1),
  comment: z.string().optional(),
});

const mergeRequestSchema = z.object({
  pr: z.string().min(1),
  method: z.enum(["merge", "squash", "rebase"]).optional(),
});

export type PullRequestActionBuild = PullRequestActionService | { status: number; error: string };

export class PullRequestActionHandler {
  constructor(private readonly build: (log: Logger) => Promise<PullRequestActionBuild>) {}

  async closePr(request: Request, log: Logger): Promise<Response> {
    const parsed = closeRequestSchema.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: "Invalid request body" }, { status: 400 });
    const built = await this.build(log);
    if (!(built instanceof PullRequestActionService)) {
      return Response.json({ error: built.error }, { status: built.status });
    }
    return toResponse(await built.closePullRequest(parsed.data));
  }

  async mergePr(request: Request, log: Logger): Promise<Response> {
    const parsed = mergeRequestSchema.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: "Invalid request body" }, { status: 400 });
    const built = await this.build(log);
    if (!(built instanceof PullRequestActionService)) {
      return Response.json({ error: built.error }, { status: built.status });
    }
    return toResponse(await built.mergePullRequest(parsed.data));
  }
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

function toResponse(result: PrActionResult): Response {
  if (result.kind === "error") {
    return Response.json({ error: result.error }, { status: result.status });
  }
  return Response.json({
    prNumber: result.prNumber,
    prUrl: result.prUrl,
    repo: result.repo,
    state: result.state,
    alreadyDone: result.alreadyDone,
    commented: result.commented,
    message: result.message,
  });
}
