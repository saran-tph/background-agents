from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Literal

from .procfs import Proc, ProcSource, tree_descendants
from .registry import Entry, Registry
from .signals import terminate

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

    from .audit import AuditLog
    from .config import HygieneConfig

Mode = Literal["task_end", "tick"]
REAPED = "PROCESS_REAPED"
BUDGET = "PROCESS_BUDGET_EXCEEDED"


@dataclass(frozen=True)
class Context:
    supervisor_pid: int
    bridge_pid: int
    harness_pid: int
    service_pids: frozenset[int]
    baseline: frozenset[int]
    registry: tuple[Entry, ...]
    now: float
    cpu_rate_cores: float
    cpu_over_seconds: float
    own_pid: int
    uid: int


@dataclass(frozen=True)
class Kill:
    pids: frozenset[int]
    pgid: int | None
    reason: str
    code: str
    names: tuple[str, ...]


def inactivity_reason(
    now: float, *, last_heartbeat: float, last_activity: float, cfg: HygieneConfig
) -> str | None:
    if now - last_heartbeat >= cfg.inactivity_timeout_seconds:
        return "no_heartbeat"
    if now - last_activity >= cfg.inactivity_timeout_seconds:
        return "no_activity"
    return None


def _matches(patterns: tuple[str, ...], proc: Proc) -> bool:
    text = " ".join(proc.cmdline)
    return any(re.search(pat, text) for pat in patterns)


def _allowed(cfg: HygieneConfig, proc: Proc, ctx: Context) -> bool:
    if not proc.exe or proc.uid != ctx.uid:
        return False
    return any(re.fullmatch(pat, proc.exe) for pat in cfg.allow_executables)


def _leak_pattern(patterns: tuple[str, ...], cfg: HygieneConfig, proc: Proc, ctx: Context) -> bool:
    return not _allowed(cfg, proc, ctx) and _matches(patterns, proc)


def _service_name(cfg: HygieneConfig, proc: Proc) -> bool:
    names = {proc.exe_name, proc.cmdline[0].rsplit("/", 1)[-1] if proc.cmdline else proc.name}
    return any(re.fullmatch(pat, n) for pat in cfg.service_executables for n in names)


def _harness_module(cfg: HygieneConfig, proc: Proc, ctx: Context) -> bool:
    return (
        proc.ppid == ctx.harness_pid
        and proc.exe_name.startswith("python")
        and len(proc.cmdline) >= 3
        and proc.cmdline[1] == "-m"
        and proc.cmdline[2] in cfg.harness_modules
    )


def service_roots(table: dict[int, Proc], cfg: HygieneConfig, ctx: Context) -> set[int]:
    agent = {ctx.bridge_pid, ctx.harness_pid}
    roots = {pid for pid in ctx.service_pids if pid in table and pid not in agent}
    roots.update(
        pid
        for pid, proc in table.items()
        if proc.ppid == ctx.supervisor_pid and pid not in agent and _service_name(cfg, proc)
    )
    return roots


def _registered(table: dict[int, Proc], ctx: Context) -> dict[int, Entry]:
    return {e.pid: e for e in ctx.registry if e.pid in table and e.matches(table[e.pid])}


def _ancestors(table: dict[int, Proc], pid: int) -> list[int]:
    chain: list[int] = []
    cur = table.get(pid)
    while cur is not None and cur.ppid in table and cur.ppid not in chain:
        chain.append(cur.ppid)
        cur = table[cur.ppid]
    return chain


def _trusted(table: dict[int, Proc], cfg: HygieneConfig, ctx: Context) -> set[int]:
    anchors = {ctx.bridge_pid, ctx.supervisor_pid, ctx.harness_pid}
    return {
        pid
        for pid, proc in table.items()
        if (
            _allowed(cfg, proc, ctx)
            and not proc.listen_ports
            and any(a in anchors for a in _ancestors(table, pid))
        )
    }


def _protected(table: dict[int, Proc], cfg: HygieneConfig, ctx: Context) -> set[int]:
    keep = {1, ctx.supervisor_pid, ctx.bridge_pid, ctx.harness_pid, ctx.own_pid, *ctx.baseline}
    keep.update(_ancestors(table, ctx.supervisor_pid))
    for pid in service_roots(table, cfg, ctx):
        keep.add(pid)
        keep |= tree_descendants(table, pid)
    keep.update(pid for pid, proc in table.items() if _harness_module(cfg, proc, ctx))
    keep |= _trusted(table, cfg, ctx)
    return keep


