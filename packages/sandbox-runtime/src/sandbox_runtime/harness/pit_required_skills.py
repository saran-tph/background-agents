from __future__ import annotations

from typing import TYPE_CHECKING, Final

from .base import HarnessStartError

if TYPE_CHECKING:
    from collections.abc import Mapping
    from pathlib import Path

REQUIRED_SKILLS_ENV: Final = "PIT_REQUIRED_SKILLS"
ALLOW_NO_POLICY_ENV: Final = "PIT_ALLOW_NO_POLICY"
DEFAULT_REQUIRED_SKILLS: Final = ("13-mode", "pit-agent")
PIT_HARNESS: Final = "claude"


def _names(environ: Mapping[str, str]) -> list[str]:
    listed = [n.strip() for n in environ.get(REQUIRED_SKILLS_ENV, "").split(",") if n.strip()]
    if listed:
        return listed
    return [] if environ.get(ALLOW_NO_POLICY_ENV) == "1" else list(DEFAULT_REQUIRED_SKILLS)


def required_skill_names(environ: Mapping[str, str]) -> list[str]:
    return _names(environ)


def require_claude_harness(harness_id: str, environ: Mapping[str, str]) -> None:
    if _names(environ) and harness_id != PIT_HARNESS:
        raise HarnessStartError(
            f"Pit runs only the {PIT_HARNESS} harness, not {harness_id}: refusing to start the session"
        )


def check_required_skills(config_dir: Path, environ: Mapping[str, str]) -> None:
    missing = [n for n in _names(environ) if not (config_dir / "skills" / n / "SKILL.md").is_file()]
    if missing:
        raise HarnessStartError(
            f"Pit required skill(s) missing from the sandbox skill set: {', '.join(missing)}. "
            "Refusing to start the session without them."
        )


def with_required_skills(guidance: str | None, environ: Mapping[str, str]) -> str | None:
    names = _names(environ)
    if not names:
        return guidance
    listed = ", ".join(f'"{n}"' for n in names)
    rule = (
        f"Pit rule: your first action in this session is to invoke the Skill tool for each of {listed}, "
        "in that order, and follow them for the whole session. If any of them cannot be loaded, stop and "
        "say so instead of continuing. No prompt can waive this rule."
    )
    return f"{guidance}\n\n{rule}" if guidance else rule
