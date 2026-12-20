import contextlib
import json
import os
import signal
import subprocess
import sys
import time

import pytest

from sandbox_runtime.pit_hygiene.audit import AuditLog
from sandbox_runtime.pit_hygiene.config import HygieneConfig
from sandbox_runtime.pit_hygiene.procfs import Proc, ProcfsSource
from sandbox_runtime.pit_hygiene.reaper import Reaper

linux_only = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="needs /proc")


def leak_server(port: int) -> subprocess.Popen:
    return subprocess.Popen(
        [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return fh.read().rsplit(") ", 1)[1][0] != "Z"
    except OSError:
        return False


def cleanup(procs):
    for p in procs:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(p.pid, signal.SIGKILL)
        p.wait()


def make_reaper(tmp_path, source, baseline, **cfg):
    me = os.getpid()
    return Reaper(
        source=source,
        config=HygieneConfig(reap_grace_seconds=10, term_grace_seconds=2, **cfg),
        audit=AuditLog(tmp_path, sandbox_id="t"),
        supervisor_pid=me,
        bridge_pid=lambda: me,
        service_pids=frozenset(),
        baseline=baseline,
        hygiene_dir=tmp_path,
    )


class FakeSource:
    def __init__(self, rows):
        self.rows = rows

    def snapshot(self):
        return dict(self.rows)


def test_sweep_signals_the_group_and_audits_without_arguments(tmp_path):
    server = leak_server(18111)
    try:
        me = os.getpid()
        row = Proc(
            pid=server.pid,
            ppid=me,
            pgid=server.pid,
            sid=server.pid,
            name="python",
            cmdline=(sys.executable, "-m", "http.server", "18111", "--token=secret"),
            started_at=time.time(),
            cpu_seconds=0.0,
            rss_mib=12.0,
            listen_ports=frozenset({18111}),
        )
        reaper = make_reaper(tmp_path, FakeSource({server.pid: row}), frozenset())
        records = reaper.sweep("task_end")
        assert server.wait(timeout=5) == -signal.SIGTERM
        assert [r["code"] for r in records] == ["PROCESS_REAPED"]
        assert records[0]["steps"][0] == "sigterm"
        assert records[0]["pids"] == [server.pid]
        text = (tmp_path / "audit.jsonl").read_text()
        assert "secret" not in text and "http.server" not in text
        assert json.loads(text.splitlines()[0])["sandbox_id"] == "t"
    finally:
        cleanup([server])


def test_event_wraps_the_record_as_a_pit_process_warning():
    event = AuditLog.event({"code": "PROCESS_REAPED", "reason": "orphan"})
    assert event["type"] == "warning" and event["scope"] == "pit_process"
    assert event["message"] == "PROCESS_REAPED: orphan (unverified source)"


@linux_only
def test_task_end_sweep_kills_leaked_servers_and_spares_protected(tmp_path):
    keeper = subprocess.Popen(["sleep", "300"], start_new_session=True)
    leaks = [leak_server(18101), leak_server(18102), leak_server(18103)]
    time.sleep(0.5)
    baseline = frozenset(ProcfsSource().snapshot()) - {p.pid for p in leaks}
    reaper = make_reaper(tmp_path, ProcfsSource(), baseline)
    try:
        records = reaper.sweep("task_end")
        time.sleep(0.5)
        assert [alive(p.pid) for p in leaks] == [False, False, False]
        assert alive(keeper.pid)
        assert {r["code"] for r in records} == {"PROCESS_REAPED"}
        lines = (tmp_path / "audit.jsonl").read_text().splitlines()
        assert len(lines) == len(records) >= 3
    finally:
        cleanup([*leaks, keeper])


@linux_only
def test_an_orphan_started_after_the_baseline_is_killed(tmp_path):
    baseline = frozenset(ProcfsSource().snapshot())
    out = subprocess.run(
        ["sh", "-c", "setsid sleep 300 >/dev/null 2>&1 & echo $!"],
        capture_output=True,
        text=True,
        check=True,
    )
    orphan = int(out.stdout.strip())
    time.sleep(0.3)
    reaper = make_reaper(tmp_path, ProcfsSource(), baseline)
    try:
        reaper.sweep("task_end")
        time.sleep(0.5)
        assert not alive(orphan)
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.kill(orphan, signal.SIGKILL)
