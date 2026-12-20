import pytest

from sandbox_runtime.pit_redact import PLACEHOLDER, redact_in_place, redact_text, secret_values
from tests.event_forwarder_fakes import make_forwarder, open_ws, sent_events


def test_secret_values_take_long_values_of_secret_named_vars_longest_first() -> None:
    env = {
        "OPENROUTER_API_KEY": "sk-or-v1-abcdef123456",
        "GITHUB_TOKEN": "ghp_1234567890",
        "SHORT_SECRET": "abc",
        "NODE_ENV": "production-mode",
        "PATH": "/usr/bin:/bin",
    }
    assert secret_values(env) == ["sk-or-v1-abcdef123456", "ghp_1234567890"]


def test_redact_text_replaces_every_occurrence() -> None:
    assert redact_text("a SECRETVALUE b SECRETVALUE", ["SECRETVALUE"]) == f"a {PLACEHOLDER} b {PLACEHOLDER}"
    assert redact_text("nothing here", ["SECRETVALUE"]) == "nothing here"


def test_redact_in_place_walks_nested_events() -> None:
    event = {"type": "tool_call", "args": {"cmd": "echo SECRETVALUE"}, "lines": ["x", "SECRETVALUE"], "n": 3}
    redact_in_place(event, ["SECRETVALUE"])
    assert event == {
        "type": "tool_call",
        "args": {"cmd": f"echo {PLACEHOLDER}"},
        "lines": ["x", PLACEHOLDER],
        "n": 3,
    }


@pytest.mark.asyncio
async def test_event_forwarder_redacts_secret_env_values_before_sending(monkeypatch) -> None:
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-v1-abcdef123456")
    forwarder = make_forwarder()
    ws = open_ws()
    await forwarder.bind(ws)

    await forwarder.send({"type": "token", "content": "key sk-or-v1-abcdef123456 leaked"})

    [event] = sent_events(ws)
    assert event["content"] == f"key {PLACEHOLDER} leaked"
