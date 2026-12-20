from dataclasses import replace

import pytest

from sandbox_runtime.pit_hygiene.config import HygieneConfig
from sandbox_runtime.pit_hygiene.procfs import Proc
from sandbox_runtime.pit_hygiene.reaper import Context, decide, inactivity_reason
from sandbox_runtime.pit_hygiene.registry import Entry

NOW = 10_000.0


AGENT_UID = 1000


def p(
    pid,
    ppid,
    name,
    cmd=None,
    started=NOW - 600,
    pgid=None,
    rss=10.0,
    ports=(),
    cpu=0.0,
    exe="",
    uid=AGENT_UID,
):
    return Proc(
        pid=pid,
        ppid=ppid,
        pgid=pgid or pid,
        sid=pgid or pid,
        name=name,
        cmdline=tuple(cmd or [name]),
        started_at=started,
        cpu_seconds=cpu,
        rss_mib=rss,
        listen_ports=frozenset(ports),
        exe=exe,
        uid=uid,
    )


def fake_sandbox():
    rows = [
        p(1, 0, "init"),
        p(10, 1, "python", ["python", "-m", "sandbox_runtime.entrypoint"], started=NOW - 5000),
        p(11, 10, "python", ["python", "-m", "sandbox_runtime.bridge"], started=NOW - 5000),
        p(12, 11, "claude", ["claude"], started=NOW - 5000),
        p(13, 12, "bash", ["bash", "-c", "tool call"], started=NOW - 1),
        p(14, 10, "code-server", ["code-server"], started=NOW - 5000, ports=(8080,)),
        p(20, 1, "node", ["node", "vite"], started=NOW - 700, ports=(5173,), rss=300),
        p(21, 1, "node", ["node", "wrangler", "dev"], started=NOW - 700, ports=(8787,), rss=300),
        p(
            22,
            21,
            "workerd",
            ["workerd", "serve"],
            started=NOW - 700,
            pgid=21,
            ports=(8788,),
            rss=400,
        ),
        p(23, 1, "chrome", ["chrome", "--headless"], started=NOW - 700, rss=500),
        p(24, 12, "git", ["/usr/bin/git", "push"], started=NOW - 700, exe="/usr/bin/git"),
    ]
    return {r.pid: r for r in rows}


CTX = Context(
    supervisor_pid=10,
    bridge_pid=11,
    harness_pid=12,
    service_pids=frozenset({14}),
    baseline=frozenset({1, 10, 11, 12, 14}),
    registry=(),
    now=NOW,
    cpu_rate_cores=0.0,
    cpu_over_seconds=0.0,
    own_pid=999,
    uid=AGENT_UID,
)


def killed_pids(kills, code=None):
    return {pid for k in kills if code is None or k.code == code for pid in k.pids}


def test_task_end_kills_every_leak_and_spares_the_allowlist():
    kills = decide(fake_sandbox(), HygieneConfig(), CTX, mode="task_end")
    killed = killed_pids(kills)
    assert killed == {20, 21, 22, 23}
    assert not killed & {1, 10, 11, 12, 13, 14, 24}
    assert all(k.code == "PROCESS_REAPED" for k in kills)


def test_a_copied_binary_named_gh_with_a_port_is_reaped():
    rows = fake_sandbox()
    rows[57] = p(57, 12, "gh", ["gh", "serve"], started=NOW - 700, ports=(8443,), exe="/tmp/gh")
    assert 57 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_a_git_named_binary_outside_the_system_path_is_reaped():
    rows = fake_sandbox()
    rows[58] = p(
        58, 12, "git-x", ["git-x", "serve"], started=NOW - 700, ports=(8444,), exe="/tmp/git-x"
    )
    assert 58 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_a_system_gh_owned_by_another_uid_is_not_exempt():
    rows = fake_sandbox()
    rows[59] = p(
        59, 12, "gh", ["gh", "serve"], started=NOW - 700, ports=(8445,), exe="/usr/bin/gh", uid=0
    )
    assert 59 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_an_orphaned_system_git_is_not_exempt():
    rows = fake_sandbox()
    rows[60] = p(60, 1, "git", ["git", "fetch"], started=NOW - 700, exe="/usr/bin/git")
    assert 60 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_task_end_kills_a_server_still_under_the_harness():
    rows = fake_sandbox()
    rows[30] = p(
        30, 12, "python", ["python", "-m", "http.server", "8000"], started=NOW - 5, ports=(8000,)
    )
    assert 30 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_tick_kills_orphans_after_grace_only():
    young = fake_sandbox()
    young[20] = p(20, 1, "node", ["node", "vite"], started=NOW - 30, ports=(5173,))
    killed = killed_pids(decide(young, HygieneConfig(), CTX, mode="tick"))
    assert 20 not in killed
    assert {21, 22, 23} <= killed


