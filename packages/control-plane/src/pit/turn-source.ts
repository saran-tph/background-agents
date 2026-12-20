const SLACK_MEMBER_ID = /^slack:[A-Z0-9]+$/;
const WEB_USER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NOT_A_PERSON_ID = new Set(["anonymous", "web", "slack-bot", "github-bot", "linear-bot"]);

export function isHumanTurn(turn: { authorId: string; source: string | null }): boolean {
  if (turn.source === "slack") return SLACK_MEMBER_ID.test(turn.authorId);
  if (turn.source === "web")
    return WEB_USER_ID.test(turn.authorId) && !NOT_A_PERSON_ID.has(turn.authorId);
  return false;
}
