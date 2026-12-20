from __future__ import annotations

import os
import stat
from pathlib import Path

MAX_READ_BYTES = 1 << 20


class UnsafePathError(OSError):
    pass


def secure_dir(path: Path) -> Path:
    path = Path(path)
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise UnsafePathError(f"{path} is not a plain directory")
    if st.st_uid != os.geteuid():
        raise UnsafePathError(f"{path} is owned by another user")
    if st.st_mode & 0o077:
        path.chmod(0o700)
    return path


def _check(fd: int, path: Path) -> None:
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
        raise UnsafePathError(f"{path} is not a private regular file")


def read_private(path: Path, limit: int = MAX_READ_BYTES, offset: int = 0) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        _check(fd, path)
        os.lseek(fd, offset, os.SEEK_SET)
        return os.read(fd, limit)
    finally:
        os.close(fd)


def write_private(path: Path, data: str) -> None:
    path = Path(path)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    try:
        _check(fd, tmp)
        os.write(fd, data.encode())
    finally:
        os.close(fd)
    tmp.replace(path)


def create_once(path: Path, data: str) -> bool:
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        return False
    try:
        os.write(fd, data.encode())
    finally:
        os.close(fd)
    return True


def append_private(path: Path, line: str) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        _check(fd, path)
        os.write(fd, line.encode())
    finally:
        os.close(fd)


def open_private(path: Path, flags: int) -> int:
    fd = os.open(path, flags | os.O_NOFOLLOW, 0o600)
    try:
        _check(fd, path)
    except OSError:
        os.close(fd)
        raise
    return fd
