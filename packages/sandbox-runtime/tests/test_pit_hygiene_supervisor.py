import asyncio

from sandbox_runtime.pit_hygiene.audit import AuditLog
from sandbox_runtime.pit_hygiene.config import HygieneConfig
from sandbox_runtime.pit_hygiene.runtime import ActivityFile, AuditForwarder, HygieneRuntime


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


def make(tmp_path, cfg=None, fail=False, clock=None):
    clock = clock or Clock()
    reaper = FakeReaper(cfg or HygieneConfig(reap_interval_seconds=0.01), fail=fail)
    activity = ActivityFile(tmp_path, clock=clock)
    runtime = HygieneRuntime(
        reaper=reaper,
        activity=activity,
        audit=AuditLog(tmp_path, sandbox_id="t"),
        log=Log(),
        clock=clock,
        sleep=no_sleep,
    )
    return runtime, reaper, activity, clock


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
    assert activity.read().stop_requested_at is not None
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
    act = activity.read()
    assert act.activity_at == 1000.0 and act.heartbeat_at == 1050.0


def test_forwarder_returns_each_complete_line_once(tmp_path):
    audit = AuditLog(tmp_path, sandbox_id="t")
    fwd = AuditForwarder(tmp_path)
    audit.append({"code": "PROCESS_REAPED", "reason": "orphan"})
    assert [e["scope"] for e in fwd.pending_events()] == ["pit_process"]
    assert fwd.pending_events() == []
    with open(tmp_path / "audit.jsonl", "a") as fh:
        fh.write('{"code": "PROCESS_REAPED"')
    assert fwd.pending_events() == []
