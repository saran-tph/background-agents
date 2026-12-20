import sys

import pytest

from sandbox_runtime.pit_hygiene.procfs import Proc, parse_stat, tree_descendants


def test_parse_stat_handles_spaces_and_parens_in_comm():
    line = "4242 (my (weird) app) S 100 4242 4242 0 -1 4194560 0 0 0 0 150 50 0 0 20 0 1 0 5000 1000 25 0 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0"
    st = parse_stat(line)
    assert st.pid == 4242 and st.name == "my (weird) app" and st.ppid == 100 and st.pgid == 4242
    assert st.utime_ticks == 150 and st.stime_ticks == 50 and st.start_ticks == 5000


def make(pid, ppid, **kw):
    base = {
        "pgid": pid,
        "sid": pid,
        "name": "x",
        "cmdline": ("x",),
        "started_at": 0.0,
        "cpu_seconds": 0.0,
        "rss_mib": 1.0,
        "listen_ports": frozenset(),
    }
    base.update(kw)
    return Proc(pid=pid, ppid=ppid, **base)


def test_tree_descendants_follows_ppid_chain():
    table = {p.pid: p for p in [make(1, 0), make(10, 1), make(11, 10), make(12, 11), make(20, 1)]}
    assert tree_descendants(table, 10) == {11, 12}


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="needs /proc")
def test_real_source_sees_this_process():
    import os

    from sandbox_runtime.pit_hygiene.procfs import ProcfsSource

    table = ProcfsSource().snapshot()
    me = table[os.getpid()]
    assert me.ppid == os.getppid()
    assert me.rss_mib > 0
