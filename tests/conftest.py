"""Test bootstrap: dummy credentials so settings validate without secrets."""

from __future__ import annotations

import os

os.environ.setdefault("BOT_TOKEN", "123456:TEST-TOKEN-NOT-REAL")
os.environ.setdefault("OWNER_ID", "424242")
os.environ.setdefault("MODE", "polling")
os.environ.setdefault("WORK_DIR", "/tmp/typetube-test-work")
os.environ.setdefault("PROGRESS_INTERVAL", "9")
