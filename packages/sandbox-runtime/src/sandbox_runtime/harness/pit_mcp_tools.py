"""Pit: explicit per-tool allowlist for session MCP servers and the ticket watermark pre-write check."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping
from typing import Any, Final
from urllib.parse import quote

MCP_TOOL_ALLOW_ENV: Final = "PIT_MCP_TOOL_ALLOW"
TOOL_NAME_RE: Final = re.compile(r"^[a-z][a-z0-9_]*$")
WATERMARK_MARK: Final = "Posted by Pit"
ALLOW_NO_POLICY_ENV: Final = "PIT_ALLOW_NO_POLICY"
SESSION_URL_ENV: Final = "PIT_SESSION_URL"
WEB_APP_URL_ENV: Final = "PIT_WEB_APP_URL"
COMMENT_TOOLS: Final = frozenset({"comment", "clickup_create_task_comment", "clickup_create_comment"})
TICKET_ID_KEYS: Final = ("task_id", "id", "ticket_id", "taskId", "ticket")
TEXT_KEYS: Final = frozenset(
    {"comment", "comment_text", "text", "body", "content", "description", "markdown_description", "note", "message"}
)


def _names(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str) and TOOL_NAME_RE.match(item)]


def _table(environ: Mapping[str, str]) -> dict[str, Any] | None:
    raw = environ.get(MCP_TOOL_ALLOW_ENV)
    if raw is None or not raw.strip():
        return None
    try:
        table = json.loads(raw)
    except ValueError:
        return {}
    servers = table.get("servers") if isinstance(table, dict) else None
    return servers if isinstance(servers, dict) else {}


def mcp_tool_rules(
    server_names: Iterable[str], environ: Mapping[str, str]
) -> tuple[list[str], list[str]]:
    """Return (allowed, denied) tool patterns for the session's MCP servers."""
    names = list(server_names)
    servers = _table(environ)
    if servers is None:
        if environ.get(ALLOW_NO_POLICY_ENV) == "1":
            return [f"mcp__{name}__*" for name in names], []
        return [], []
    allowed: list[str] = []
    denied: list[str] = []
    for name in names:
        entry = servers.get(name)
        if not isinstance(entry, dict):
            continue
        allowed.extend(f"mcp__{name}__{tool}" for tool in _names(entry.get("allow")))
        denied.extend(f"mcp__{name}__{tool}" for tool in _names(entry.get("deny")))
    return allowed, denied


def session_link(environ: Mapping[str, str]) -> str | None:
    """This session's link: PIT_SESSION_URL, else PIT_WEB_APP_URL plus the session id from SESSION_CONFIG."""
    explicit = environ.get(SESSION_URL_ENV, "").strip()
    if explicit:
        return explicit
    base = environ.get(WEB_APP_URL_ENV, "").strip().rstrip("/")
    try:
        session_id = json.loads(environ.get("SESSION_CONFIG") or "{}").get("session_id")
    except (ValueError, AttributeError):
        return None
    if base and isinstance(session_id, str) and session_id:
        return f"{base}/session/{quote(session_id, safe='')}"
    return None


def _text_fields(value: Any) -> Iterable[str]:
    if isinstance(value, Mapping):
        for key, item in value.items():
            if key in TEXT_KEYS and isinstance(item, str):
                yield item
            else:
                yield from _text_fields(item)
    elif isinstance(value, list):
        for item in value:
            yield from _text_fields(item)


def _has_watermark(tool_input: Mapping[str, Any], link: str) -> bool:
    marked = [
        line.rstrip()
        for text in _text_fields(tool_input)
        for line in text.splitlines()
        if WATERMARK_MARK in line
    ]
    return marked == [f"{WATERMARK_MARK} · {link}"]


def _carries_text(value: Any) -> bool:
    if isinstance(value, Mapping):
        return any(
            (key in TEXT_KEYS and isinstance(item, str) and item.strip()) or _carries_text(item)
            for key, item in value.items()
        )
    if isinstance(value, list):
        return any(_carries_text(item) for item in value)
    return False


def _ticket_id(tool_input: Mapping[str, Any]) -> str | None:
    for key in TICKET_ID_KEYS:
        value = tool_input.get(key)
        if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value).strip():
            return str(value)
    return None


_COMMENTED: Final[set[str]] = set()


def ticket_write_denial(
    tool: str, tool_input: Mapping[str, Any], link: str | None, commented: set[str] | None = None
) -> str | None:
    """Reason a ticket write must be refused, or None.

    Every write carries the watermark line with this session's link; with no known link nothing is written.
    A write with no text of its own (a status change) may rely on a watermarked comment this session already
    posted on the same ticket; ``commented`` holds those tickets.
    """
    commented = _COMMENTED if commented is None else commented
    is_comment = tool in COMMENT_TOOLS
    carries_text = is_comment or _carries_text(tool_input)
    ticket = _ticket_id(tool_input)
    if link is None:
        return "Ticket writes are refused: this session's link is unknown (PIT_WEB_APP_URL is not set)."
    if _has_watermark(tool_input, link):
        if is_comment and ticket:
            commented.add(ticket)
        return None
    if not carries_text and ticket in commented:
        return None
    if is_comment or carries_text:
        return f'Ticket writes need exactly one line "{WATERMARK_MARK} · {link}"; add it and retry.'
    return (
        f'Post a comment on this ticket with exactly one line "{WATERMARK_MARK} · {link}" first, '
        "or put that line in this write."
    )


def mcp_watermark_hooks(
    server_names: Iterable[str], environ: Mapping[str, str]
) -> dict[str, list[Any]]:
    """PreToolUse hooks that refuse a ticket write without the watermark; empty when Pit rules are off."""
    servers = _table(environ)
    if not servers:
        return {}
    link = session_link(environ)
    checked: dict[str, str] = {}
    for name in server_names:
        entry = servers.get(name)
        if not isinstance(entry, dict):
            continue
        allow = set(_names(entry.get("allow")))
        for tool in _names(entry.get("watermark")):
            if tool in allow:
                checked[f"mcp__{name}__{tool}"] = tool
        for tool in allow & COMMENT_TOOLS:
            checked[f"mcp__{name}__{tool}"] = tool
    if not checked:
        return {}
    from claude_agent_sdk import HookMatcher

    async def pre_tool_use(input_data: Any, _tool_use_id: Any, _context: Any) -> dict[str, Any]:
        tool = checked.get(str(input_data.get("tool_name", "")))
        if tool is None:
            return {}
        tool_input = input_data.get("tool_input")
        reason = ticket_write_denial(tool, tool_input if isinstance(tool_input, Mapping) else {}, link)
        if reason is None:
            return {}
        return {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            }
        }

    return {"PreToolUse": [HookMatcher(matcher="|".join(sorted(checked)), hooks=[pre_tool_use])]}
