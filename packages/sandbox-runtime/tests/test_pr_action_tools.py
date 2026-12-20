from __future__ import annotations

import json
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

import httpx
import pytest

from sandbox_runtime.harness.tools import (
    ControlPlaneToolClient,
    OpenInspectTools,
    ToolServerConfig,
    build_tools,
)

if TYPE_CHECKING:
    from pathlib import Path

    from sandbox_runtime.harness.tool_results import ToolResult


def _tools(tmp_path: Path, handler):
    seen: list[httpx.Request] = []

    def transport_handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            {"repositories": [{"owner": "acme", "name": "web", "path": str(tmp_path / "web")}]}
        )
    )
    config = ToolServerConfig(
        control_plane_url="https://cp.example",
        session_id="s1",
        auth_token="tok",
        repo_manifest_path=manifest,
        has_repository=True,
        slack_notify_enabled=False,
    )
    client = ControlPlaneToolClient(
        config, MagicMock(), httpx.AsyncClient(transport=httpx.MockTransport(transport_handler))
    )
    return OpenInspectTools(client), seen


def _text(result: ToolResult) -> str:
    return result.text


def _definition(tmp_path: Path, name: str):
    tools, _ = _tools(tmp_path, lambda _r: httpx.Response(200))
    return next(tool for tool in build_tools(tools.client) if tool.name == name)


def test_close_and_merge_are_registered_only_with_a_repository(tmp_path: Path) -> None:
    tools, _ = _tools(tmp_path, lambda _r: httpx.Response(200))
    names = {tool.name for tool in build_tools(tools.client)}
    assert {"close-pull-request", "merge-pull-request"} <= names

    manifest = tmp_path / "bare.json"
    manifest.write_text(json.dumps({"repositories": []}))
    bare_config = ToolServerConfig(
        control_plane_url="https://cp.example",
        session_id="s1",
        auth_token="tok",
        repo_manifest_path=manifest,
        has_repository=False,
        slack_notify_enabled=False,
    )
    bare_client = ControlPlaneToolClient(bare_config, MagicMock(), httpx.AsyncClient())
    bare_names = {tool.name for tool in build_tools(bare_client)}
    assert "close-pull-request" not in bare_names
    assert "merge-pull-request" not in bare_names


def test_close_schema_requires_pr_and_takes_an_optional_comment(tmp_path: Path) -> None:
    schema = _definition(tmp_path, "close-pull-request").input_schema
    assert schema["required"] == ["pr"]
    assert set(schema["properties"]) == {"pr", "comment"}
    assert schema["properties"]["pr"]["type"] == "string"


def test_merge_schema_limits_the_method(tmp_path: Path) -> None:
    schema = _definition(tmp_path, "merge-pull-request").input_schema
    assert schema["required"] == ["pr"]
    assert schema["properties"]["method"]["enum"] == ["merge", "squash", "rebase"]


def test_create_schema_takes_an_existing_head_branch(tmp_path: Path) -> None:
    schema = _definition(tmp_path, "create-pull-request").input_schema
    assert schema["properties"]["headBranch"]["type"] == "string"


@pytest.mark.asyncio
async def test_close_posts_the_pr_and_comment_to_the_route(tmp_path: Path) -> None:
    tools, seen = _tools(
        tmp_path,
        lambda _r: httpx.Response(
            200, json={"prNumber": 7, "state": "closed", "message": "Closed PR #7"}
        ),
    )
    text = _text(await tools.close_pull_request({"pr": "7", "comment": "superseded"}))
    assert seen[0].url.path.endswith("/pr/close")
    assert json.loads(seen[0].content) == {"pr": "7", "comment": "superseded"}
    assert "Closed PR #7" in text


@pytest.mark.asyncio
async def test_close_refuses_an_empty_pr_without_a_request(tmp_path: Path) -> None:
    tools, seen = _tools(tmp_path, lambda _r: httpx.Response(200))
    assert "pr is required" in _text(await tools.close_pull_request({"pr": "  "}))
    assert seen == []


@pytest.mark.asyncio
async def test_close_surfaces_the_route_refusal(tmp_path: Path) -> None:
    tools, _ = _tools(
        tmp_path,
        lambda _r: httpx.Response(
            403, json={"error": "Close refused: your latest message does not name this PR"}
        ),
    )
    text = _text(await tools.close_pull_request({"pr": "7"}))
    assert "Failed to close pull request" in text
    assert "does not name this PR" in text


@pytest.mark.asyncio
async def test_merge_sends_the_method_and_omits_it_when_absent(tmp_path: Path) -> None:
    tools, seen = _tools(
        tmp_path,
        lambda _r: httpx.Response(
            200, json={"prNumber": 7, "state": "merged", "message": "Merged PR #7"}
        ),
    )
    await tools.merge_pull_request({"pr": "7", "method": "rebase"})
    await tools.merge_pull_request({"pr": "7"})
    assert seen[0].url.path.endswith("/pr/merge")
    assert json.loads(seen[0].content) == {"pr": "7", "method": "rebase"}
    assert json.loads(seen[1].content) == {"pr": "7"}


@pytest.mark.asyncio
async def test_merge_surfaces_the_flagged_base_refusal(tmp_path: Path) -> None:
    tools, _ = _tools(
        tmp_path,
        lambda _r: httpx.Response(
            403, json={"error": "This base is flagged (main): a human must merge it"}
        ),
    )
    assert "a human must merge it" in _text(await tools.merge_pull_request({"pr": "7"}))


@pytest.mark.asyncio
async def test_create_with_an_existing_head_sends_it_without_reading_the_checkout(
    tmp_path: Path, monkeypatch
) -> None:
    def checkout_must_not_be_read(_path):
        raise AssertionError("the checkout branch must not be read")

    monkeypatch.setattr("sandbox_runtime.harness.tools._current_branch", checkout_must_not_be_read)
    tools, seen = _tools(tmp_path, lambda _r: httpx.Response(200, json={"prNumber": 1}))
    await tools.create_pull_request({"title": "T", "body": "B", "headBranch": "feature/pilot"})
    body = json.loads(seen[0].content)
    assert body["existingHeadBranch"] == "feature/pilot"
    assert "headBranch" not in body
