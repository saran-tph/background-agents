import { escapeMrkdwnText } from "./mrkdwn";
import { sanitiseFailureReason } from "./failure-redaction";

export type FailureSource =
  "slack-bot" | "control-plane" | "sandbox" | "harness" | "janitor" | "portal";
export type FailureStatus = "failed" | "blocked";

export interface FailureInput {
  source: FailureSource;
  httpStatus?: number;
  code?: string;
  message?: string;
  traceId?: string;
}

export interface FailureDescription {
  status: FailureStatus;
  headline: string;
  whatToDo: string;
  adminNote?: string;
}

const UNKNOWN: FailureDescription = {
  status: "failed",
  headline: "Something went wrong on my side.",
  whatToDo: "Share the trace id with an admin.",
};

function text(input: FailureInput): string {
  return `${input.code ?? ""} ${input.message ?? ""}`.toLowerCase();
}

export function describeFailure(input: FailureInput): FailureDescription {
  const haystack = text(input);
  const has = (...needles: string[]) => needles.some((needle) => haystack.includes(needle));
  if (has("pit runs only the")) {
    return {
      status: "failed",
      headline: "I could not start: this deployment only runs the Claude Agent harness.",
      whatToDo:
        "Open Settings > Integrations > Slack and set the agent harness to Claude Agent (admin), then mention me again in a new thread.",
    };
  }
  if (input.code === "target_team_missing_grant" || input.code === "repo_not_granted") {
    return {
      status: "blocked",
      headline: "I am not allowed to work on that repository.",
      whatToDo:
        "Grant the repository to your team (Teams page > Repositories) or pick another target.",
    };
  }
  if (input.code === "not_member") {
    return {
      status: "blocked",
      headline: "You are not a member of this channel's team.",
      whatToDo: "Ask a team admin to add you, or use a channel your team is bound to.",
    };
  }
  if (has("not bound to a team", "channel_not_bound")) {
    return {
      status: "blocked",
      headline: "This channel is not bound to a team.",
      whatToDo: "Bind it in the team's Channels tab.",
    };
  }
  if (input.code === "pit_base_not_allowed") {
    return {
      status: "blocked",
      headline: "That base branch is not allowed for this project.",
      whatToDo: "Use one of the allowed base branches or omit the base.",
    };
  }
  if (input.httpStatus === 503 && has("pit: missing", "pit_policy")) {
    return {
      status: "failed",
      headline: "Pit's policy is not loaded.",
      whatToDo: "Admin: set PIT_POLICY on the control plane and redeploy.",
    };
  }
  if (input.code?.startsWith("guard_") || has("safety rule", "guard refused", "guard_refusal")) {
    const guard = input.code ?? "guard";
    return {
      status: "blocked",
      headline: `A Pit safety rule stopped the work: ${guard}.`,
      whatToDo: "Details are in the portal Violations page; change the request or ask an admin.",
    };
  }
  if (
    has("spend cap", "daily cap", "rate limit", "rate_limit") ||
    input.httpStatus === 402 ||
    input.httpStatus === 429
  ) {
    return {
      status: "failed",
      headline: "The model provider limit was reached (spend cap or rate limit).",
      whatToDo: "Wait for the reset or raise the cap on the key; I will not retry automatically.",
    };
  }
  if (input.httpStatus === 401 || (input.httpStatus === 403 && has("provider", "api key"))) {
    return {
      status: "failed",
      headline: "The model provider rejected the key.",
      whatToDo: "Admin: check the provider key in Settings > Model Providers.",
    };
  }
  if (has("sandbox") && has("boot", "timed out", "timeout", "did not start", "spawn")) {
    return {
      status: "failed",
      headline: "The sandbox did not start.",
      whatToDo:
        "Try again in a minute; if it repeats, an admin should check Modal and the control plane logs (trace id).",
    };
  }
  if (has("inactivity", "budget", "kill switch", "kill-switch", "timed out")) {
    return {
      status: "blocked",
      headline: "The run was stopped by Pit.",
      whatToDo: "Mention me again in this thread to resume with a new session.",
    };
  }
  return UNKNOWN;
}

export function formatFailureMessage(
  failure: FailureDescription,
  options: { traceId?: string; reason?: string; secretValues?: readonly string[] } = {}
): string {
  const lines = [`:x: *${escapeMrkdwnText(failure.headline)}*`, escapeMrkdwnText(failure.whatToDo)];
  const reason = sanitiseFailureReason(options.reason, options.secretValues ?? []);
  if (reason && failure.headline === UNKNOWN.headline) lines.push(`Reason: ${reason}`);
  if (options.traceId) lines.push(`trace id \`${escapeMrkdwnText(options.traceId)}\``);
  return lines.join("\n");
}

export interface FailureThrottle {
  allow(key: string): boolean;
}

const MAX_THROTTLE_KEYS = 500;

export function createFailureThrottle(
  windowMs = 60_000,
  now: () => number = Date.now
): FailureThrottle {
  const last = new Map<string, number>();
  return {
    allow(key) {
      const current = now();
      const previous = last.get(key);
      if (previous !== undefined && current - previous < windowMs) return false;
      last.delete(key);
      last.set(key, current);
      while (last.size > MAX_THROTTLE_KEYS) {
        const oldest = last.keys().next().value;
        if (oldest === undefined) break;
        last.delete(oldest);
      }
      return true;
    },
  };
}