def _is_orphan(table: dict[int, Proc], pid: int, harness_pid: int) -> bool:
    return harness_pid not in _ancestors(table, pid)


def _oldest_first(groups: list[list[Proc]]) -> list[list[Proc]]:
    return sorted(groups, key=lambda g: min(m.started_at for m in g))


def _tick(
    table: dict[int, Proc],
    zone: dict[int, Proc],
    cfg: HygieneConfig,
    ctx: Context,
    mark,
) -> None:
    registered = _registered(table, ctx)
    chosen: set[int] = set()

    def pick(pid: int, reason: str, code: str) -> None:
        chosen.add(pid)
        mark(pid, reason, code)

    for pid, pr in zone.items():
        entry = registered.get(pid)
        if entry is not None:
            if ctx.now - entry.started_at >= entry.max_lifetime_seconds:
                pick(pid, f"lifetime_exceeded:{entry.name}", REAPED)
            continue
        if (
            _is_orphan(table, pid, ctx.harness_pid)
            and ctx.now - pr.started_at >= cfg.reap_grace_seconds
        ):
            pick(pid, "orphan", REAPED)

    by_group: dict[int, list[Proc]] = {}
    for pid, pr in zone.items():
        if pid not in chosen:
            by_group.setdefault(pr.pgid, []).append(pr)

    def live_groups() -> list[list[Proc]]:
        return [g for g in by_group.values() if not any(m.pid in chosen for m in g)]

    def over_cap(
        cfg: HygieneConfig, ctx: Context, patterns: tuple[str, ...], cap: int, label: str
    ) -> None:
        groups = _oldest_first(
            [g for g in live_groups() if any(_leak_pattern(patterns, cfg, m, ctx) for m in g)]
        )
        for g in groups[: max(0, len(groups) - cap)]:
            for m in g:
                pick(m.pid, f"{label}_cap", BUDGET)

    over_cap(cfg, ctx, cfg.dev_server_patterns, cfg.max_dev_servers, "dev_server")
    over_cap(cfg, ctx, cfg.browser_patterns, cfg.max_browsers, "browser")

    port_groups = _oldest_first([g for g in live_groups() if any(m.listen_ports for m in g)])
    total_ports = sum(len(m.listen_ports) for g in port_groups for m in g)
    while total_ports > cfg.max_listening_ports and port_groups:
        g = port_groups.pop(0)
        total_ports -= sum(len(m.listen_ports) for m in g)
        for m in g:
            pick(m.pid, "port_cap", BUDGET)

    remaining = live_groups()
    if remaining and sum(m.rss_mib for g in remaining for m in g) > cfg.agent_memory_mib:
        for m in max(remaining, key=lambda g: sum(m.rss_mib for m in g)):
            pick(m.pid, "memory_budget", BUDGET)

    remaining = [
        g for g in live_groups() if any(_is_orphan(table, m.pid, ctx.harness_pid) for m in g)
    ]
    cpu_breach = (
        ctx.cpu_rate_cores > cfg.agent_cpu_cores and ctx.cpu_over_seconds >= cfg.cpu_breach_seconds
    )
    if remaining and cpu_breach:
        for m in max(remaining, key=lambda g: sum(m.cpu_seconds for m in g)):
            pick(m.pid, "cpu_budget", BUDGET)


def _task_end(
    table: dict[int, Proc], zone: dict[int, Proc], cfg: HygieneConfig, ctx: Context, mark
) -> None:
    registered = _registered(table, ctx)
    for pid, pr in zone.items():
        if (
            pid in registered
            or pr.listen_ports
            or _is_orphan(table, pid, ctx.harness_pid)
            or _leak_pattern(cfg.dev_server_patterns, cfg, pr, ctx)
            or _leak_pattern(cfg.browser_patterns, cfg, pr, ctx)
        ):
            mark(pid, "task_end", REAPED)


