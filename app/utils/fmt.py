"""Formatting helpers: bytes, durations, ETA, progress bars, circular gauges."""

from __future__ import annotations

import math
import re

_SPINNER = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
_CIRCLE = ("○", "◔", "◐", "◓", "◕", "●")
_BARS = "▏▎▍▌▋▊▉█"


def human_bytes(num: float | int | None) -> str:
    """1_234_567 -> '1.18 MB'."""
    if not num or num < 0:
        return "0 B"
    units = ("B", "KB", "MB", "GB", "TB")
    index = min(int(math.log(num, 1024)) if num >= 1 else 0, len(units) - 1)
    value = num / (1024**index)
    if index == 0:
        return f"{int(value)} B"
    return f"{value:.2f} {units[index]}" if value < 100 else f"{value:.1f} {units[index]}"


def human_duration(seconds: float | int | None) -> str:
    """754 -> '12:34', 3725 -> '1:02:05'."""
    if seconds is None or seconds < 0:
        return "--:--"
    total = int(seconds)
    if total < 3600:
        return f"{total // 60:02d}:{total % 60:02d}"
    return f"{total // 3600}:{(total % 3600) // 60:02d}:{total % 60:02d}"


def human_speed(bytes_per_sec: float | None) -> str:
    if not bytes_per_sec or bytes_per_sec <= 0:
        return "--"
    return f"{human_bytes(bytes_per_sec)}/s"


def spinner(frame: int) -> str:
    return _SPINNER[frame % len(_SPINNER)]


def circle_gauge(percent: float | None, *, animate: int = 0) -> str:
    """A tiny circular loading indicator driven by a percentage."""
    if percent is None:
        return _CIRCLE[animate % len(_CIRCLE)]
    level = int(round(max(0.0, min(100.0, percent)) / 100 * (len(_CIRCLE) - 1)))
    return _CIRCLE[level]


def progress_bar(percent: float | None, width: int = 14, *, animate: int = 0) -> str:
    """Smooth bar using fractional block glyphs; '-' when unknown."""
    if percent is None:
        # Indeterminate: sliding head so the bar still looks alive.
        cells = ["░"] * width
        head = animate % width
        cells[head] = "█"
        return "".join(cells)
    filled = max(0.0, min(100.0, percent)) / 100 * width
    whole = int(filled)
    bar = ["█"] * whole
    if whole < width:
        remainder = filled - whole
        bar.append(_BARS[min(int(remainder * len(_BARS)), len(_BARS) - 1)] if remainder else "░")
        bar += ["░"] * (width - len(bar))
    return "".join(bar)[:width]


_URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)


def extract_urls(text: str) -> list[str]:
    """Pull every http(s) link out of a message, de-duplicated, order kept."""
    seen: set[str] = set()
    out: list[str] = []
    for match in _URL_RE.finditer(text or ""):
        url = match.group(0).rstrip(").,]>'\"")
        if url not in seen:
            seen.add(url)
            out.append(url)
    return out


def shorten(text: str, limit: int = 64) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def escape_md(text: str) -> str:
    """Escape for parse_mode=HTML (kept for symmetry in callers)."""
    return (
        (text or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )
