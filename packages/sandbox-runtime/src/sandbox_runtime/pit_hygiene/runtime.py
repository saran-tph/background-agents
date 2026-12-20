from __future__ import annotations

import asyncio
import json
import math
import os
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

from .audit import AuditLog
from .config import HygieneConfig, load_config
from .private import create_once, read_private, secure_dir
from .procfs import ProcfsSource
from .reaper import Mode, Reaper, inactivity_reason
from .run_cli import DEFAULT_HYGIENE_DIR

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Mapping

MAX_FORWARDED_PER_CALL = 20
MAX_AUDIT_LINE_BYTES = 4096
ACTIVITY_FD_ENV = "PIT_ACTIVITY_FD"
MAX_ACTIVITY_LINE_BYTES = 256
MAX_ACTIVITY_DRAIN_BYTES = 1 << 20
_ACTIVITY_KEYS = frozenset({"heartbeat_at", "activity_at", "task_end_seq"})


@dataclass(frozen=True)
class Activity:
    heartbeat_at: float
    activity_at: float
    task_end_seq: int


def _time(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v >= 0


def parse_activity(raw: Any) -> Activity | None:
    if not isinstance(raw, dict) or set(raw) != _ACTIVITY_KEYS:
        return None
    hb, act, seq = raw["heartbeat_at"], raw["activity_at"], raw["task_end_seq"]
    if not (_time(hb) and _time(act)):
        return None
    if not isinstance(seq, int) or isinstance(seq, bool) or seq < 0:
        return None
    return Activity(float(hb), float(act), seq)


class ActivityWriter:
    """Bridge side: keeps liveness in memory and mirrors each change down a pipe."""

    def __init__(self, fd: int | None, clock: Callable[[], float] = time.time) -> None:
        self._fd = fd
        self._clock = clock
        now = clock()
        self._state = Activity(heartbeat_at=now, activity_at=now, task_end_seq=0)

    @property
    def fd(self) -> int | None:
        return self._fd

    @property
    def state(self) -> Activity:
        return self._state

    def observe(self, event: dict[str, Any]) -> None:
        now = self._clock()
        cur = self._state
        kind = event.get("type")
        if kind == "heartbeat":
            cur = Activity(now, cur.activity_at, cur.task_end_seq)
        elif event.get("scope") != "pit_process":
            seq = cur.task_end_seq + (1 if kind == "execution_complete" else 0)
            cur = Activity(cur.heartbeat_at, now, seq)
        else:
            return
        self._state = cur
        if self._fd is not None:
            line = json.dumps(
                {
                    "heartbeat_at": cur.heartbeat_at,
                    "activity_at": cur.activity_at,
                    "task_end_seq": cur.task_end_seq,
                }
            )
            os.write(self._fd, (line + "\n").encode())


class ActivityReader:
    """Supervisor side: drains the pipe the bridge writes; the agent never touches a file."""

    def __init__(self, fd: int | None) -> None:
        self._fd = fd
        self._partial = b""

    def drain(self) -> list[Activity]:
        if self._fd is None:
            return []
        chunks: list[bytes] = []
        pulled = 0
        while pulled < MAX_ACTIVITY_DRAIN_BYTES:
            try:
                data = os.read(self._fd, 4096)
            except OSError:
                break
            if not data:
                break
            chunks.append(data)
            pulled += len(data)
        *lines, self._partial = (self._partial + b"".join(chunks)).split(b"\n")
        if len(self._partial) > MAX_ACTIVITY_LINE_BYTES:
            self._partial = b""
        out: list[Activity] = []
        for line in lines:
            if not line or len(line) > MAX_ACTIVITY_LINE_BYTES:
                continue
            try:
                activity = parse_activity(json.loads(line))
            except ValueError:
                continue
            if activity is not None:
                out.append(activity)
        return out


def activity_writer(env: Mapping[str, str]) -> ActivityWriter:
    raw = env.get(ACTIVITY_FD_ENV, "")
    return ActivityWriter(int(raw) if raw.isdigit() else None)


def session_started_at(directory: Path, now: float) -> float:
    path = secure_dir(directory) / "session.json"
    if create_once(path, json.dumps({"started_at": now})):
        return now
    try:
        value = json.loads(read_private(path, limit=256))["started_at"]
    except (OSError, ValueError, KeyError, TypeError):
        return now
    return float(value) if _time(value) and value <= now else now


class AuditForwarder:
    def __init__(self, directory: Path) -> None:
        self._file = Path(directory) / "audit.jsonl"
        self._offset = 0
        self._dropped = 0

    def _drain(self) -> list[str]:
        try:
            chunk = read_private(self._file, offset=self._offset).decode(errors="replace")
        except OSError:
            return []
        complete, _, _ = chunk.rpartition("\n")
        if not complete:
            return []
        self._offset += len(complete.encode()) + 1
        return complete.splitlines()

    def pending_events(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for line in self._drain():
            record = None
            if len(line) <= MAX_AUDIT_LINE_BYTES:
                try:
                    record = AuditLog.validate(json.loads(line))
                except ValueError:
                    record = None
            if record is None or len(out) >= MAX_FORWARDED_PER_CALL:
                self._dropped += 1
                continue
            out.append(AuditLog.event(record))
        if self._dropped and len(out) < MAX_FORWARDED_PER_CALL:
            out.append(
                {
                    "type": "warning",
                    "scope": "pit_process",
                    "message": f"PIT_AUDIT_DROPPED: {self._dropped} audit lines rejected",
                    "detail": {"dropped": self._dropped, "source": "unverified"},
                }
            )
            self._dropped = 0
        return out


class Sweeper(Protocol):
    config: HygieneConfig
    work_cpu_seconds: float | None

    def sweep(self, mode: Mode) -> list[dict[str, Any]]: ...


class HygieneRuntime:
    def __init__(
        self,
        *,
        reaper: Sweeper,
        activity: ActivityReader,
        audit: AuditLog,
        log: Any,
        started_at: float | None = None,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._reaper = reaper
        self._activity = activity
        self._audit = audit
        self.log = log
        self._clock = clock
        self._sleep = sleep
        start = clock() if started_at is None else started_at
        self._good = Activity(heartbeat_at=start, activity_at=start, task_end_seq=0)
        self._task_end_seq = 0
        self._work_cpu: float | None = None

    @property
    def config(self) -> HygieneConfig:
        return self._reaper.config

    async def _sweep(self, mode: Mode) -> None:
        try:
            await asyncio.to_thread(self._reaper.sweep, mode)
        except Exception as error:
            self.log.warn("hygiene.reaper_failed", exc=error, mode=mode)

    def _accept(self, now: float) -> Activity:
        def advance(old: float, new: float) -> float:
            return new if old <= new <= now else old

        good = self._good
        for raw in self._activity.drain():
            good = Activity(
                heartbeat_at=advance(good.heartbeat_at, raw.heartbeat_at),
                activity_at=advance(good.activity_at, raw.activity_at),
                task_end_seq=max(good.task_end_seq, raw.task_end_seq),
            )
        self._good = good
        return good

    def _note_work(self, now: float) -> None:
        cpu = self._reaper.work_cpu_seconds
        if cpu is None:
            return
        prev, self._work_cpu = self._work_cpu, cpu
        if prev is not None and cpu - prev >= self.config.activity_cpu_seconds:
            self._good = replace(self._good, activity_at=max(self._good.activity_at, now))

    async def step(self) -> str | None:
        now = self._clock()
        act = self._accept(now)
        if act.task_end_seq > self._task_end_seq:
            self._task_end_seq = act.task_end_seq
            if self.config.kill_on_task_end:
                await self._sweep("task_end")
        await self._sweep("tick")
        self._note_work(now)
        act = self._good
        return inactivity_reason(
            now, last_heartbeat=act.heartbeat_at, last_activity=act.activity_at, cfg=self.config
        )

    def _record(self, step: str, reason: str) -> None:
        self._audit.append(
            {
                "mode": "session_end",
                "code": "PROCESS_REAPED",
                "reason": f"inactive:{reason}",
                "steps": [step],
                "pids": [],
                "names": [],
            }
        )

    async def end_session(self, reason: str, shutdown_event: asyncio.Event) -> None:
        self.log.info("hygiene.session_inactive", reason=reason)
        self._record("stop_requested", reason)
        await self._sleep(self.config.stop_grace_seconds)
        self._record("terminate_processes", reason)
        await self._sweep("task_end")
        self._record("close_sandbox", reason)
        shutdown_event.set()

    async def run(self, shutdown_event: asyncio.Event) -> None:
        while not shutdown_event.is_set():
            try:
                await asyncio.wait_for(
                    shutdown_event.wait(), timeout=self.config.reap_interval_seconds
                )
                return
            except TimeoutError:
                pass
            reason = await self.step()
            if reason is not None:
                await self.end_session(reason, shutdown_event)
                return

    async def final_sweep(self) -> None:
        await self._sweep("task_end")


def hygiene_dir(env: Mapping[str, str]) -> Path:
    return Path(env.get("PIT_HYGIENE_DIR", DEFAULT_HYGIENE_DIR))


def build_runtime(
    env: Mapping[str, str],
    log: Any,
    *,
    bridge_pid: Callable[[], int],
    harness_pid: Callable[[], int] | None = None,
    activity_read_fd: int | None = None,
) -> HygieneRuntime:
    directory = secure_dir(hygiene_dir(env))
    source = ProcfsSource()
    audit = AuditLog(directory, sandbox_id=env.get("SANDBOX_ID", ""))
    table = source.snapshot()
    supervisor = os.getpid()
    agent = {bridge_pid(), harness_pid() if harness_pid else 0}
    services = frozenset(
        pid for pid, p in table.items() if p.ppid == supervisor and pid not in agent
    )
    reaper = Reaper(
        source=source,
        config=load_config(env),
        audit=audit,
        supervisor_pid=supervisor,
        bridge_pid=bridge_pid,
        harness_pid=harness_pid,
        service_pids=services,
        baseline=frozenset(table),
        hygiene_dir=directory,
    )
    return HygieneRuntime(
        reaper=reaper,
        activity=ActivityReader(activity_read_fd),
        audit=audit,
        log=log,
        started_at=session_started_at(directory, time.time()),
    )
