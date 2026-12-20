from __future__ import annotations

import asyncio
import json
import os
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

from .audit import AuditLog
from .config import HygieneConfig, load_config
from .procfs import ProcfsSource
from .reaper import Mode, Reaper, inactivity_reason
from .run_cli import DEFAULT_HYGIENE_DIR

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Mapping


@dataclass(frozen=True)
class Activity:
    heartbeat_at: float
    activity_at: float
    task_end_seq: int
    stop_requested_at: float | None = None


class ActivityFile:
    def __init__(self, directory: Path, clock: Callable[[], float] = time.time) -> None:
        self._dir = Path(directory)
        self._dir.mkdir(parents=True, exist_ok=True)
        self._file = self._dir / "activity.json"
        self._clock = clock

    def read(self) -> Activity | None:
        try:
            return Activity(**json.loads(self._file.read_text()))
        except (OSError, ValueError, TypeError):
            return None

    def _write(self, activity: Activity) -> None:
        tmp = self._file.with_name(f"activity.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(asdict(activity)))
        tmp.replace(self._file)

    def _current(self) -> Activity:
        now = self._clock()
        return self.read() or Activity(heartbeat_at=now, activity_at=now, task_end_seq=0)

    def observe(self, event: dict[str, Any]) -> None:
        now = self._clock()
        cur = self._current()
        kind = event.get("type")
        if kind == "heartbeat":
            cur = Activity(now, cur.activity_at, cur.task_end_seq, cur.stop_requested_at)
        elif event.get("scope") != "pit_process":
            seq = cur.task_end_seq + (1 if kind == "execution_complete" else 0)
            cur = Activity(cur.heartbeat_at, now, seq, cur.stop_requested_at)
        else:
            return
        self._write(cur)

    def request_stop(self) -> None:
        cur = self._current()
        self._write(Activity(cur.heartbeat_at, cur.activity_at, cur.task_end_seq, self._clock()))


class AuditForwarder:
    def __init__(self, directory: Path) -> None:
        self._file = Path(directory) / "audit.jsonl"
        self._offset = 0

    def pending_events(self) -> list[dict[str, Any]]:
        try:
            with open(self._file) as fh:
                fh.seek(self._offset)
                chunk = fh.read()
        except OSError:
            return []
        complete, _, _ = chunk.rpartition("\n")
        if not complete:
            return []
        self._offset += len(complete.encode()) + 1
        out = []
        for line in complete.splitlines():
            try:
                out.append(AuditLog.event(json.loads(line)))
            except (ValueError, KeyError, TypeError):
                continue
        return out


class Sweeper(Protocol):
    config: HygieneConfig

    def sweep(self, mode: Mode) -> list[dict[str, Any]]: ...


class HygieneRuntime:
    def __init__(
        self,
        *,
        reaper: Sweeper,
        activity: ActivityFile,
        audit: AuditLog,
        log: Any,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._reaper = reaper
        self._activity = activity
        self._audit = audit
        self.log = log
        self._clock = clock
        self._sleep = sleep
        self._started_at = clock()
        self._task_end_seq = 0

    @property
    def config(self) -> HygieneConfig:
        return self._reaper.config

    async def _sweep(self, mode: Mode) -> None:
        try:
            await asyncio.to_thread(self._reaper.sweep, mode)
        except Exception as error:
            self.log.warn("hygiene.reaper_failed", exc=error, mode=mode)

    async def step(self) -> str | None:
        now = self._clock()
        act = self._activity.read() or _fresh(self._started_at)
        if act.task_end_seq > self._task_end_seq:
            self._task_end_seq = act.task_end_seq
            if self.config.kill_on_task_end:
                await self._sweep("task_end")
        await self._sweep("tick")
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
        self._activity.request_stop()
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


def _fresh(at: float) -> Activity:
    return Activity(heartbeat_at=at, activity_at=at, task_end_seq=0)


def hygiene_dir(env: Mapping[str, str]) -> Path:
    return Path(env.get("PIT_HYGIENE_DIR", DEFAULT_HYGIENE_DIR))


def build_runtime(
    env: Mapping[str, str], log: Any, *, bridge_pid: Callable[[], int]
) -> HygieneRuntime:
    directory = hygiene_dir(env)
    source = ProcfsSource()
    audit = AuditLog(directory, sandbox_id=env.get("SANDBOX_ID", ""))
    reaper = Reaper(
        source=source,
        config=load_config(env),
        audit=audit,
        supervisor_pid=os.getpid(),
        bridge_pid=bridge_pid,
        service_pids=frozenset(),
        baseline=frozenset(source.snapshot()),
        hygiene_dir=directory,
    )
    return HygieneRuntime(reaper=reaper, activity=ActivityFile(directory), audit=audit, log=log)
