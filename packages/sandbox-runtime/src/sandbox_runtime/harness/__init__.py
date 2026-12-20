"""Agent harness seam: one registry, two halves (see ``base.py``)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import TYPE_CHECKING

from ..claude_stager import ClaudeHarnessHandoff
from ..codex_stager import CodexHarnessHandoff
from ..credentials.openai_access_token_client import OpenAIAccessTokenClient
from ..credentials.provider_credential_client import RuntimeCredentialClient
from ..managed_mcp import ManagedMcpHarness, personal_names
from ..memories import append_memory
from ..model_prices import ModelPriceCatalog, default_catalog_path
from ..opencode_auth import OPENCODE_PASSWORD_ENV_VAR
from .base import (
    DEFAULT_HARNESS_ID,
    DETERMINISTIC_FAILURE_EXIT_CODE,
    AgentHarness,
    BridgeEvent,
    EventSink,
    HarnessId,
    HarnessProcessOwner,
    HarnessPrompt,
    HarnessStartError,
    ManagedMcpNativeHarness,
    PromptLimits,
    TurnOutcome,
    parse_harness_id,
)
from .claude_env import OAUTH_MANAGED_ENV_VAR
from .codex import CodexHarness, CodexHarnessConfig
from .opencode import OpencodeHarness
from .opencode_client import OpenCodeClient
from .pit_required_skills import (
    check_required_skills,
    require_claude_harness,
    with_required_skills,
)
from .tools import ToolServerConfig

if TYPE_CHECKING:
    from pathlib import Path

    from ..attachment_processor import AttachmentProcessor
    from ..log_config import StructuredLogger


@dataclass(frozen=True)
class BridgeIdentity:
    """What a harness needs to call the control plane on the session's behalf."""

    sandbox_id: str
    session_id: str
    control_plane_url: str
    auth_token: str
    repo_manifest_path: Path


def build_agent_harness(
    harness_id: HarnessId,
    *,
    identity: BridgeIdentity,
    attachment_processor: AttachmentProcessor,
    log: StructuredLogger,
    limits: PromptLimits,
    opencode_port: int,
) -> AgentHarness:
    """The bridge-half registry: one ``match`` is the whole thing."""
    require_claude_harness(harness_id.value, os.environ)
    servers = _mcp_servers_from(_session_config_from_env())

    def managed(harness: ManagedMcpNativeHarness) -> AgentHarness:
        if not personal_names(servers):
            return harness
        return ManagedMcpHarness(
            harness,
            servers=servers,
            control_plane_url=identity.control_plane_url,
            session_id=identity.session_id,
            auth_token=identity.auth_token,
        )

    match harness_id:
        case HarnessId.OPENCODE:
            return managed(
                OpencodeHarness(
                    client=OpenCodeClient(
                        base_url=f"http://localhost:{opencode_port}",
                        password=os.environ.get(OPENCODE_PASSWORD_ENV_VAR, ""),
                        log=log,
                    ),
                    attachment_processor=attachment_processor,
                    log=log,
                    limits=limits,
                    managed_mcp_names=personal_names(servers),
                )
            )
        case HarnessId.CLAUDE:
            from .claude import ClaudeHarness, ClaudeHarnessConfig

            handoff = ClaudeHarnessHandoff.read()
            check_required_skills(handoff.config_dir, os.environ)
            session_config = _session_config_from_env()
            oauth_managed = bool(os.environ.get(OAUTH_MANAGED_ENV_VAR))
            guidance = _claude_guidance(handoff.workdir, handoff.workspace_dir)
            config = ClaudeHarnessConfig(
                workdir=handoff.workdir,
                add_dirs=handoff.additional_dirs,
                config_dir=handoff.config_dir,
                # From the bridge's own SESSION_CONFIG: MCP entries can carry
                # credentials, and the handoff file never does.
                mcp_servers=_mcp_servers_from(session_config),
                default_model=str(session_config.get("model") or "claude-sonnet-5-5"),
                oauth_managed=oauth_managed,
                system_prompt_append=with_required_skills(
                    append_memory(guidance, handoff.config_dir), os.environ
                ),
                tools=ToolServerConfig(
                    control_plane_url=identity.control_plane_url,
                    session_id=identity.session_id,
                    auth_token=identity.auth_token,
                    repo_manifest_path=identity.repo_manifest_path,
                    has_repository=handoff.has_repository,
                    slack_notify_enabled=os.environ.get("AGENT_SLACK_NOTIFY_ENABLED", "").lower()
                    == "true",
                ),
            )
            credential_client = (
                RuntimeCredentialClient(
                    control_plane_url=identity.control_plane_url,
                    session_id=identity.session_id,
                    sandbox_id=identity.sandbox_id,
                    auth_token=identity.auth_token,
                    log=log,
                )
                if oauth_managed and identity.control_plane_url
                else None
            )
            return managed(
                ClaudeHarness(
                    config=config,
                    log=log,
                    limits=limits,
                    credential_client=credential_client,
                )
            )
        case HarnessId.CODEX:
            codex_handoff = CodexHarnessHandoff.read()
            session_config = _session_config_from_env()
            oauth_managed = os.environ.get("OPENAI_OAUTH_MANAGED") in {"1", "true"}
            codex_config = CodexHarnessConfig(
                workdir=codex_handoff.workdir,
                state_dir=codex_handoff.config_dir,
                default_model=str(session_config.get("model") or "gpt-6.1-sol"),
                oauth_managed=oauth_managed,
                mcp_servers=_mcp_servers_from(session_config),
                restored=os.environ.get("RESTORED_FROM_SNAPSHOT") == "true",
                tools=ToolServerConfig(
                    control_plane_url=identity.control_plane_url,
                    session_id=identity.session_id,
                    auth_token=identity.auth_token,
                    repo_manifest_path=identity.repo_manifest_path,
                    has_repository=codex_handoff.has_repository,
                    slack_notify_enabled=os.environ.get("AGENT_SLACK_NOTIFY_ENABLED", "").lower()
                    == "true",
                ),
            )
            token_client = (
                OpenAIAccessTokenClient(
                    control_plane_url=identity.control_plane_url,
                    session_id=identity.session_id,
                    auth_token=identity.auth_token,
                    log=log,
                )
                if oauth_managed
                else None
            )
            return CodexHarness(
                config=codex_config,
                log=log,
                limits=limits,
                credential_client=token_client,
                prices=ModelPriceCatalog(default_catalog_path(os.environ), log),
            )
    raise ValueError(f"Unsupported harness: {harness_id}")


