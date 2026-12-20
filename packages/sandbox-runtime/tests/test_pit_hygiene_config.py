import json

from sandbox_runtime.pit_hygiene.config import HygieneConfig, load_config


def test_defaults_when_env_missing():
    cfg = load_config({})
    assert cfg == HygieneConfig()
    assert cfg.process_max_lifetime_seconds == 900
    assert cfg.max_dev_servers == 2
    assert cfg.max_browsers == 1
    assert cfg.kill_on_task_end is True
    assert cfg.inactivity_timeout_seconds == 900
    assert cfg.stop_grace_seconds == 60
    assert cfg.term_grace_seconds == 15


def test_repo_entry_overrides_defaults():
    env = {
        "REPO_OWNER": "Acme",
        "REPO_NAME": "App",
        "PIT_HYGIENE": json.dumps(
            {
                "acme/app": {
                    "processMaxLifetimeSeconds": 600,
                    "maxDevServers": 1,
                    "inactivityTimeoutSeconds": 1200,
                    "stopGraceSeconds": 30,
                }
            }
        ),
    }
    cfg = load_config(env)
    assert cfg.process_max_lifetime_seconds == 600
    assert cfg.max_dev_servers == 1
    assert cfg.max_browsers == 1
    assert cfg.inactivity_timeout_seconds == 1200
    assert cfg.stop_grace_seconds == 30


def test_malformed_value_falls_back_to_defaults():
    env = {"REPO_OWNER": "a", "REPO_NAME": "b", "PIT_HYGIENE": "{not json"}
    assert load_config(env) == HygieneConfig()


def test_out_of_range_value_is_clamped_to_default():
    env = {
        "REPO_OWNER": "a",
        "REPO_NAME": "b",
        "PIT_HYGIENE": json.dumps({"a/b": {"maxDevServers": -3, "inactivityTimeoutSeconds": 5}}),
    }
    cfg = load_config(env)
    assert cfg.max_dev_servers == 2
    assert cfg.inactivity_timeout_seconds == 900
