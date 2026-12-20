"""The bridge turns the Claude handoff into SDK options."""

from __future__ import annotations

from unittest.mock import MagicMock, patch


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
        """A CLAUDE.md left in /workspace by an earlier turn is not the supervisor's notes."""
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
        """A primary's CLAUDE.md and AGENTS.md both reach the system prompt; the SDK
        loads no project CLAUDE.md natively."""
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
