from src.sandbox.launch_policy import (
    apply_pit_caps,
    effective_timeout_kwargs,
    launch_kwargs,
    parse_launch,
)

CAPS = {"PIT_SANDBOX_CPU_LIMIT_CORES": "2", "PIT_SANDBOX_MEMORY_LIMIT_MIB": "4096"}


def test_no_caps_leaves_launch_unchanged():
    assert apply_pit_caps(parse_launch("modal", {}), {}) == parse_launch("modal", {})


def test_caps_set_the_default_limit_when_the_session_gave_none():
    big = {"PIT_SANDBOX_CPU_LIMIT_CORES": "8", "PIT_SANDBOX_MEMORY_LIMIT_MIB": "16384"}
    kw = launch_kwargs(apply_pit_caps(parse_launch("modal", {}), big))
    assert kw["cpu"] == (0.125, 2.0)
    assert kw["memory"] == (128, 4096)


def test_session_settings_choose_the_limit_under_the_cap():
    settings = {"cpuLimitCores": 1, "memoryLimitMib": 2048}
    launch = apply_pit_caps(parse_launch("modal", settings), CAPS)
    assert launch.cpu_limit_cores == 1 and launch.memory_limit_mib == 2048


def test_env_caps_clamp_a_larger_request_from_settings():
    settings = {"cpuCores": 4, "cpuLimitCores": 8, "memoryMib": 16384, "memoryLimitMib": 32768}
    launch = apply_pit_caps(parse_launch("modal", settings), CAPS)
    assert launch.cpu_limit_cores == 2 and launch.cpu_cores == 2
    assert launch.memory_limit_mib == 4096 and launch.memory_mib == 4096


def test_vm_backend_is_left_alone():
    launch = parse_launch("modal-vm", {})
    assert apply_pit_caps(launch, CAPS) == launch


def test_ttl_is_capped_and_idle_is_optional():
    assert effective_timeout_kwargs(7200, {"PIT_SANDBOX_MAX_SECONDS": "3600"}) == {"timeout": 3600}
    assert effective_timeout_kwargs(1800, {"PIT_SANDBOX_MAX_SECONDS": "3600"}) == {"timeout": 1800}
    assert effective_timeout_kwargs(7200, {}) == {"timeout": 7200}
    both = {"PIT_SANDBOX_MAX_SECONDS": "3600", "PIT_SANDBOX_IDLE_TIMEOUT_SECONDS": "1800"}
    assert effective_timeout_kwargs(7200, both) == {"timeout": 3600, "idle_timeout": 1800}
    assert effective_timeout_kwargs(7200, {"PIT_SANDBOX_MAX_SECONDS": "x"}) == {"timeout": 7200}


def test_hygiene_always_keeps_the_hard_ttl_backstop():
    assert effective_timeout_kwargs(7200, {"PIT_HYGIENE": "{}"}) == {"timeout": 3600}
    raised = {"PIT_HYGIENE": "{}", "PIT_SANDBOX_MAX_SECONDS": "86400"}
    assert effective_timeout_kwargs(7200, raised) == {"timeout": 3600}
    lowered = {"PIT_HYGIENE": "{}", "PIT_SANDBOX_MAX_SECONDS": "1800"}
    assert effective_timeout_kwargs(7200, lowered) == {"timeout": 1800}
