from __future__ import annotations

import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

CLK_TCK = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
PAGE_MIB = (os.sysconf("SC_PAGE_SIZE") / 1048576) if hasattr(os, "sysconf") else 0.004


@dataclass(frozen=True)
class Stat:
    pid: int
    name: str
    ppid: int
    pgid: int
    sid: int
    utime_ticks: int
    stime_ticks: int
    start_ticks: int


@dataclass(frozen=True)
class Proc:
    pid: int
    ppid: int
    pgid: int
    sid: int
    name: str
    cmdline: tuple[str, ...]
    started_at: float
    cpu_seconds: float
    rss_mib: float
    listen_ports: frozenset[int]
    exe: str = ""
    uid: int = -1

    @property
    def exe_name(self) -> str:
        path = self.exe or (self.cmdline[0] if self.cmdline else self.name)
        return path.removesuffix(" (deleted)").rsplit("/", 1)[-1]


class ProcSource(Protocol):
    def snapshot(self) -> dict[int, Proc]: ...


def parse_stat(line: str) -> Stat:
    head, _, tail = line.partition(" (")
    pid = int(head)
    name, _, rest = tail.rpartition(") ")
    f = rest.split()
    return Stat(pid, name, int(f[1]), int(f[2]), int(f[3]), int(f[11]), int(f[12]), int(f[19]))


def tree_descendants(table: dict[int, Proc], root: int) -> set[int]:
    children: dict[int, list[int]] = {}
    for p in table.values():
        children.setdefault(p.ppid, []).append(p.pid)
    out: set[int] = set()
    stack = list(children.get(root, []))
    while stack:
        pid = stack.pop()
        if pid in out:
            continue
        out.add(pid)
        stack.extend(children.get(pid, []))
    return out


def _listen_inodes(root: Path) -> dict[int, int]:
    inodes: dict[int, int] = {}
    for fname in ("net/tcp", "net/tcp6"):
        try:
            lines = (root / fname).read_text().splitlines()[1:]
        except OSError:
            continue
        for ln in lines:
            cols = ln.split()
            if len(cols) > 9 and cols[3] == "0A":
                inodes[int(cols[9])] = int(cols[1].rsplit(":", 1)[1], 16)
    return inodes


def _ports(entry: Path, listening: dict[int, int]) -> frozenset[int]:
    ports: set[int] = set()
    try:
        fds = list((entry / "fd").iterdir())
    except OSError:
        return frozenset()
    for fd in fds:
        try:
            target = str(fd.readlink())
        except OSError:
            continue
        if target.startswith("socket:["):
            inode = int(target[8:-1])
            if inode in listening:
                ports.add(listening[inode])
    return frozenset(ports)


class ProcfsSource:
    def __init__(self, root: str = "/proc") -> None:
        self._root = Path(root)

    def snapshot(self) -> dict[int, Proc]:
        boot = time.time() - float((self._root / "uptime").read_text().split()[0])
        listening = _listen_inodes(self._root)
        out: dict[int, Proc] = {}
        for entry in self._root.iterdir():
            if not entry.name.isdigit():
                continue
            try:
                st = parse_stat((entry / "stat").read_text())
                raw = (entry / "cmdline").read_bytes().split(b"\0")
                cmd = tuple(a.decode(errors="replace") for a in raw if a) or (st.name,)
                rss_pages = int((entry / "statm").read_text().split()[1])
            except (OSError, ValueError, IndexError):
                continue
            try:
                exe = str((entry / "exe").readlink())
            except OSError:
                exe = ""
            try:
                uid = entry.stat().st_uid
            except OSError:
                continue
            out[st.pid] = Proc(
                exe=exe,
                uid=uid,
                pid=st.pid,
                ppid=st.ppid,
                pgid=st.pgid,
                sid=st.sid,
                name=st.name,
                cmdline=cmd,
                started_at=boot + st.start_ticks / CLK_TCK,
                cpu_seconds=(st.utime_ticks + st.stime_ticks) / CLK_TCK,
                rss_mib=rss_pages * PAGE_MIB,
                listen_ports=_ports(entry, listening),
            )
        return out