def test_tick_spares_a_registered_process_inside_its_lifetime():
    ctx = replace(
        CTX,
        registry=(
            Entry(
                name="web",
                port=5173,
                pid=20,
                pgid=20,
                started_at=NOW - 700,
                max_lifetime_seconds=900,
                command="vite",
            ),
        ),
    )
    assert 20 not in killed_pids(decide(fake_sandbox(), HygieneConfig(), ctx, mode="tick"))


def test_tick_kills_a_registered_process_past_its_lifetime():
    ctx = replace(
        CTX,
        registry=(
            Entry(
                name="web",
                port=5173,
                pid=20,
                pgid=20,
                started_at=NOW - 700,
                max_lifetime_seconds=600,
                command="vite",
            ),
        ),
    )
    kills = decide(fake_sandbox(), HygieneConfig(), ctx, mode="tick")
    assert next(k for k in kills if 20 in k.pids).reason == "lifetime_exceeded:web"


def test_workerd_dies_with_its_wrangler_group():
    kills = decide(fake_sandbox(), HygieneConfig(), CTX, mode="task_end")
    group = next(k for k in kills if 21 in k.pids)
    assert group.pids >= {21, 22} and group.pgid == 21


def test_dev_server_cap_kills_oldest_servers_even_inside_lifetime():
    rows = fake_sandbox()
    for i, pid in enumerate((30, 31, 32)):
        rows[pid] = p(
            pid,
            12,
            "node",
            ["node", "vite", f"--port={6000 + i}"],
            started=NOW - 100 * (3 - i),
            ports=(6000 + i,),
        )
    ctx = replace(CTX, baseline=frozenset({1, 10, 11, 12, 14, 20, 21, 22, 23, 24}))
    kills = decide(rows, HygieneConfig(max_dev_servers=2), ctx, mode="tick")
    assert killed_pids(kills, "PROCESS_BUDGET_EXCEEDED") == {30}


def test_memory_budget_kills_the_largest_group():
    rows = fake_sandbox()
    rows[40] = p(40, 12, "node", ["node", "build"], started=NOW - 10, rss=4000)
    ctx = replace(CTX, baseline=frozenset(rows) - {40})
    kills = decide(rows, HygieneConfig(agent_memory_mib=3072), ctx, mode="tick")
    assert 40 in killed_pids(kills, "PROCESS_BUDGET_EXCEEDED")


def test_cpu_breach_kills_the_top_cpu_group():
    rows = fake_sandbox()
    rows[41] = p(41, 1, "node", ["node", "spin"], started=NOW - 200, cpu=900.0)
    rows[42] = p(42, 12, "node", ["node", "build"], started=NOW - 200, cpu=5000.0)
    ctx = replace(
        CTX,
        baseline=frozenset(rows) - {41, 42},
        cpu_rate_cores=3.0,
        cpu_over_seconds=61.0,
    )
    cfg = HygieneConfig(agent_cpu_cores=1.5, cpu_breach_seconds=60, reap_grace_seconds=600)
    kills = decide(rows, cfg, ctx, mode="tick")
    assert killed_pids(kills, "PROCESS_BUDGET_EXCEEDED") == {41}


@pytest.mark.parametrize(
    "cmd",
    [
        ["node", "/workspace/leak.js", "--note=mcp"],
        ["node", "server.js", "code-server"],
        ["python", "-m", "http.server", "sandbox_runtime.bridge", "pit-run", "ttyd"],
        ["/tmp/mcp-server", "--port", "9000"],
    ],
)
def test_allowlisted_words_in_argv_do_not_protect_a_leak(cmd):
    rows = fake_sandbox()
    rows[50] = p(50, 1, "node", cmd, started=NOW - 700, ports=(9000,))
    assert 50 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_a_service_name_only_protects_a_direct_child_of_the_supervisor():
    rows = fake_sandbox()
    rows[51] = p(51, 1, "Xvfb", ["Xvfb", ":99"], started=NOW - 700, ports=(6099,))
    rows[52] = p(52, 10, "Xvfb", ["Xvfb", ":98"], started=NOW - 700, ports=(6098,))
    rows[53] = p(53, 52, "fluxbox", ["fluxbox"], started=NOW - 700, ports=(6097,))
    killed = killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))
    assert 51 in killed and not killed & {52, 53}


def test_the_real_exe_wins_over_a_spoofed_argv0():
    rows = fake_sandbox()
    rows[54] = replace(
        p(54, 1, "node", ["/usr/bin/git", "serve"], started=NOW - 700, ports=(7000,)),
        exe="/usr/bin/node",
    )
    assert 54 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_the_harness_mcp_server_is_protected_by_parent_and_module():
    rows = fake_sandbox()
    mcp = ["python3", "-m", "sandbox_runtime.harness.oi_mcp_server", "--session-id", "s"]
    rows[55] = p(55, 12, "python3", mcp, started=NOW - 700, ports=(7001,))
    rows[56] = p(56, 1, "python3", mcp, started=NOW - 700, ports=(7002,))
    killed = killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))
    assert 55 not in killed and 56 in killed


