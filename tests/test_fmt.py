"""Formatting helpers power the whole ETA card, so they get real coverage."""

from __future__ import annotations

import pytest

from app.utils.fmt import (
    circle_gauge,
    extract_urls,
    human_bytes,
    human_duration,
    human_speed,
    progress_bar,
    shorten,
    spinner,
)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (0, "0 B"),
        (512, "512 B"),
        (1024, "1.00 KB"),
        (1024 * 1024 * 2.5, "2.50 MB"),
        (1024**3 * 1.5, "1.50 GB"),
        (None, "0 B"),
        (-5, "0 B"),
    ],
)
def test_human_bytes(value, expected):
    assert human_bytes(value) == expected


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [(0, "00:00"), (59, "00:59"), (754, "12:34"), (3725, "1:02:05"), (None, "--:--")],
)
def test_human_duration(seconds, expected):
    assert human_duration(seconds) == expected


def test_human_speed():
    assert human_speed(None) == "--"
    assert human_speed(0) == "--"
    assert human_speed(1024 * 1024) == "1.00 MB/s"


def test_progress_bar_length_is_stable():
    for percent in (None, 0, 12.5, 50, 99.9, 100):
        assert len(progress_bar(percent, 16)) == 16


def test_progress_bar_endpoints():
    assert progress_bar(0, 10) == "░" * 10
    assert progress_bar(100, 10) == "█" * 10


def test_circle_gauge_steps():
    assert circle_gauge(0) == "○"
    assert circle_gauge(100) == "●"
    assert circle_gauge(None, animate=3) == "◓"


def test_spinner_cycles():
    frames = {spinner(i) for i in range(10)}
    assert len(frames) > 4


@pytest.mark.parametrize(
    "text",
    [
        "check https://youtu.be/dQw4w9WgXcQ now",
        "https://www.instagram.com/reel/abc/",
        "look (https://example.com/a.mp4).",
    ],
)
def test_extract_urls(text):
    urls = extract_urls(text)
    assert len(urls) == 1
    assert urls[0].startswith("http")


def test_extract_urls_dedupes_and_keeps_order():
    urls = extract_urls("https://a.com/x https://b.com/y https://a.com/x")
    assert urls == ["https://a.com/x", "https://b.com/y"]


def test_shorten():
    assert shorten("abc", 10) == "abc"
    assert len(shorten("a" * 100, 20)) == 20
