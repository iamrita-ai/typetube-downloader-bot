"""The ETA card is the product's face: assert its contract."""

from __future__ import annotations

from app.core.types import Job, MediaKind, Progress, Stage
from app.ui.progress import render_card


def _job() -> Job:
    return Job(
        id="abc123",
        user_id=1,
        chat_id=1,
        url="https://youtu.be/dQw4w9WgXcQ",
        kind=MediaKind.VIDEO,
        quality="720p",
    )


def test_download_card_shows_percentage_bytes_speed_and_eta():
    card = render_card(
        _job(),
        Progress(
            stage=Stage.DOWNLOADING,
            downloaded=25 * 1024 * 1024,
            total=50 * 1024 * 1024,
            speed=2 * 1024 * 1024,
        ),
        frame=2,
    )
    assert "50.0%" in card
    assert "25.00 MB" in card
    assert "50.00 MB" in card
    assert "MB/s" in card
    assert "ETA" in card
    assert "Downloading" in card


def test_upload_card_mentions_part_number():
    card = render_card(_job(), Progress(stage=Stage.UPLOADING, percent=40.0), frame=1, part=(2, 3))
    assert "Uploading" in card
    assert "Part" in card and "2" in card and "3" in card


def test_indeterminate_card_never_crashes():
    card = render_card(_job(), Progress(stage=Stage.RESOLVING), frame=0)
    assert "--%" in card
    assert "Resolving" in card


def test_card_is_html_escaped():
    job = _job()
    job.url = "https://example.com/?a=<script>"
    card = render_card(job, Progress(stage=Stage.DOWNLOADING, percent=1), frame=0)
    assert "<script>" not in card


def test_eta_is_derived_when_engine_only_reports_bytes():
    progress = Progress(stage=Stage.DOWNLOADING, downloaded=100, total=1000, speed=100)
    assert progress.resolved_percent() == 10
    assert progress.resolved_eta() == 9
