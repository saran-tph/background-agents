import asyncio
import json

from sandbox_runtime.harness.pit_mcp_tools import (
    mcp_tool_rules,
    mcp_watermark_hooks,
    session_link,
)
from sandbox_runtime.harness.pit_mcp_tools import ticket_write_denial as _denial

URL = "https://pit.example/session/abc"
LINK = f"Posted by Pit · {URL}"


def ticket_write_denial(tool: str, tool_input: dict, commented: set | None = None, link: str | None = URL):
    return _denial(tool, tool_input, link, set() if commented is None else commented)


def env(servers: dict) -> dict:
    return {"PIT_MCP_TOOL_ALLOW": json.dumps({"servers": servers})}


def test_unset_or_empty_allowlist_denies_every_mcp_tool() -> None:
    assert mcp_tool_rules(["clickup", "linear"], {}) == ([], [])
    assert mcp_tool_rules(["clickup"], {"PIT_MCP_TOOL_ALLOW": "  "}) == ([], [])
    assert mcp_tool_rules(["clickup"], {"PIT_MCP_TOOL_ALLOW": "", "PIT_ALLOW_NO_POLICY": "true"}) == ([], [])


def test_the_upstream_wildcard_survives_only_with_the_no_policy_escape() -> None:
    off = {"PIT_ALLOW_NO_POLICY": "1"}
    assert mcp_tool_rules(["clickup", "linear"], off) == (["mcp__clickup__*", "mcp__linear__*"], [])
    assert mcp_tool_rules(["clickup"], {**off, "PIT_MCP_TOOL_ALLOW": "not json"}) == ([], [])


def test_allow_and_deny_are_explicit_per_server() -> None:
    allowed, denied = mcp_tool_rules(
        ["clickup", "testfinch"],
        env(
            {
                "clickup": {"allow": ["get_task", "clickup_get_task_comments"], "deny": ["delete_task"]},
                "testfinch": {"allow": ["get"], "deny": ["manage_release"]},
            }
        ),
    )
    assert allowed == [
        "mcp__clickup__get_task",
        "mcp__clickup__clickup_get_task_comments",
        "mcp__testfinch__get",
    ]
    assert denied == ["mcp__clickup__delete_task", "mcp__testfinch__manage_release"]


def test_a_server_missing_from_the_table_gets_no_tools() -> None:
    allowed, _ = mcp_tool_rules(["clickup", "linear"], env({"clickup": {"allow": ["get_task"], "deny": []}}))
    assert allowed == ["mcp__clickup__get_task"]


def test_fails_closed_on_bad_input() -> None:
    assert mcp_tool_rules(["clickup"], {"PIT_MCP_TOOL_ALLOW": "not json"}) == ([], [])
    assert mcp_tool_rules(["clickup"], {"PIT_MCP_TOOL_ALLOW": "[1]"}) == ([], [])
    assert mcp_tool_rules(["clickup"], env({"clickup": {"allow": ["*", "get task", 3, "ok_tool"], "deny": "x"}})) == (
        ["mcp__clickup__ok_tool"],
        [],
    )


def test_watermark_denial_on_comment_tools() -> None:
    assert ticket_write_denial("comment", {"text": "fixed"}) is not None
    assert ticket_write_denial("comment", {"text": f"fixed\n\n{LINK}"}) is None
    assert ticket_write_denial("clickup_create_task_comment", {"comment_text": f"{LINK}\n{LINK}"}) is not None
    assert ticket_write_denial("clickup_create_task_comment", {"comment_text": "Posted by Pit · not a link"}) is not None
    assert ticket_write_denial("clickup_create_task_comment", {"task_id": "1", "comment_text": f"ok\n{LINK}"}) is None


def test_status_only_update_needs_a_prior_watermarked_comment_on_the_same_ticket() -> None:
    commented: set[str] = set()
    status = {"task_id": "1", "status": "in review"}
    assert ticket_write_denial("update_task", status, commented) is not None
    assert ticket_write_denial("update_task", {**status, "description": "new text"}, commented) is not None
    assert ticket_write_denial("update_task", {**status, "description": f"new text\n{LINK}"}, commented) is None
    assert ticket_write_denial("update_task", status, commented) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": "plain"}, commented) is not None
    assert ticket_write_denial("update_task", status, commented) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": f"done\n{LINK}"}, commented) is None
    assert ticket_write_denial("update_task", status, commented) is None
    assert ticket_write_denial("update_task", {"task_id": "2", "status": "done"}, commented) is not None
    assert ticket_write_denial("update_task", {"status": "done"}, commented) is not None
    assert ticket_write_denial("update_task", {"task_id": "1", "description": "again"}, commented) is not None


