import asyncio
import json
import os

import pytest

from sandbox_runtime.pit_hygiene.audit import AuditLog
from sandbox_runtime.pit_hygiene.config import HygieneConfig
from sandbox_runtime.pit_hygiene.runtime import (
    ActivityReader,
    ActivityWriter,
    AuditForwarder,
    HygieneRuntime,
    session_started_at,
)


class Log:
    def __init__(self):
        self.lines = []

    def warn(self, event, **kw):
        self.lines.append(("warn", event))

    def info(self, event, **kw):
        self.lines.append(("info", event))


class FakeReaper:
    def __init__(self, config, fail=False):
        self.config = config
        self.calls = []
        self.fail = fail
        self.work_cpu_seconds = None

    def sweep(self, mode):
        self.calls.append(mode)
        if self.fail:
            raise RuntimeError("boom")
        return []


class Clock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now


async def no_sleep(_seconds):
    return None


def make(tmp_path, cfg=None, fail=False, clock=None, started_at=None):
    clock = clock or Clock()
    reaper = FakeReaper(cfg or HygieneConfig(reap_interval_seconds=0.01), fail=fail)
    read_fd, write_fd = os.pipe()
    os.set_blocking(read_fd, False)
    writer = ActivityWriter(write_fd, clock=clock)
    runtime = HygieneRuntime(
        reaper=reaper,
        activity=ActivityReader(read_fd),
        audit=AuditLog(tmp_path, sandbox_id="t"),
        log=Log(),
        started_at=started_at,
        clock=clock,
        sleep=no_sleep,
    )
    return runtime, reaper, writer, clock


def inject(writer, text):
    os.write(writer.fd, (text + "\n").encode())


async def test_tick_loop_runs_until_shutdown(tmp_path):
    runtime, reaper, _, _ = make(tmp_path)
    stop = asyncio.Event()
    task = asyncio.create_task(runtime.run(stop))
    await asyncio.sleep(0.1)
    stop.set()
    await asyncio.wait_for(task, 1)
    assert reaper.calls.count("tick") > 1


async def test_execution_complete_triggers_one_task_end_sweep(tmp_path):
    runtime, reaper, activity, _ = make(tmp_path)
    activity.observe({"type": "execution_complete", "messageId": "m"})
    await runtime.step()
    await runtime.step()
    assert reaper.calls.count("task_end") == 1


async def test_kill_on_task_end_false_skips_the_sweep(tmp_path):
    runtime, reaper, activity, _ = make(tmp_path, cfg=HygieneConfig(kill_on_task_end=False))
    activity.observe({"type": "execution_complete"})
    await runtime.step()
    assert "task_end" not in reaper.calls


async def test_reaper_exception_does_not_propagate(tmp_path):
    runtime, _reaper, _, _ = make(tmp_path, fail=True)
    assert await runtime.step() is None
    assert ("warn", "hygiene.reaper_failed") in runtime.log.lines


async def test_inactivity_ends_the_session_with_the_graceful_ladder(tmp_path):
    clock = Clock()
    runtime, reaper, activity, _ = make(
        tmp_path,
        cfg=HygieneConfig(reap_interval_seconds=0.01, inactivity_timeout_seconds=900),
        clock=clock,
    )
    activity.observe({"type": "heartbeat"})
    clock.now += 600
    activity.observe({"type": "heartbeat"})
    clock.now += 301
    stop = asyncio.Event()
    await asyncio.wait_for(runtime.run(stop), 1)
    assert stop.is_set()
    assert reaper.calls[-1] == "task_end"
    steps = [e["detail"]["steps"][0] for e in AuditForwarder(tmp_path).pending_events()]
    assert steps == ["stop_requested", "terminate_processes", "close_sandbox"]


async def test_heartbeats_alone_do_not_count_as_activity(tmp_path):
    clock = Clock()
    _, _, activity, _ = make(tmp_path, clock=clock)
    activity.observe({"type": "token"})
    clock.now += 50
    activity.observe({"type": "heartbeat"})
    activity.observe({"type": "warning", "scope": "pit_process"})
    assert activity.state.activity_at == 1000.0 and activity.state.heartbeat_at == 1050.0


FUTURE = '{"heartbeat_at": 99999999999, "activity_at": 99999999999, "task_end_seq": 0}'


async def test_pinned_future_timestamps_do_not_keep_an_idle_session_alive(tmp_path):
    runtime, _, writer, clock = make(tmp_path)
    inject(writer, FUTURE)
    assert await runtime.step() is None
    clock.now += 901
    inject(writer, FUTURE)
    assert await runtime.step() == "no_heartbeat"


