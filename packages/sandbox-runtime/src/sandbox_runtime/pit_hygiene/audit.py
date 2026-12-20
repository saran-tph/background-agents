from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any


class AuditLog:
    def __init__(self, directory: Path, *, sandbox_id: str) -> None:
        self._dir = Path(directory)
        self._dir.mkdir(parents=True, exist_ok=True)
        self._file = self._dir / "audit.jsonl"
        self._sandbox_id = sandbox_id

    def append(self, record: dict[str, Any]) -> dict[str, Any]:
        full = {"at": time.time(), "sandbox_id": self._sandbox_id, **record}
        with open(self._file, "a") as fh:
            fh.write(json.dumps(full) + "\n")
        return full

    @staticmethod
    def event(record: dict[str, Any]) -> dict[str, Any]:
        return {
            "type": "warning",
            "scope": "pit_process",
            "message": f"{record['code']}: {record['reason']}",
            "detail": record,
        }
