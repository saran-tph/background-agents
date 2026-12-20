from __future__ import annotations

import json
import re
import time
from typing import TYPE_CHECKING, Any

from .private import append_private, secure_dir

if TYPE_CHECKING:
    from pathlib import Path

CODES = frozenset({"PROCESS_REAPED", "PROCESS_BUDGET_EXCEEDED"})
MODES = frozenset({"task_end", "tick", "session_end"})
STEPS = frozenset(
    {"sigterm", "sigkill", "stop_requested", "terminate_processes", "close_sandbox", "gone"}
)
_REASON = re.compile(r"[A-Za-z0-9_:.\-]{1,120}")
_NAME = re.compile(r"[^\x00-\x1f]{1,16}")
_MAX_ITEMS = 64


class AuditLog:
    def __init__(self, directory: Path, *, sandbox_id: str) -> None:
        self._dir = secure_dir(directory)
        self._file = self._dir / "audit.jsonl"
        self._sandbox_id = sandbox_id

    def append(self, record: dict[str, Any]) -> dict[str, Any]:
        full = {"at": time.time(), "sandbox_id": self._sandbox_id, **record}
        append_private(self._file, json.dumps(full) + "\n")
        return full

    @staticmethod
    def validate(record: Any) -> dict[str, Any] | None:
        if not isinstance(record, dict):
            return None
        code, mode, reason = record.get("code"), record.get("mode", "tick"), record.get("reason")
        if code not in CODES or mode not in MODES:
            return None
        if not isinstance(reason, str) or not _REASON.fullmatch(reason):
            return None
        out: dict[str, Any] = {"code": code, "mode": mode, "reason": reason}
        for key, ok in (
            ("pids", lambda v: isinstance(v, int) and not isinstance(v, bool) and v > 0),
            ("names", lambda v: isinstance(v, str) and _NAME.fullmatch(v) is not None),
            ("steps", lambda v: v in STEPS),
        ):
            items = record.get(key, [])
            if not isinstance(items, list) or len(items) > _MAX_ITEMS:
                return None
            if not all(ok(v) for v in items):
                return None
            out[key] = items
        for key in ("at", "rss_mib", "lifetime_s"):
            v = record.get(key)
            if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0:
                out[key] = v
        sid = record.get("sandbox_id")
        if isinstance(sid, str) and len(sid) <= 128:
            out["sandbox_id"] = sid
        out["source"] = "unverified"
        return out

    @staticmethod
    def event(record: dict[str, Any]) -> dict[str, Any]:
        return {
            "type": "warning",
            "scope": "pit_process",
            "message": f"{record['code']}: {record['reason']} (unverified source)",
            "detail": record,
        }
