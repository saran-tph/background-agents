from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from dataclasses import asdict
from pathlib import Path

from .config import load_config
from .private import open_private, secure_dir
from .procfs import ProcfsSource, ProcSource
from .registry import Entry, Registry
from .signals import terminate

DEFAULT_HYGIENE_DIR = "/tmp/pit-hygiene"


def hygiene_dir() -> Path:
    return Path(os.environ.get("PIT_HYGIENE_DIR", DEFAULT_HYGIENE_DIR))


def start(
    command: list[str],
    *,
    name: str,
    port: int | None,
    max_minutes: int | None,
    hygiene_dir: Path,
    cap_seconds: int,
) -> Entry:
    seconds = cap_seconds if max_minutes is None else min(max_minutes * 60, cap_seconds)
    logs = secure_dir(Path(hygiene_dir) / "logs")
    fd = open_private(logs / f"{Path(name).name}.log", os.O_WRONLY | os.O_APPEND | os.O_CREAT)
    try:
        proc = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=fd, stderr=fd, start_new_session=True
        )
    finally:
        os.close(fd)
    entry = Entry(
        name=name,
        port=port,
        pid=proc.pid,
        pgid=os.getpgid(proc.pid),
        started_at=time.time(),
        max_lifetime_seconds=seconds,
        command=Path(command[0]).name,
    )
    Registry(hygiene_dir).add(entry)
    return entry


def _same_process(entry: Entry, source: ProcSource | None) -> bool:
    if source is None:
        try:
            return os.getpgid(entry.pid) == entry.pgid
        except ProcessLookupError:
            return False
    proc = source.snapshot().get(entry.pid)
    return proc is not None and entry.matches(proc)


def _default_source() -> ProcSource | None:
    return ProcfsSource() if Path("/proc/self/stat").exists() else None


def stop_by_name(
    name: str,
    *,
    hygiene_dir: Path,
    term_grace_seconds: float,
    source: ProcSource | None = None,
) -> bool:
    reg = Registry(hygiene_dir)
    for e in reg.entries():
        if e.name == name:
            if _same_process(e, source or _default_source()):
                terminate([e.pid], pgid=e.pgid, term_grace_seconds=term_grace_seconds)
            reg.remove(name)
            return True
    return False


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="pit-run")
    ap.add_argument("--name")
    ap.add_argument("--port", type=int)
    ap.add_argument("--max-minutes", type=int)
    ap.add_argument("--stop")
    ap.add_argument("--stop-all", action="store_true")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("command", nargs=argparse.REMAINDER)
    args = ap.parse_args(argv)
    d = hygiene_dir()
    cfg = load_config(os.environ)
    if args.list:
        for e in Registry(d).entries():
            print(json.dumps(asdict(e)))
        return 0
    if args.stop_all:
        for e in Registry(d).entries():
            stop_by_name(e.name, hygiene_dir=d, term_grace_seconds=cfg.term_grace_seconds)
        return 0
    if args.stop:
        found = stop_by_name(args.stop, hygiene_dir=d, term_grace_seconds=cfg.term_grace_seconds)
        return 0 if found else 1
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command or not args.name:
        print(
            "usage: pit-run --name NAME [--port N] [--max-minutes N] -- COMMAND ...",
            file=sys.stderr,
        )
        return 2
    entry = start(
        command,
        name=args.name,
        port=args.port,
        max_minutes=args.max_minutes,
        hygiene_dir=d,
        cap_seconds=cfg.process_max_lifetime_seconds,
    )
    print(json.dumps(asdict(entry)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
