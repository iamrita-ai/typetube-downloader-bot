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


def job_failed(job: Job, *, attempts: Iterable[str], error: str, all_failed: bool = False) -> str:
    trail = "\n".join(f"• {_esc(a)}" for a in attempts) or "• no attempts recorded"
    header = "🚨 <b>ALL ENGINES FAILED</b>" if all_failed else "❌ <b>JOB FAILED</b>"
    return (
        f"{header}\n"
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
    engine_stats: dict[str, dict[str, Any]] | None = None,
    engine_chain: list[str] | None = None,
    engine_threshold: int = 3,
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
    engine_stats = engine_stats or {}
    for name, healthy in engine_health.items():
        record = engine_stats.get(name, {})
        ok, fail = int(record.get("ok", 0)), int(record.get("fail", 0))
        streak = int(record.get("consecutive_fail", 0))
        icon = _engine_icon(healthy, streak, engine_threshold)
        wins = f"ok {ok}/fail {fail}" if (ok or fail) else "no traffic yet"
        lines.append(f"{icon} {_esc(name)} · <code>{wins}</code>" + (f" · streak −{streak}" if streak else ""))
    if engine_chain:
        lines.append("chain · <code>" + " → ".join(engine_chain) + "</code>")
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


# --------------------------------------------------------------------- engines
def _engine_icon(healthy: bool, consecutive_fail: int, threshold: int) -> str:
    if not healthy:
        return "🔴"
    if consecutive_fail >= threshold:
        return "🟠"
    if consecutive_fail > 0:
        return "🟡"
    return "🟢"


def engine_matrix(
    *,
    health: dict[str, bool],
    details: dict[str, str],
    stats: dict[str, dict[str, Any]],
    chain: list[str],
    threshold: int = 3,
) -> str:
    """Owner-only answer to "which method actually works?"."""
    lines = ["🧩 <b>ENGINE MATRIX</b>", ""]
    for name, healthy in health.items():
        record = stats.get(name, {})
        ok = int(record.get("ok", 0))
        fail = int(record.get("fail", 0))
        streak = int(record.get("consecutive_fail", 0))
        total = ok + fail
        rate = f"{(ok / total * 100):.0f}%" if total else "—"
        icon = _engine_icon(healthy, streak, threshold)
        state = "ready" if healthy else "unavailable"
        streak_note = f" · streak <b>−{streak}</b>" if streak else ""
        lines.append(
            f"{icon} <b>{_esc(name)}</b> · {state}\n"
            f"   ok <b>{ok}</b> · fail <b>{fail}</b> · success <b>{rate}</b>{streak_note}"
        )
        detail = details.get(name) or ""
        if detail:
            lines.append(f"   <i>{_esc(detail[:170])}</i>")
        last_error = str(record.get("last_error") or "")
        if last_error:
            lines.append(f"   last error: <code>{_esc(last_error[:140])}</code>")
        lines.append("")

    lines.append("<b>Chain</b> · " + (" → ".join(f"<code>{_esc(n)}</code>" for n in chain) or "<i>empty</i>"))
    lines.append("<i>🟢 healthy · 🟡 recovered recently · 🟠 degraded · 🔴 unavailable</i>")
    return "\n".join(lines)


def engine_degraded(
    *,
    engine: str,
    consecutive: int,
    threshold: int,
    error: str,
    job_id: str,
    remaining: list[str],
    cooldown: int,
) -> str:
    """Instant DM when one engine keeps failing (major-failure alarm)."""
    fallback = ", ".join(remaining) or "none — the next failure will reach users"
    return (
        "🚨 <b>ENGINE DEGRADED</b>\n"
        f"engine <b>{_esc(engine)}</b> failed <b>{consecutive}</b>× in a row "
        f"(threshold {threshold})\n"
        f"last error <code>{_esc(error[:220])}</code>\n"
        f"job <code>{_esc(job_id)}</code>\n"
        f"still available · {_esc(fallback)}\n\n"
        f"<i>Users are unaffected while a fallback engine is healthy. "
        f"Next alert for this engine in ~{cooldown // 60} min.</i>"
    )


def engine_state_report(
    *,
    health: dict[str, bool],
    details: dict[str, str],
    chain: list[str],
    changed: bool,
) -> str:
    """Boot-time (and change-only) engine availability report for the owner."""
    lines = [
        "🔌 <b>ENGINE STATE " + ("CHANGED" if changed else "AT BOOT</b>") + "",
        "",
    ]
    for name, up in health.items():
        icon = "🟢" if up else "🔴"
        lines.append(f"{icon} <b>{_esc(name)}</b> · {'ready' if up else 'unavailable'}")
        detail = details.get(name) or ""
        if detail:
            lines.append(f"   <i>{_esc(detail[:160])}</i>")
    chain_text = " → ".join(f"<code>{_esc(n)}</code>" for n in chain) or "<i>empty — nothing can download!</i>"
    lines += [
        "",
        f"<b>Chain</b> · {chain_text}",
        "<i>Run /engines any time to see success rates per method.</i>",
    ]
    return "\n".join(lines)
