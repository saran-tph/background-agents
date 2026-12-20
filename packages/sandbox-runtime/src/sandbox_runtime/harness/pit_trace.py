from __future__ import annotations

import hashlib
import json
import re
from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from collections.abc import Mapping

TRACE_CONTEXT_ENV_VAR: Final = "PIT_TRACE_CONTEXT"
CUSTOM_HEADERS_ENV_VAR: Final = "ANTHROPIC_CUSTOM_HEADERS"
SESSION_CONFIG_ENV_VAR: Final = "SESSION_CONFIG"
MANAGED_HEADERS: Final = ("x-session-id", "x-openrouter-trace")
CONTEXT_KEYS: Final = ("repo", "branch", "project", "part", "pr")
_UNSAFE: Final = re.compile(r"[^A-Za-z0-9._:/@#+-]")
_MAX_VALUE: Final = 200


def session_trace_id(session_id: str) -> str:
    return hashlib.sha256(f"pit-session:{session_id}".encode()).hexdigest()[:32]


def _clean(value: object) -> str | None:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    text = _UNSAFE.sub("", str(value))[:_MAX_VALUE]
    return text or None


def _json_object(raw: str | None) -> dict[str, object]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def trace_headers(environ: Mapping[str, str]) -> dict[str, str]:
    context = _json_object(environ.get(TRACE_CONTEXT_ENV_VAR))
    if not context:
        return {}
    session_config = _json_object(environ.get(SESSION_CONFIG_ENV_VAR))
    session_id = _clean(session_config.get("session_id"))
    if session_id is None:
        return {}
    role = _clean(context.get("role")) or "fixer"
    group = _clean(context.get("group")) or session_id
    trace: dict[str, str] = {
        "trace_id": session_trace_id(session_id),
        "trace_name": f"pit:{role}",
        "pit_session": session_id,
        "pit_group": group,
        "pit_role": role,
    }
    owner, name = _clean(session_config.get("repo_owner")), _clean(session_config.get("repo_name"))
    fallback_repo = f"{owner}/{name}" if owner and name else None
    for key in CONTEXT_KEYS:
        value = _clean(context.get(key)) or (fallback_repo if key == "repo" else None)
        if value:
            trace[f"pit_{key}"] = value
    inherited = [
        line
        for line in (environ.get(CUSTOM_HEADERS_ENV_VAR) or "").splitlines()
        if line.strip() and line.split(":", 1)[0].strip().lower() not in MANAGED_HEADERS
    ]
    ours = [
        f"x-session-id: {group}",
        f"x-openrouter-trace: {json.dumps(trace, separators=(',', ':'), ensure_ascii=True)}",
    ]
    return {CUSTOM_HEADERS_ENV_VAR: "\n".join([*inherited, *ours])}
