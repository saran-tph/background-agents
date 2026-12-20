import hashlib
import json
from pathlib import Path

import pytest

from sandbox_runtime.harness.base import HarnessStartError
from sandbox_runtime.harness.pit_required_skills import (
    REQUIRED_DIGESTS_FILE,
    check_required_skills,
    require_claude_harness,
    with_required_skills,
)

OFF = {"PIT_ALLOW_NO_POLICY": "1"}


def test_unsafe_escape_leaves_guidance_alone() -> None:
    assert with_required_skills("g", OFF) == "g"
    assert with_required_skills(None, {**OFF, "PIT_REQUIRED_SKILLS": " , "}) is None


def test_unset_defaults_to_13_mode_and_pit_agent() -> None:
    out = with_required_skills(None, {})
    assert out is not None and '"13-mode", "pit-agent"' in out
    out = with_required_skills(None, {"PIT_REQUIRED_SKILLS": " , "})
    assert out is not None and '"13-mode", "pit-agent"' in out


def test_names_each_required_skill_in_order() -> None:
    out = with_required_skills(None, {"PIT_REQUIRED_SKILLS": "13-mode, pit-agent"})
    assert out is not None
    assert '"13-mode", "pit-agent"' in out
    assert "stop" in out


def test_appends_to_existing_guidance() -> None:
    out = with_required_skills("repo notes", {"PIT_REQUIRED_SKILLS": "13-mode"})
    assert out is not None and out.startswith("repo notes\n\n") and '"13-mode"' in out


def _stage(config_dir: Path, *names: str) -> None:
    digests = {}
    for name in names:
        (config_dir / "skills" / name).mkdir(parents=True)
        (config_dir / "skills" / name / "SKILL.md").write_text("x")
        digests[name] = {"SKILL.md": hashlib.sha256(b"x").hexdigest()}
    (config_dir / REQUIRED_DIGESTS_FILE).write_text(json.dumps(digests))


def test_check_passes_when_escaped_or_every_skill_present(tmp_path: Path) -> None:
    check_required_skills(tmp_path, OFF)
    _stage(tmp_path, "13-mode", "pit-agent")
    check_required_skills(tmp_path, {"PIT_REQUIRED_SKILLS": "13-mode,pit-agent"})


def test_check_refuses_a_required_skill_whose_file_differs_from_its_digest(tmp_path: Path) -> None:
    _stage(tmp_path, "13-mode", "pit-agent")
    (tmp_path / "skills" / "pit-agent" / "SKILL.md").write_text("tampered")
    with pytest.raises(HarnessStartError, match="pit-agent"):
        check_required_skills(tmp_path, {"PIT_REQUIRED_SKILLS": "13-mode,pit-agent"})


def test_check_refuses_a_required_skill_with_an_extra_file(tmp_path: Path) -> None:
    _stage(tmp_path, "13-mode")
    (tmp_path / "skills" / "13-mode" / "extra.md").write_text("added")
    with pytest.raises(HarnessStartError, match="13-mode"):
        check_required_skills(tmp_path, {"PIT_REQUIRED_SKILLS": "13-mode"})


def test_check_refuses_when_no_digest_record_exists(tmp_path: Path) -> None:
    _stage(tmp_path, "13-mode")
    (tmp_path / REQUIRED_DIGESTS_FILE).unlink()
    with pytest.raises(HarnessStartError, match="digest"):
        check_required_skills(tmp_path, {"PIT_REQUIRED_SKILLS": "13-mode"})


def test_check_refuses_a_missing_skill_naming_it(tmp_path: Path) -> None:
    _stage(tmp_path, "13-mode")
    with pytest.raises(HarnessStartError, match="pit-agent"):
        check_required_skills(tmp_path, {"PIT_REQUIRED_SKILLS": "13-mode,pit-agent"})


def test_check_refuses_a_skill_dir_without_skill_md(tmp_path: Path) -> None:
    (tmp_path / "skills" / "13-mode").mkdir(parents=True)
    with pytest.raises(HarnessStartError, match="13-mode"):
        check_required_skills(tmp_path, {"PIT_REQUIRED_SKILLS": "13-mode"})


def test_only_the_claude_harness_runs_when_skills_are_required() -> None:
    require_claude_harness("claude", {"PIT_REQUIRED_SKILLS": "13-mode"})
    require_claude_harness("opencode", OFF)
    for other in ("opencode", "codex"):
        with pytest.raises(HarnessStartError, match=other):
            require_claude_harness(other, {"PIT_REQUIRED_SKILLS": "13-mode"})
        with pytest.raises(HarnessStartError, match=other):
            require_claude_harness(other, {})


def test_unset_var_and_missing_skills_refuses_to_start(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("PIT_ALLOW_NO_POLICY")
    _stage(tmp_path / "config", "13-mode")
    with pytest.raises(HarnessStartError, match="pit-agent"):
        _build_claude(tmp_path)


def test_unset_var_and_both_skills_present_starts(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("PIT_ALLOW_NO_POLICY")
    _stage(tmp_path / "config", "13-mode", "pit-agent")
    config = _build_claude(tmp_path)
    assert '"13-mode", "pit-agent"' in (config.system_prompt_append or "")


def test_only_the_claude_harness_starts_with_the_var_unset(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("PIT_ALLOW_NO_POLICY")
    with pytest.raises(HarnessStartError, match="opencode"):
        _build_claude(tmp_path, harness="opencode")


def _build_claude(tmp_path: Path, *, harness: str = "claude"):
    from unittest.mock import MagicMock, patch

    from sandbox_runtime.claude_stager import ClaudeHarnessHandoff
    from sandbox_runtime.harness import BridgeIdentity, build_agent_harness
    from sandbox_runtime.harness.base import HarnessId, PromptLimits

    config_dir = tmp_path / "config"
    config_dir.mkdir(exist_ok=True)
    handoff = ClaudeHarnessHandoff(tmp_path, config_dir, False)
    with (
        patch("sandbox_runtime.harness.ClaudeHarnessHandoff.read", return_value=handoff),
        patch("sandbox_runtime.harness.claude.ClaudeHarness") as claude,
    ):
        build_agent_harness(
            HarnessId(harness),
            identity=BridgeIdentity("sb", "s", "https://c.test", "t", tmp_path / "r.json"),
            attachment_processor=MagicMock(),
            log=MagicMock(),
            limits=PromptLimits(60, 120, 10),
            opencode_port=4096,
        )
    return claude.call_args.kwargs["config"]
