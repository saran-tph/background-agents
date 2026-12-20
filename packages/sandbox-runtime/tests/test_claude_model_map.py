"""CLAUDE_MODEL_ID_MAP: an Anthropic-compatible gateway may name a model differently from the catalog."""

import pytest

from sandbox_runtime.harness.claude import upstream_model_id

ENV_VAR = "CLAUDE_MODEL_ID_MAP"


def test_passes_through_without_a_map() -> None:
    assert upstream_model_id("claude-sonnet-5-5", {}) == "claude-sonnet-5-5"


def test_maps_a_known_id() -> None:
    env = {ENV_VAR: '{"claude-sonnet-5-5": "anthropic/claude-sonnet-5.5"}'}
    assert upstream_model_id("claude-sonnet-5-5", env) == "anthropic/claude-sonnet-5.5"


def test_unmapped_id_passes_through() -> None:
    env = {ENV_VAR: '{"claude-sonnet-5-5": "x"}'}
    assert upstream_model_id("claude-haiku-5-5", env) == "claude-haiku-5-5"


def test_rejects_a_non_object_map() -> None:
    with pytest.raises(ValueError):
        upstream_model_id("claude-sonnet-5-5", {ENV_VAR: '["x"]'})


def test_rejects_a_non_string_value() -> None:
    with pytest.raises(ValueError):
        upstream_model_id("claude-sonnet-5-5", {ENV_VAR: '{"claude-sonnet-5-5": 5}'})
