"""Splitting logic decides how a 2 GB file reaches a 50 MB-API bot."""

from __future__ import annotations

from app.utils.files import plan_split

MB = 1024 * 1024


def test_small_file_is_not_split():
    plan = plan_split(10 * MB, 50 * MB)
    assert plan.parts == 1
    assert not plan.needs_split
    assert plan.part_bytes == 10 * MB


def test_every_part_fits_under_the_limit():
    size = 2 * 1024 * MB
    limit = 50 * MB
    plan = plan_split(size, limit)
    assert plan.needs_split
    assert plan.parts > 1
    assert plan.part_bytes * plan.parts >= size
    assert plan.part_bytes <= limit


def test_two_gigabyte_under_local_api():
    size = 1900 * MB
    plan = plan_split(size, 2000 * MB)
    assert plan.parts == 1


def test_degenerate_inputs():
    assert plan_split(0, MB).parts == 1
    assert plan_split(MB, 0).parts == 1


def test_boundary_exactly_at_limit():
    assert plan_split(50 * MB, 50 * MB).parts == 1
    assert plan_split(50 * MB + 1, 50 * MB).parts == 2
