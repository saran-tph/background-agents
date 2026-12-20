from __future__ import annotations

import contextlib
import os
import signal
import time
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable


def _send(pids: Iterable[int], pgid: int | None, sig: int) -> None:
    try:
        if pgid is not None:
            os.killpg(pgid, sig)
            return
    except (ProcessLookupError, PermissionError):
        return
    for pid in pids:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.kill(pid, sig)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return fh.read().rsplit(") ", 1)[1][:1] != "Z"
    except OSError:
        return True


def terminate(
    pids: Iterable[int],
    *,
    pgid: int | None,
    term_grace_seconds: float,
    alive: Callable[[int], bool] = _alive,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> list[str]:
    targets = sorted(set(pids))
    steps = ["sigterm"]
    _send(targets, pgid, signal.SIGTERM)
    deadline = clock() + term_grace_seconds
    while clock() < deadline:
        if not any(alive(p) for p in targets):
            return steps
        sleep(0.1)
    survivors = [p for p in targets if alive(p)]
    if survivors:
        steps.append("sigkill")
        _send(survivors, pgid, signal.SIGKILL)
    return steps