def decide(table: dict[int, Proc], cfg: HygieneConfig, ctx: Context, mode: Mode) -> list[Kill]:
    keep = _protected(table, cfg, ctx)
    zone = {pid: pr for pid, pr in table.items() if pid not in keep}
    chosen: dict[int, tuple[str, str]] = {}

    def mark(pid: int, reason: str, code: str) -> None:
        chosen.setdefault(pid, (reason, code))

    if mode == "task_end":
        _task_end(table, zone, cfg, ctx, mark)
    else:
        _tick(table, zone, cfg, ctx, mark)

    kills: list[Kill] = []
    seen: set[int] = set()
    for pid in sorted(chosen):
        if pid in seen:
            continue
        reason, code = chosen[pid]
        pgid = table[pid].pgid
        group = {p.pid for p in table.values() if p.pgid == pgid}
        whole = pgid in table and not (group & keep)
        pids = group if whole else {m for m in chosen if table[m].pgid == pgid}
        kills.append(
            Kill(
                pids=frozenset(pids),
                pgid=pgid if whole else None,
                reason=reason,
                code=code,
                names=tuple(sorted({table[x].name for x in pids})),
            )
        )
        seen |= pids
    return kills


class Reaper:
    def __init__(
        self,
        *,
        source: ProcSource,
        config: HygieneConfig,
        audit: AuditLog,
        supervisor_pid: int,
        bridge_pid: Callable[[], int],
        service_pids: frozenset[int],
        baseline: frozenset[int],
        hygiene_dir: Path,
        harness_pid: Callable[[], int] | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.config = config
        self._source = source
        self._audit = audit
        self._supervisor_pid = supervisor_pid
        self._bridge_pid = bridge_pid
        self._harness_pid = harness_pid or bridge_pid
        self._service_pids = service_pids
        self.baseline = baseline
        self._registry = Registry(hygiene_dir)
        self._clock = clock
        self._prev: tuple[float, float] | None = None
        self._over_since: float | None = None
        self.work_cpu_seconds: float | None = None

    def _cpu(self, background: list[Proc], now: float) -> tuple[float, float]:
        total = sum(p.cpu_seconds for p in background)
        prev, self._prev = self._prev, (now, total)
        if prev is None or now <= prev[0]:
            return 0.0, 0.0
        rate = max(0.0, (total - prev[1]) / (now - prev[0]))
        if rate <= self.config.agent_cpu_cores:
            self._over_since = None
            return rate, 0.0
        if self._over_since is None:
            self._over_since = prev[0]
        return rate, now - self._over_since

    def sweep(self, mode: Mode) -> list[dict[str, Any]]:
        table = self._source.snapshot()
        now = self._clock()
        bridge = self._bridge_pid()
        harness = self._harness_pid() or bridge
        entries = self._registry.entries()
        ctx = Context(
            supervisor_pid=self._supervisor_pid,
            bridge_pid=bridge,
            harness_pid=harness,
            service_pids=self._service_pids,
            baseline=self.baseline,
            registry=tuple(entries),
            now=now,
            cpu_rate_cores=0.0,
            cpu_over_seconds=0.0,
            own_pid=os.getpid(),
            uid=os.getuid(),
        )
        stale = {e.pid for e in entries if e.pid not in table or not e.matches(table[e.pid])}
        if stale:
            self._registry.remove_pids(stale)
        self.work_cpu_seconds = sum(
            table[p].cpu_seconds for p in tree_descendants(table, harness) if p in table
        )
        keep = _protected(table, self.config, ctx)
        background = [
            p for pid, p in table.items() if pid not in keep and _is_orphan(table, pid, harness)
        ]
        rate, over = self._cpu(background, now)
        ctx = replace(ctx, cpu_rate_cores=rate, cpu_over_seconds=over)
        records: list[dict[str, Any]] = []
        for kill in decide(table, self.config, ctx, mode):
            steps = terminate(
                kill.pids, pgid=kill.pgid, term_grace_seconds=self.config.term_grace_seconds
            )
            members = [table[p] for p in kill.pids if p in table]
            records.append(
                self._audit.append(
                    {
                        "mode": mode,
                        "code": kill.code,
                        "reason": kill.reason,
                        "pids": sorted(kill.pids),
                        "names": list(kill.names),
                        "steps": steps,
                        "rss_mib": round(sum(m.rss_mib for m in members), 1),
                        "lifetime_s": round(
                            max((now - m.started_at for m in members), default=0.0), 1
                        ),
                    }
                )
            )
        killed = {p for r in records for p in r["pids"]}
        if killed:
            self._registry.remove_pids(killed)
        return records
