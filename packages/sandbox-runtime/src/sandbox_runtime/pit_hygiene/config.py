from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping

DEV_SERVER_PATTERNS = (
    r"\bvite\b",
    r"\bnext (dev|start)\b",
    r"\bwrangler\b",
    r"\bworkerd\b",
    r"\bwebpack(-dev-server)?\b",
    r"\bastro (dev|preview)\b",
    r"\bnuxt\b",
    r"\bhttp\.server\b",
    r"\bserve\b.*\b(-l|--listen|-p|--port)\b",
    r"\bnodemon\b",
    r"\btsx watch\b",
    r"\bvitest\b(?!.* run)",
    r"--watch\b",
)
BROWSER_PATTERNS = (
    r"chrome",
    r"chromium",
    r"headless_shell",
    r"firefox",
    r"playwright",
    r"agent-browser",
)
ALLOW_EXECUTABLES = (r"/usr/bin/git", r"/usr/bin/ssh", r"/usr/bin/gh")
SERVICE_EXECUTABLES = (
    r"code-server",
    r"ttyd",
    r"Xvfb|x11vnc|websockify|fluxbox|openbox|novnc_proxy",
    r"dockerd|containerd",
)
HARNESS_MODULES = ("sandbox_runtime.harness.oi_mcp_server",)


@dataclass(frozen=True)
class HygieneConfig:
    process_max_lifetime_seconds: int = 900
    max_dev_servers: int = 2
    max_browsers: int = 1
    max_listening_ports: int = 6
    agent_cpu_cores: float = 1.5
    agent_memory_mib: int = 3072
    cpu_breach_seconds: int = 60
    reap_grace_seconds: int = 120
    reap_interval_seconds: int = 30
    kill_on_task_end: bool = True
    inactivity_timeout_seconds: int = 900
    stop_grace_seconds: int = 60
    term_grace_seconds: int = 15
    dev_server_patterns: tuple[str, ...] = field(default=DEV_SERVER_PATTERNS)
    browser_patterns: tuple[str, ...] = field(default=BROWSER_PATTERNS)
    allow_executables: tuple[str, ...] = field(default=ALLOW_EXECUTABLES)
    service_executables: tuple[str, ...] = field(default=SERVICE_EXECUTABLES)
    harness_modules: tuple[str, ...] = field(default=HARNESS_MODULES)
    activity_cpu_seconds: float = 1.0


_INT_KEYS = {
    "processMaxLifetimeSeconds": ("process_max_lifetime_seconds", 60, 3600),
    "maxDevServers": ("max_dev_servers", 0, 10),
    "maxBrowsers": ("max_browsers", 0, 5),
    "maxListeningPorts": ("max_listening_ports", 1, 30),
    "agentMemoryMib": ("agent_memory_mib", 256, 16384),
    "cpuBreachSeconds": ("cpu_breach_seconds", 10, 600),
    "reapGraceSeconds": ("reap_grace_seconds", 10, 600),
    "reapIntervalSeconds": ("reap_interval_seconds", 5, 300),
    "inactivityTimeoutSeconds": ("inactivity_timeout_seconds", 60, 14400),
    "stopGraceSeconds": ("stop_grace_seconds", 0, 600),
    "termGraceSeconds": ("term_grace_seconds", 1, 120),
}


def load_config(env: Mapping[str, str]) -> HygieneConfig:
    raw = env.get("PIT_HYGIENE")
    owner, name = env.get("REPO_OWNER", ""), env.get("REPO_NAME", "")
    if not raw or not owner or not name:
        return HygieneConfig()
    try:
        table = json.loads(raw)
        entry = table[f"{owner}/{name}".lower()]
    except (ValueError, KeyError, TypeError):
        return HygieneConfig()
    if not isinstance(entry, dict):
        return HygieneConfig()
    values: dict[str, object] = {}
    for key, (attr, low, high) in _INT_KEYS.items():
        v = entry.get(key)
        if isinstance(v, int) and not isinstance(v, bool) and low <= v <= high:
            values[attr] = v
    cpu = entry.get("agentCpuCores")
    if isinstance(cpu, (int, float)) and not isinstance(cpu, bool) and 0.25 <= cpu <= 8:
        values["agent_cpu_cores"] = float(cpu)
    if isinstance(entry.get("killOnTaskEnd"), bool):
        values["kill_on_task_end"] = entry["killOnTaskEnd"]
    return HygieneConfig(**values)