def test_a_registry_entry_for_a_reused_pid_is_not_trusted():
    entry = Entry(
        name="web",
        port=5173,
        pid=20,
        pgid=20,
        started_at=NOW - 5000,
        max_lifetime_seconds=900,
        command="vite",
    )
    ctx = replace(CTX, registry=(entry,))
    rows = fake_sandbox()
    rows[20] = p(20, 12, "node", ["node", "build"], started=NOW - 700)
    assert 20 not in killed_pids(decide(rows, HygieneConfig(), ctx, mode="tick"))


def test_never_kills_itself_or_its_children():
    rows = fake_sandbox()
    rows[999] = p(
        999, 12, "python", ["python", "-m", "sandbox_runtime.supervisor"], started=NOW - 900
    )
    rows[1000] = p(1000, 999, "ps", ["ps"], started=NOW - 900)
    killed = killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))
    assert not killed & {999, 1000}


def test_inactivity_needs_heartbeat_or_activity_silence():
    cfg = HygieneConfig(inactivity_timeout_seconds=900)
    assert inactivity_reason(NOW, last_heartbeat=NOW - 10, last_activity=NOW - 10, cfg=cfg) is None
    assert (
        inactivity_reason(NOW, last_heartbeat=NOW - 900, last_activity=NOW - 10, cfg=cfg)
        == "no_heartbeat"
    )
    assert (
        inactivity_reason(NOW, last_heartbeat=NOW - 10, last_activity=NOW - 901, cfg=cfg)
        == "no_activity"
    )


def _allowlisted(pid, ppid, started=NOW - 30, pgid=None, exe="/usr/bin/git", cmd=None):
    return p(pid, ppid, "git", cmd or [exe, "push"], started=started, pgid=pgid, exe=exe)


@pytest.mark.parametrize("mode", ["task_end", "tick"])
def test_bridge_owned_allowlisted_git_survives(mode):
    rows = fake_sandbox()
    rows[70] = _allowlisted(70, 11)
    assert 70 not in killed_pids(decide(rows, HygieneConfig(), CTX, mode=mode))


@pytest.mark.parametrize("mode", ["task_end", "tick"])
def test_supervisor_owned_allowlisted_git_survives(mode):
    rows = fake_sandbox()
    rows[71] = _allowlisted(71, 10)
    assert 71 not in killed_pids(decide(rows, HygieneConfig(), CTX, mode=mode))


def test_harness_owned_allowlisted_git_survives_tick_after_grace():
    rows = fake_sandbox()
    rows[72] = _allowlisted(72, 12, started=NOW - 700)
    assert 72 not in killed_pids(decide(rows, HygieneConfig(), CTX, mode="tick"))


def test_allowlisted_git_outside_every_anchor_is_an_orphan_after_grace():
    rows = fake_sandbox()
    rows[73] = p(73, 1, "bash", ["bash", "-c", "x"], started=NOW - 700)
    rows[74] = _allowlisted(74, 73, started=NOW - 700)
    assert 74 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="tick"))
    assert 74 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))


def test_orphan_allowlisted_git_inside_grace_is_spared_by_tick():
    rows = fake_sandbox()
    rows[75] = _allowlisted(75, 1, started=NOW - 30)
    assert 75 not in killed_pids(decide(rows, HygieneConfig(), CTX, mode="tick"))


def test_allowlisted_git_is_not_browser_matched_by_its_argv():
    rows = fake_sandbox()
    rows[76] = _allowlisted(76, 1, started=NOW - 30, cmd=["/usr/bin/git", "clone", "chrome.git"])
    kills = decide(rows, HygieneConfig(max_browsers=0), CTX, mode="tick")
    assert 76 not in killed_pids(kills)


def test_memory_budget_exemption_is_per_pid_not_per_process_group():
    rows = fake_sandbox()
    rows[77] = _allowlisted(77, 11, pgid=80)
    rows[78] = p(78, 12, "python", ["python", "build.py"], started=NOW - 10, pgid=80, rss=4000)
    ctx = replace(CTX, baseline=frozenset(rows) - {78})
    kills = decide(rows, HygieneConfig(agent_memory_mib=3072), ctx, mode="tick")
    budget = next(k for k in kills if 78 in k.pids)
    assert budget.code == "PROCESS_BUDGET_EXCEEDED"
    assert 77 not in killed_pids(kills)
    assert budget.pgid is None and budget.pids == frozenset({78})


def test_a_listening_allowlisted_process_under_the_bridge_is_still_reaped_at_task_end():
    rows = fake_sandbox()
    rows[79] = p(
        79, 11, "gh", ["/usr/bin/gh", "serve"], started=NOW - 700, ports=(8600,), exe="/usr/bin/gh"
    )
    assert 79 in killed_pids(decide(rows, HygieneConfig(), CTX, mode="task_end"))