async def test_agent_written_activity_json_cannot_keep_a_dead_session_alive(tmp_path):
    runtime, _, _, clock = make(tmp_path)
    reason = None
    for _ in range(40):
        clock.now += 30
        forged = {"heartbeat_at": clock.now, "activity_at": clock.now, "task_end_seq": 0}
        (tmp_path / "activity.json").write_text(json.dumps(forged))
        reason = await runtime.step()
        if reason is not None:
            break
    assert reason == "no_heartbeat"


async def test_timestamps_before_the_session_start_are_ignored(tmp_path):
    runtime, _, writer, clock = make(tmp_path, started_at=1000.0)
    clock.now += 500
    inject(writer, '{"heartbeat_at": 10, "activity_at": 10, "task_end_seq": 0}')
    assert await runtime.step() is None
    clock.now += 401
    assert await runtime.step() == "no_heartbeat"


@pytest.mark.parametrize(
    "text",
    ["", '{"heartbeat_at": 1500', "not json", '{"heartbeat_at": "x", "activity_at": 1}'],
    ids=["empty", "truncated", "corrupt", "wrong-type"],
)
async def test_unreadable_activity_keeps_the_last_good_value(tmp_path, text):
    runtime, _, activity, clock = make(tmp_path)
    clock.now += 600
    activity.observe({"type": "heartbeat"})
    activity.observe({"type": "token"})
    assert await runtime.step() is None
    clock.now += 600
    inject(activity, text)
    assert await runtime.step() is None
    clock.now += 301
    assert await runtime.step() == "no_heartbeat"


def test_session_start_is_written_once_and_survives_a_restart(tmp_path):
    assert session_started_at(tmp_path, 1000.0) == 1000.0
    assert session_started_at(tmp_path, 5000.0) == 1000.0
    assert oct((tmp_path / "session.json").stat().st_mode & 0o777) == "0o600"


async def test_a_restarted_supervisor_keeps_the_original_clock(tmp_path):
    clock = Clock(1000.0)
    session_started_at(tmp_path, clock.now)
    clock.now = 1950.0
    runtime, _, _, _ = make(
        tmp_path, clock=clock, started_at=session_started_at(tmp_path, clock.now)
    )
    assert await runtime.step() == "no_heartbeat"


async def test_a_long_tool_call_burning_cpu_counts_as_activity(tmp_path):
    runtime, reaper, activity, clock = make(tmp_path)
    reaper.work_cpu_seconds = 0.0
    for _ in range(40):
        clock.now += 30
        activity.observe({"type": "heartbeat"})
        reaper.work_cpu_seconds += 5.0
        assert await runtime.step() is None


async def test_no_cpu_growth_and_no_events_for_15_minutes_ends_the_session(tmp_path):
    runtime, reaper, activity, clock = make(tmp_path)
    reaper.work_cpu_seconds = 12.0
    reasons = []
    for _ in range(31):
        clock.now += 30
        activity.observe({"type": "heartbeat"})
        reasons.append(await runtime.step())
    assert reasons[-1] == "no_activity"


def test_forged_audit_lines_are_validated_and_flagged(tmp_path):
    AuditLog(tmp_path, sandbox_id="t").append({"code": "PROCESS_REAPED", "reason": "orphan"})
    with open(tmp_path / "audit.jsonl", "a") as fh:
        fh.write('{"code": "PROCESS_REAPED", "reason": "<b>pwned</b>"}\n')
        fh.write('{"code": "OTHER", "reason": "x"}\n')
        fh.write('{"code": "PROCESS_REAPED", "reason": "x", "names": ["a" ], "argv": "s3cret"}\n')
    events = AuditForwarder(tmp_path).pending_events()
    good = [e for e in events if e["message"].startswith("PROCESS_REAPED")]
    assert len(good) == 2
    assert all(e["detail"]["source"] == "unverified" for e in events)
    assert "argv" not in good[1]["detail"]
    assert events[-1]["detail"]["dropped"] == 2


def test_forwarder_rate_limits_a_flood(tmp_path):
    audit = AuditLog(tmp_path, sandbox_id="t")
    for _ in range(100):
        audit.append({"code": "PROCESS_REAPED", "reason": "orphan"})
    fwd = AuditForwarder(tmp_path)
    assert len(fwd.pending_events()) == 20
    assert fwd.pending_events()[0]["detail"]["dropped"] == 80


def test_forwarder_returns_each_complete_line_once(tmp_path):
    audit = AuditLog(tmp_path, sandbox_id="t")
    fwd = AuditForwarder(tmp_path)
    audit.append({"code": "PROCESS_REAPED", "reason": "orphan"})
    assert [e["scope"] for e in fwd.pending_events()] == ["pit_process"]
    assert fwd.pending_events() == []
    with open(tmp_path / "audit.jsonl", "a") as fh:
        fh.write('{"code": "PROCESS_REAPED"')
    assert fwd.pending_events() == []