def _session_config_from_env() -> dict[str, object]:
    import json
    import os

    try:
        parsed = json.loads(os.environ.get("SESSION_CONFIG", "{}"))
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _mcp_servers_from(session_config: dict[str, object]) -> tuple[dict[str, object], ...]:
    servers = session_config.get("mcp_servers")
    if not isinstance(servers, list):
        return ()
    return tuple(server for server in servers if isinstance(server, dict))


def _claude_guidance(workdir: Path, workspace_dir: Path | None) -> str | None:
    """System-prompt guidance for Claude.

    The harness runs Claude with ``setting_sources=["user"]``, so Claude Code
    loads no project CLAUDE.md natively; every instruction file reaches the
    model through the system prompt instead.
    """
    if workspace_dir is None:
        return _repository_guidance(workdir)
    # The supervisor's workspace notes (AGENTS.md only: a stray workspace
    # CLAUDE.md, restored from a snapshot, is not guidance), then the primary's
    # own files as a single-repo session would get them.
    sections = [_repository_guidance(workspace_dir, multi_repo=True)]
    if workdir != workspace_dir:
        sections.append(_repository_guidance(workdir, primary=True))
    return "\n\n".join(text for text in sections if text) or None


def _repository_guidance(
    directory: Path, *, multi_repo: bool = False, primary: bool = False
) -> str | None:
    """Surface ``directory``'s AGENTS.md and CLAUDE.md through the system prompt.

    ``directory`` is the start directory, or in a multi-repo session the
    workspace (AGENTS.md only) or the primary checkout. Nothing is written into
    repositories.
    """
    names = ("AGENTS.md",) if multi_repo else ("AGENTS.md", "CLAUDE.md")
    sections = []
    for name in names:
        path = directory / name
        if not path.is_file():
            continue
        try:
            text = path.read_text().strip()
        except OSError:
            continue
        if not text:
            continue
        heading = (
            f"Primary repository guidance ({path})" if primary else f"Workspace guidance ({name})"
        )
        sections.append(f"{heading}:\n\n{text}")
    return "\n\n".join(sections) or None


__all__ = [
    "DEFAULT_HARNESS_ID",
    "DETERMINISTIC_FAILURE_EXIT_CODE",
    "AgentHarness",
    "BridgeEvent",
    "BridgeIdentity",
    "EventSink",
    "HarnessId",
    "HarnessProcessOwner",
    "HarnessPrompt",
    "HarnessStartError",
    "PromptLimits",
    "TurnOutcome",
    "build_agent_harness",
    "parse_harness_id",
]