def test_status_write_carrying_the_watermark_itself_is_allowed() -> None:
    assert ticket_write_denial("update", {"id": "9", "status": "done", "note": LINK}, set()) is None


def test_nested_text_is_scanned_for_the_watermark() -> None:
    nested = {"task_id": "5", "custom_fields": [{"value": {"description": "hidden text"}}]}
    assert ticket_write_denial("update_task", nested) is not None
    marked = {"task_id": "5", "custom_fields": [{"value": {"description": f"x\n{LINK}"}}]}
    assert ticket_write_denial("update_task", marked) is None
    assert ticket_write_denial("comment", {"id": "5", "payload": {"parts": ["a", {"text": f"b\n{LINK}"}]}}) is None
    assert ticket_write_denial("comment", {"id": "5", "payload": {"parts": ["a", {"text": "b"}]}}) is not None


def test_the_watermark_counts_only_in_a_posted_text_field() -> None:
    assert ticket_write_denial("comment", {"id": "1", "text": "hi", "title": LINK}) is not None
    assert ticket_write_denial("update_task", {"task_id": "1", "status": "done", "name": LINK}, set()) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": f"hi\n{LINK}", "title": "x"}) is None


def test_the_watermark_link_must_be_this_sessions_link() -> None:
    other = "Posted by Pit · https://pit.example/session/other"
    assert ticket_write_denial("comment", {"id": "1", "text": other}) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": f"{LINK}/extra"}) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": "Posted by Pit · "}) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": "Posted by Pit"}) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": f"{LINK}\n{LINK}"}) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": LINK, "note": LINK}) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": LINK}, link=None) is not None
    assert ticket_write_denial("comment", {"id": "1", "text": LINK}) is None


def test_session_link_comes_from_the_env_or_the_web_app_url_and_session_id() -> None:
    assert session_link({"PIT_SESSION_URL": URL}) == URL
    config = json.dumps({"session_id": "abc"})
    assert session_link({"PIT_WEB_APP_URL": "https://pit.example/", "SESSION_CONFIG": config}) == URL
    assert session_link({"SESSION_CONFIG": config}) is None
    assert session_link({"PIT_WEB_APP_URL": "https://pit.example", "SESSION_CONFIG": "nope"}) is None
    assert session_link({}) is None


def test_watermark_hook_is_built_only_for_allowed_write_tools() -> None:
    assert mcp_watermark_hooks(["clickup"], {}) == {}
    table = env({"clickup": {"allow": ["get_task", "update_task"], "deny": [], "watermark": ["update_task"]}})
    table["PIT_SESSION_URL"] = URL
    hooks = mcp_watermark_hooks(["clickup"], table)
    (matcher,) = hooks["PreToolUse"]
    assert matcher.matcher == "mcp__clickup__update_task"

    async def run(name: str, tool_input: dict) -> dict:
        return await matcher.hooks[0]({"tool_name": name, "tool_input": tool_input}, None, None)

    denied = asyncio.run(run("mcp__clickup__update_task", {"description": "x"}))
    assert denied["hookSpecificOutput"]["permissionDecision"] == "deny"
    status = asyncio.run(run("mcp__clickup__update_task", {"task_id": "hook-1", "status": "done"}))
    assert status["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert asyncio.run(run("mcp__clickup__update_task", {"task_id": "hook-1", "status": "done", "note": LINK})) == {}
    assert asyncio.run(run("mcp__clickup__get_task", {"description": "x"})) == {}


def test_comment_tools_are_checked_even_when_the_table_forgets_to_list_them() -> None:
    table = env({"testfinch": {"allow": ["get", "comment"], "deny": []}})
    (matcher,) = mcp_watermark_hooks(["testfinch"], table)["PreToolUse"]
    assert matcher.matcher == "mcp__testfinch__comment"
