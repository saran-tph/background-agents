from __future__ import annotations

import contextlib
import fcntl
import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Iterator


@dataclass(frozen=True)
class Entry:
    name: str
    port: int | None
    pid: int
    pgid: int
    started_at: float
    max_lifetime_seconds: int
    command: str


class Registry:
    def __init__(self, directory: Path) -> None:
        self._dir = Path(directory)
        self._dir.mkdir(parents=True, exist_ok=True)
        self._file = self._dir / "registry.jsonl"

    def _read(self) -> list[Entry]:
        if not self._file.exists():
            return []
        return [
            Entry(**json.loads(line))
            for line in self._file.read_text().splitlines()
            if line.strip()
        ]

    def _write(self, entries: list[Entry]) -> None:
        tmp = self._file.with_suffix(".tmp")
        tmp.write_text("".join(json.dumps(asdict(e)) + "\n" for e in entries))
        tmp.replace(self._file)

    @contextlib.contextmanager
    def _locked(self) -> Iterator[None]:
        with open(self._dir / "registry.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def entries(self) -> list[Entry]:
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
        return [e for e in self._read() if now - e.started_at >= e.max_lifetime_seconds]
