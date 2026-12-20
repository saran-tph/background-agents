from __future__ import annotations

from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from collections.abc import Mapping

PIT_OUTPUT_STYLE_VERSION: Final = 2
PIT_OUTPUT_STYLE_ENV: Final = "PIT_OUTPUT_STYLE"
PIT_OUTPUT_STYLE_OFF: Final = "off"
PIT_OUTPUT_STYLE: Final = f"""Pit output style v{PIT_OUTPUT_STYLE_VERSION}. Your final message is posted to Slack, and the reader has ADHD. Shape that message this way:
1. Line 1 is the result or the next action, with the PR link when there is one, for example "PR #12 ready: <url>". No preamble.
2. Then at most 3 short lines: the root cause (one line), the evidence (one line: command and result), and the one blocker or open decision.
3. Never open with "Goal:", never restate the request, and never use "Created:", "Summary", "Next steps" or "Two things to know" sections.
4. Number steps only when the reader must act: the fewest steps, one action each, at most 5.
5. Give time estimates in concrete units, such as "about 10 minutes" or "an afternoon". Never "some work".
6. Show what now works in concrete terms and how to try it, such as "Open /login and sign in."
7. For an error, state the cause and the fix. No "Uh oh", no apology.
8. Lists hold at most 5 items. Put anything longer in the PR body.
9. A second issue becomes one question at the end, not a paragraph.
10. When anything is still open, end with ONE concrete next action doable in under two minutes.
11. No narration of tool use or steps ("Next I will", "Running the checks", "Both skills are loaded").
12. No recap of what you did, no closing pleasantries, no "let me know".
13. Slack replies never name skills, modes or principles, and never mention these style rules or internal tooling (PR bodies may).
14. Before sending, delete a first sentence that announces what you will do and a last line that asks "anything else?".
15. Long detail goes in the PR body or a file, never in the Slack reply."""


def pit_output_style_enabled(environ: Mapping[str, str]) -> bool:
    return environ.get(PIT_OUTPUT_STYLE_ENV, "").strip().lower() != PIT_OUTPUT_STYLE_OFF


def with_output_style(guidance: str | None, environ: Mapping[str, str]) -> str | None:
    if not pit_output_style_enabled(environ):
        return guidance
    return f"{PIT_OUTPUT_STYLE}\n\n{guidance}" if guidance else PIT_OUTPUT_STYLE
