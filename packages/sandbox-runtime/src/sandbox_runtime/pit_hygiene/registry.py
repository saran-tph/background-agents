from __future__ import annotations

import contextlib
import fcntl
import json
import os
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING

from .private import open_private, read_private, secure_dir, write_private

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

    from .procfs import Proc

START_TOLERANCE_SECONDS = 2.0


@dataclass(frozen=True)
class Entry:
    name: str
    port: int | None
    pid: int
    pgid: int
    started_at: float
    max_lifetime_seconds: int
    command: str

    def matches(self, proc: Proc) -> bool:
        return (
            proc.pid == self.pid
            and proc.pgid == self.pgid
            and abs(proc.started_at - self.started_at) <= START_TOLERANCE_SECONDS
        )


class Registry:
    def __init__(self, directory: Path) -> None:
        self._dir = secure_dir(directory)
        self._file = self._dir / "registry.jsonl"

    def _read(self) -> list[Entry]:
        try:
            raw = read_private(self._file).decode()
        except FileNotFoundError:
            return []
        out: list[Entry] = []
        for line in raw.splitlines():
            if not line.strip():
                continue
            try:
                out.append(Entry(**json.loads(line)))
            except (ValueError, TypeError):
                continue
        return out

    def _write(self, entries: list[Entry]) -> None:
        write_private(self._file, "".join(json.dumps(asdict(e)) + "\n" for e in entries))

    @contextlib.contextmanager
    def _locked(self, mode: int = fcntl.LOCK_EX) -> Iterator[None]:
        fd = open_private(self._dir / "registry.lock", os.O_RDWR | os.O_CREAT)
        try:
            fcntl.flock(fd, mode)
            yield
        finally:
            os.close(fd)

    def entries(self) -> list[Entry]:
        with self._locked(fcntl.LOCK_SH):
            return self._read()

    def add(self, entry: Entry) -> None:
        with self._locked():
            current = self._read()
            if any(e.name == entry.name for e in current):
                raise ValueError(f"a process named {entry.name} is already registered")
            self._write([*current, entry])

    def remove(self, name: str) -> None:
        with self._locked():
            self._write([e for e in self._read() if e.name != name])

    def remove_pids(self, pids: set[int]) -> None:
        with self._locked():
            self._write([e for e in self._read() if e.pid not in pids])

    def expired(self, now: float) -> list[Entry]:
        return [e for e in self.entries() if now - e.started_at >= e.max_lifetime_seconds]
