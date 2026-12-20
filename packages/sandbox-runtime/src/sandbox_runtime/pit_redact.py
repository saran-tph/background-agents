from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any, Final

SECRET_NAME_RE: Final = re.compile(r"(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)", re.IGNORECASE)
MIN_SECRET_LENGTH: Final = 8
PLACEHOLDER: Final = "[redacted]"


def secret_values(environ: Mapping[str, str]) -> list[str]:
    values = {
        value
        for name, value in environ.items()
        if SECRET_NAME_RE.search(name) and len(value) >= MIN_SECRET_LENGTH
    }
    return sorted(values, key=len, reverse=True)


def redact_text(text: str, values: list[str]) -> str:
    for value in values:
        if value in text:
            text = text.replace(value, PLACEHOLDER)
    return text


def redact_in_place(node: Any, values: list[str]) -> None:
    if isinstance(node, dict):
        for key, child in node.items():
            if isinstance(child, str):
                node[key] = redact_text(child, values)
            else:
                redact_in_place(child, values)
    elif isinstance(node, list):
        for index, child in enumerate(node):
            if isinstance(child, str):
                node[index] = redact_text(child, values)
            else:
                redact_in_place(child, values)
