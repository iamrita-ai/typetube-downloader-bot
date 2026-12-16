"""Quota and preference persistence."""

from __future__ import annotations

from app.services.store import Store


def test_user_tracking(tmp_path):
    store = Store(tmp_path / "store.json")
    store.touch_user(5, "Alice")
    assert store.user_count() == 1
    assert store.all_user_ids() == [5]


def test_daily_quota(tmp_path):
    store = Store(tmp_path / "store.json")
    assert store.quota_left(1, 2) == 2
    store.consume_quota(1)
    store.consume_quota(1)
    assert store.quota_left(1, 2) == 0
    assert store.quota_left(2, 2) == 2


def test_unlimited_quota():
    store = Store.__new__(Store)
    store._lock = __import__("threading").RLock()
    store._data = {"quota": {}}
    assert store.quota_left(1, 0) > 1000


def test_preferences_persist(tmp_path):
    path = tmp_path / "store.json"
    store = Store(path)
    store.set_prefs(9, kind="audio", quality="480p")
    reloaded = Store(path)
    prefs = reloaded.get_prefs(9)
    assert prefs["kind"] == "audio"
    assert prefs["quality"] == "480p"


def test_stats_accumulate(tmp_path):
    store = Store(tmp_path / "store.json")
    store.record_job(ok=True, size=100, user_id=3)
    store.record_job(ok=False, user_id=3)
    snapshot = store.snapshot()["stats"]
    assert snapshot["jobs"] == 2
    assert snapshot["ok"] == 1
    assert snapshot["failed"] == 1
    assert snapshot["bytes"] == 100
