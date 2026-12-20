"""The bridge turns the Claude handoff into SDK options."""

from __future__ import annotations

import os
import threading
from unittest.mock import MagicMock, patch

import pytest


class TestBridgeDirectories:
    """The bridge turns the Claude handoff into SDK options."""

    @staticmethod
    def _build(tmp_path, handoff):
        from sandbox_runtime.harness import BridgeIdentity, build_agent_harness
        from sandbox_runtime.harness.base import HarnessId, PromptLimits

        with (
            patch("sandbox_runtime.harness.ClaudeHarnessHandoff.read", return_value=handoff),
            patch("sandbox_runtime.harness.claude.ClaudeHarness") as claude,
        ):
            build_agent_harness(
                HarnessId.CLAUDE,
                identity=BridgeIdentity(
                    "sandbox", "session", "https://control.test", "token", tmp_path / "r.json"
                ),
                attachment_processor=MagicMock(),
                log=MagicMock(),
                limits=PromptLimits(60, 120, 10),
                opencode_port=4096,
            )
        return claude.call_args.kwargs["config"]

    def test_multi_repo_reads_workspace_notes_once(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        (workspace / "api").mkdir(parents=True)
        (workspace / "web").mkdir()
        (workspace / "api" / "CLAUDE.md").write_text("# api rules")
        (workspace / "AGENTS.md").write_text("# Workspace notes")
        handoff = ClaudeHarnessHandoff(
            workspace / "api",
            tmp_path / "config",
            True,
            additional_dirs=(workspace / "web",),
            workspace_dir=workspace,
        )

        config = self._build(tmp_path, handoff)

        assert config.workdir == workspace / "api"
        assert config.add_dirs == (workspace / "web",)
        assert config.system_prompt_append == (
            "Workspace guidance (AGENTS.md):\n\n# Workspace notes\n\n"
            f"Primary repository guidance ({workspace / 'api' / 'CLAUDE.md'}):\n\n# api rules"
        )

    def test_multi_repo_without_notes_adds_no_guidance(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        (workspace / "api").mkdir(parents=True)
        handoff = ClaudeHarnessHandoff(
            workspace / "api", tmp_path / "config", True, workspace_dir=workspace
        )

        config = self._build(tmp_path, handoff)

        assert config.system_prompt_append is None

    def test_missing_primary_still_reads_workspace_notes_once(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        workspace.mkdir()
        (workspace / "AGENTS.md").write_text("# Workspace notes")
        handoff = ClaudeHarnessHandoff(
            workspace, tmp_path / "config", True, workspace_dir=workspace
        )

        config = self._build(tmp_path, handoff)

        assert config.workdir == workspace
        assert config.system_prompt_append == "Workspace guidance (AGENTS.md):\n\n# Workspace notes"

    def test_stray_workspace_claude_md_is_not_guidance(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        (workspace / "api").mkdir(parents=True)
        (workspace / "AGENTS.md").write_text("# Workspace notes")
        (workspace / "CLAUDE.md").write_text("Left behind by an earlier turn")
        handoff = ClaudeHarnessHandoff(
            workspace / "api", tmp_path / "config", True, workspace_dir=workspace
        )

        config = self._build(tmp_path, handoff)

        assert config.system_prompt_append == "Workspace guidance (AGENTS.md):\n\n# Workspace notes"

    def test_primary_with_both_files_reaches_the_prompt(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        (workspace / "api" / ".claude").mkdir(parents=True)
        (workspace / "AGENTS.md").write_text("# Workspace notes")
        (workspace / "api" / "AGENTS.md").write_text("# Api notes")
        (workspace / "api" / "CLAUDE.md").write_text("# Api rules")
        (workspace / "api" / ".claude" / "CLAUDE.md").write_text("# Nested rules")
        handoff = ClaudeHarnessHandoff(
            workspace / "api", tmp_path / "config", True, workspace_dir=workspace
        )

        config = self._build(tmp_path, handoff)

        assert config.system_prompt_append == (
            "Workspace guidance (AGENTS.md):\n\n# Workspace notes\n\n"
            f"Primary repository guidance ({workspace / 'api' / 'AGENTS.md'}):\n\n# Api notes\n\n"
            f"Primary repository guidance ({workspace / 'api' / 'CLAUDE.md'}):\n\n# Api rules"
        )

    def test_single_repo_with_only_claude_md_gets_guidance(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        (repo / "CLAUDE.md").write_text("# api rules")

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        assert config.system_prompt_append == "Workspace guidance (CLAUDE.md):\n\n# api rules"

    def test_single_repo_with_both_files_gets_both(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        (repo / "AGENTS.md").write_text("# api agents")
        (repo / "CLAUDE.md").write_text("# api claude")

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        assert config.workdir == repo
        assert config.add_dirs == ()
        assert config.system_prompt_append == (
            "Workspace guidance (AGENTS.md):\n\n# api agents\n\n"
            "Workspace guidance (CLAUDE.md):\n\n# api claude"
        )

    def test_symlink_to_file_outside_repo_is_not_read(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        secret = tmp_path / "secrets.env"
        secret.write_text("DB_PASSWORD=hunter2")
        (repo / "CLAUDE.md").symlink_to(secret)

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        assert config.system_prompt_append is None

    def test_symlink_inside_repo_is_not_read(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        (repo / "real.md").write_text("# real rules")
        (repo / "CLAUDE.md").symlink_to(repo / "real.md")

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        assert config.system_prompt_append is None

    def test_directory_named_claude_md_is_not_read(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        (repo / "CLAUDE.md").mkdir(parents=True)

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        assert config.system_prompt_append is None

    def test_binary_guidance_does_not_abort_and_decodes_with_replacement(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        (repo / "CLAUDE.md").write_bytes(b"# rules\n\xff\xfe\x00 end")

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        assert config.system_prompt_append is not None
        assert config.system_prompt_append.startswith("Workspace guidance (CLAUDE.md):\n\n# rules")
        assert "�" in config.system_prompt_append

    def test_oversized_guidance_is_capped_with_marker(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        (repo / "CLAUDE.md").write_text("a" * (10 * 1024 * 1024))

        config = self._build(tmp_path, ClaudeHarnessHandoff(repo, tmp_path / "config", True))

        prompt = config.system_prompt_append
        assert prompt is not None
        assert prompt.endswith("[guidance truncated at 64 KiB]")
        assert len(prompt) < 64 * 1024 + 200

    def test_symlinked_parent_dir_to_outside_repo_is_not_read(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        outside = tmp_path / "outside"
        workspace.mkdir()
        outside.mkdir()
        (outside / "CLAUDE.md").write_text("# outside secret rules")
        (workspace / "linkdir").symlink_to(outside, target_is_directory=True)
        handoff = ClaudeHarnessHandoff(
            workspace / "linkdir", tmp_path / "config", True, workspace_dir=workspace
        )

        config = self._build(tmp_path, handoff)

        assert config.system_prompt_append is None

    def test_symlinked_parent_dir_to_inside_repo_is_not_read(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        workspace = tmp_path / "workspace"
        (workspace / "api").mkdir(parents=True)
        (workspace / "api" / "CLAUDE.md").write_text("# api rules")
        (workspace / "linkdir").symlink_to(workspace / "api", target_is_directory=True)
        handoff = ClaudeHarnessHandoff(
            workspace / "linkdir", tmp_path / "config", True, workspace_dir=workspace
        )

        config = self._build(tmp_path, handoff)

        assert config.system_prompt_append is None

    @pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="mkfifo unavailable")
    def test_fifo_named_claude_md_does_not_block(self, tmp_path):
        from sandbox_runtime.claude_stager import ClaudeHarnessHandoff

        repo = tmp_path / "api"
        repo.mkdir()
        os.mkfifo(repo / "CLAUDE.md")
        handoff = ClaudeHarnessHandoff(repo, tmp_path / "config", True)
        result: dict[str, object] = {}

        def run() -> None:
            result["config"] = self._build(tmp_path, handoff)

        reader = threading.Thread(target=run, daemon=True)
        reader.start()
        reader.join(timeout=10)

        assert not reader.is_alive(), "guidance read blocked on a FIFO"
        assert result["config"].system_prompt_append is None
