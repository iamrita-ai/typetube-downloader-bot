"""Owner-only backend reporting.

Nothing in this module is ever sent to a normal user. It powers /stats, /logs,
/jobs, /quota and the automatic crash/limit DMs.
"""

from __future__ import annotations

import html
import logging
from collections.abc import Iterable
from typing import Any

from app.core.types import Job


def _esc(value: Any) -> str:
    return html.escape(str(value), quote=False)


def job_started(job: Job, quota_left: int) -> str:
    return (
        "▶️ <b>JOB STARTED</b>\n"
        f"id <code>{job.id}</code>\n"
        f"user <code>{job.user_id}</code> · chat <code>{job.chat_id}</code>\n"
        f"kind <b>{job.kind.value}</b> · quality <b>{job.quality}</b>\n"
        f"url <code>{_esc(job.url[:180])}</code>\n"
        f"quota left <b>{quota_left}</b>"
    )


def job_finished(job: Job, *, size: int, parts: int, engine: str, elapsed: float) -> str:
    mb = size / (1024 * 1024)
    return (
        "✅ <b>JOB DONE</b>\n"
        f"id <code>{job.id}</code> · engine <b>{_esc(engine)}</b>\n"
        f"size <b>{mb:.2f} MB</b> · parts <b>{parts}</b>\n"
        f"elapsed <b>{elapsed:.1f}s</b>"
    )


def job_failed(job: Job, *, attempts: Iterable[str], error: str) -> str:
    trail = "\n".join(f"• {_esc(a)}" for a in attempts) or "• no attempts recorded"
    return (
        "❌ <b>JOB FAILED</b>\n"
        f"id <code>{job.id}</code> · user <code>{job.user_id}</code>\n"
        f"url <code>{_esc(job.url[:180])}</code>\n"
        f"error <b>{_esc(error)}</b>\n\n"
        f"<b>Attempts</b>\n{trail}"
    )


def crash(level: str, logger: str, message: str, exc: str | None, when: str) -> str:
    body = (
        f"🚨 <b>{_esc(level)}</b> · <code>{_esc(logger)}</code>\n"
        f"<code>{_esc(when)}</code>\n\n"
        f"{_esc(message)[:1500]}"
    )
    if exc:
        body += f"\n\n<pre>{_esc(exc)[:2500]}</pre>"
    return body


def stats(
    *,
    uptime: float,
    settings: dict[str, Any],
    store: dict[str, Any],
    active_jobs: int,
    disk_free: str,
    engine_health: dict[str, bool],
    quota: dict[str, Any] | None = None,
) -> str:
    users = store.get("users", {})
    stats_data = store.get("stats", {})
    hours, rem = divmod(int(uptime), 3600)
    lines = [
        "📊 <b>BOT STATUS</b>",
        f"uptime <b>{hours}h {rem // 60}m</b> · active <b>{active_jobs}</b>",
        "",
        "<b>Traffic</b>",
        f"users <b>{len(users)}</b> · jobs <b>{stats_data.get('jobs', 0)}</b>",
        f"ok <b>{stats_data.get('ok', 0)}</b> · failed <b>{stats_data.get('failed', 0)}</b>",
        f"delivered <b>{int(stats_data.get('bytes', 0)) / (1024**3):.2f} GB</b>",
        "",
        "<b>Engines</b>",
    ]
    for name, healthy in engine_health.items():
        lines.append(f"{'🟢' if healthy else '🔴'} {_esc(name)}")
    lines += ["", "<b>Runtime</b>"]
    for key, value in settings.items():
        lines.append(f"{_esc(key)} · <code>{_esc(value)}</code>")
    lines.append(f"disk free · <code>{_esc(disk_free)}</code>")
    if quota:
        lines.append(f"typetube quota · <code>{_esc(quota)}</code>")
    return "\n".join(lines)


def log_tail(records: list[logging.LogRecord], limit: int = 25) -> str:
    if not records:
        return "📜 <b>Logs</b>\n\nBuffer is empty."
    lines = ["📜 <b>Recent logs</b>"]
    for record in records[-limit:]:
        stamp = logging.Formatter().formatTime(record, "%H:%M:%S")
        msg = html.escape(record.getMessage()[:220], quote=False)
        lines.append(f"<code>{stamp}</code> {record.levelname[0]} <b>{_esc(record.name.rsplit('.', 1)[-1])}</b> {msg}")
    return "\n".join(lines)


def job_table(jobs: list[Job]) -> str:
    if not jobs:
        return "🧵 <b>No active jobs.</b>"
    lines = ["🧵 <b>Active jobs</b>"]
    for job in jobs:
        lines.append(
            f"<code>{job.id}</code> · u{job.user_id} · {job.kind.value} {job.quality} · "
            f"{job.stage.label} · {job.age:.0f}s"
        )
    return "\n".join(lines)
