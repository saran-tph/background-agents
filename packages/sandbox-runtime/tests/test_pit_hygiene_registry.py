import os
import signal

import pytest

from sandbox_runtime.pit_hygiene.registry import Entry, Registry
from sandbox_runtime.pit_hygiene.run_cli import main, start, stop_by_name


def test_registry_roundtrip_and_expiry(tmp_path):
    reg = Registry(tmp_path)
    reg.add(
        Entry(
            name="web",
            port=5173,
            pid=10,
            pgid=10,
            started_at=1000.0,
            max_lifetime_seconds=900,
            command="vite",
        )
    )
    assert [e.name for e in reg.entries()] == ["web"]
    assert reg.expired(now=1899.0) == []
    assert [e.name for e in reg.expired(now=1900.0)] == ["web"]
    reg.remove("web")
    assert reg.entries() == []


def test_registry_rejects_duplicate_name(tmp_path):
    reg = Registry(tmp_path)
    reg.add(
        Entry(
            name="web", port=1, pid=1, pgid=1, started_at=0.0, max_lifetime_seconds=60, command="x"
        )
    )
    with pytest.raises(ValueError):
        reg.add(
            Entry(
                name="web",
                port=2,
                pid=2,
                pgid=2,
                started_at=0.0,
                max_lifetime_seconds=60,
                command="y",
            )
        )


def test_start_detaches_registers_and_stop_kills(tmp_path):
    entry = start(
        ["sleep", "300"], name="sl", port=None, max_minutes=1, hygiene_dir=tmp_path, cap_seconds=900
    )
    assert os.getpgid(entry.pid) == entry.pgid != os.getpgrp()
    assert entry.max_lifetime_seconds == 60
    assert Registry(tmp_path).entries()[0].pid == entry.pid
    assert stop_by_name("sl", hygiene_dir=tmp_path, term_grace_seconds=1)
    _, status = os.waitpid(entry.pid, 0)
    assert os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGTERM
    assert Registry(tmp_path).entries() == []


def test_max_minutes_is_clamped_to_the_cap(tmp_path):
    entry = start(
        ["true"], name="t", port=None, max_minutes=999, hygiene_dir=tmp_path, cap_seconds=900
    )
    os.waitpid(entry.pid, 0)
    assert entry.max_lifetime_seconds == 900


def test_cli_requires_a_name_and_a_command(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("PIT_HYGIENE_DIR", str(tmp_path))
    assert main(["--", "sleep", "1"]) == 2
    assert main(["--name", "x"]) == 2
    assert main(["--stop", "missing"]) == 1
