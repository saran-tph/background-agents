import json
from pathlib import Path

from sandbox_runtime.harness.claude_env import ClaudeAuthMode, ClaudeCredential, harness_env
from sandbox_runtime.harness.pit_trace import (
    CUSTOM_HEADERS_ENV_VAR,
    session_trace_id,
    trace_headers,
)

SESSION = json.dumps({"session_id": "scratch-1", "repo_owner": "acme", "repo_name": "web"})


def _headers(value: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in value.split("\n"):
        name, _, rest = line.partition(": ")
        out[name] = rest
    return out


def test_session_trace_id_matches_the_typescript_vectors() -> None:
    assert session_trace_id("scratch-1") == "1bc5ec2d606aaa096077b88ba5c793e2"
    assert session_trace_id("sess-abc") == "b0bba3d08b8ec29ebaafa4e8bde840f0"


def test_off_without_a_trace_context() -> None:
    assert trace_headers({"SESSION_CONFIG": SESSION}) == {}


def test_off_without_a_session_id() -> None:
    assert trace_headers({"PIT_TRACE_CONTEXT": '{"role":"fixer"}', "SESSION_CONFIG": "{}"}) == {}


def test_off_on_malformed_json() -> None:
    assert trace_headers({"PIT_TRACE_CONTEXT": "{nope", "SESSION_CONFIG": SESSION}) == {}


def test_sends_group_as_session_id_and_identity_as_trace_metadata() -> None:
    env = {
        "PIT_TRACE_CONTEXT": json.dumps(
            {"role": "fixer", "group": "C0ACMEWEB1:1765998000.000100", "branch": "pit/fix-ab12cd"}
        ),
        "SESSION_CONFIG": SESSION,
    }
    headers = _headers(trace_headers(env)[CUSTOM_HEADERS_ENV_VAR])
    assert headers["x-session-id"] == "C0ACMEWEB1:1765998000.000100"
    trace = json.loads(headers["x-openrouter-trace"])
    assert trace == {
        "trace_id": "1bc5ec2d606aaa096077b88ba5c793e2",
        "trace_name": "pit:fixer",
        "pit_session": "scratch-1",
        "pit_group": "C0ACMEWEB1:1765998000.000100",
        "pit_role": "fixer",
        "pit_repo": "acme/web",
        "pit_branch": "pit/fix-ab12cd",
    }


def test_group_falls_back_to_the_session_id() -> None:
    env = {"PIT_TRACE_CONTEXT": '{"role":"fixer"}', "SESSION_CONFIG": SESSION}
    assert _headers(trace_headers(env)[CUSTOM_HEADERS_ENV_VAR])["x-session-id"] == "scratch-1"


def test_values_are_sanitised_and_unknown_keys_dropped() -> None:
    env = {
        "PIT_TRACE_CONTEXT": json.dumps(
            {
                "role": "reviewer",
                "pr": 12,
                "part": "2",
                "branch": 'x"\r\nInjected: 1',
                "ticket": "secret text",
                "group": "G " + "a" * 400,
            }
        ),
        "SESSION_CONFIG": SESSION,
    }
    value = trace_headers(env)[CUSTOM_HEADERS_ENV_VAR]
    assert "\r" not in value and value.count("\n") == 1
    trace = json.loads(_headers(value)["x-openrouter-trace"])
    assert (
        trace["pit_pr"] == "12"
        and trace["pit_part"] == "2"
        and trace["pit_branch"] == "xInjected:1"
    )
    assert "ticket" not in trace and "pit_ticket" not in trace
    assert len(_headers(value)["x-session-id"]) == 200


def test_keeps_other_custom_headers_and_replaces_ours() -> None:
    env = {
        "PIT_TRACE_CONTEXT": '{"role":"fixer"}',
        "SESSION_CONFIG": SESSION,
        CUSTOM_HEADERS_ENV_VAR: "X-Other: 1\nx-session-id: stale",
    }
    lines = trace_headers(env)[CUSTOM_HEADERS_ENV_VAR].split("\n")
    assert lines[0] == "X-Other: 1"
    assert sum(1 for line in lines if line.lower().startswith("x-session-id")) == 1


def test_harness_env_carries_the_headers_and_never_overrides_credentials() -> None:
    credential = ClaudeCredential(ClaudeAuthMode.API_KEY, {"ANTHROPIC_API_KEY": "k"})
    env = {"PIT_TRACE_CONTEXT": '{"role":"fixer"}', "SESSION_CONFIG": SESSION}
    out = harness_env(Path("/tmp/cfg"), credential, env)
    assert out[CUSTOM_HEADERS_ENV_VAR].startswith("x-session-id: ")
    assert out["ANTHROPIC_API_KEY"] == "k"
    assert CUSTOM_HEADERS_ENV_VAR not in harness_env(Path("/tmp/cfg"), credential, {})
