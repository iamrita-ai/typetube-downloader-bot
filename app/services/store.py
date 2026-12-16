"""Tiny JSON persistence for users, quotas and preferences.

Deliberately dependency-free: Render's filesystem is ephemeral, so the store is
written atomically to ``WORK_DIR/store.json`` and rebuilt on a fresh instance.
Swap it for Postgres/Redis if you need durability across deploys.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

DEFAULT_PREFS: dict[str, Any] = {"quality": "720p", "kind": "video"}


class Store:
    """Thread-safe-ish key/value store with a debounced flush."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._lock = threading.RLock()
        self._data: dict[str, Any] = {
            "users": {},          # id -> {first_seen, last_seen, name, downloads}
            "quota": {},          # id -> {"day": "YYYY-MM-DD", "count": n}
            "prefs": {},          # id -> {quality, kind}
            "stats": {"jobs": 0, "ok": 0, "failed": 0, "bytes": 0},
        }
        self._load()

    # ------------------------------------------------------------------ io
    def _load(self) -> None:
        try:
            if self.path.exists():
                raw = json.loads(self.path.read_text("utf-8"))
                if isinstance(raw, dict):
                    self._data.update(raw)
        except (OSError, json.JSONDecodeError):
            log.warning("store unreadable, starting fresh", exc_info=True)

    def _flush(self) -> None:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._data, indent=2), "utf-8")
            os.replace(tmp, self.path)
        except OSError:
            log.warning("could not persist store", exc_info=True)

    # --------------------------------------------------------------- users
    def touch_user(self, user_id: int, name: str = "") -> None:
        with self._lock:
            users = self._data["users"]
            record = users.setdefault(str(user_id), {"first_seen": time.time(), "downloads": 0})
            record["last_seen"] = time.time()
            if name:
                record["name"] = name
            self._flush()

    def user_count(self) -> int:
        return len(self._data["users"])

    def all_user_ids(self) -> list[int]:
        return [int(key) for key in self._data["users"]]

    # ---------------------------------------------------------------- quota
    @staticmethod
    def _today() -> str:
        return time.strftime("%Y-%m-%d")

    def quota_left(self, user_id: int, limit: int) -> int:
        if limit <= 0:
            return 10**9
        with self._lock:
            record = self._data["quota"].get(str(user_id), {})
            if record.get("day") != self._today():
                return limit
            return max(0, limit - int(record.get("count", 0)))

    def consume_quota(self, user_id: int) -> None:
        with self._lock:
            key = str(user_id)
            record = self._data["quota"].get(key)
            if not record or record.get("day") != self._today():
                record = {"day": self._today(), "count": 0}
            record["count"] = int(record.get("count", 0)) + 1
            self._data["quota"][key] = record
            self._flush()

    # ---------------------------------------------------------------- prefs
    def get_prefs(self, user_id: int) -> dict[str, Any]:
        return {**DEFAULT_PREFS, **self._data["prefs"].get(str(user_id), {})}

    def set_prefs(self, user_id: int, **changes: Any) -> dict[str, Any]:
        with self._lock:
            current = self.get_prefs(user_id)
            current.update(changes)
            self._data["prefs"][str(user_id)] = current
            self._flush()
            return current

    # ---------------------------------------------------------------- stats
    def record_job(self, *, ok: bool, size: int = 0, user_id: int | None = None) -> None:
        with self._lock:
            stats = self._data["stats"]
            stats["jobs"] = int(stats.get("jobs", 0)) + 1
            stats["ok" if ok else "failed"] = int(stats.get("ok" if ok else "failed", 0)) + 1
            stats["bytes"] = int(stats.get("bytes", 0)) + max(0, size)
            if user_id is not None:
                record = self._data["users"].setdefault(str(user_id), {"first_seen": time.time()})
                record["downloads"] = int(record.get("downloads", 0)) + 1
            self._flush()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return json.loads(json.dumps(self._data))
