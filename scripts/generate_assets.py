#!/usr/bin/env python3
"""Regenerate the bundled ETA spinner animations.

    python scripts/generate_assets.py

The GIFs are used when ``PROGRESS_MODE=animation``: the bot sends the animation
once and then live-edits its caption, so users get real motion *and* real data
without extra API calls.

Pure Pillow, no external assets. Committed output:
    assets/eta_download.gif
    assets/eta_upload.gif
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 192
FRAMES = 36
PADDING = 26
WEIGHT = 14


def _arc_frame(progress: float, colour: tuple[int, int, int]) -> Image.Image:
    img = Image.new("RGB", (SIZE, SIZE), (11, 15, 20))
    draw = ImageDraw.Draw(img)
    box = (PADDING, PADDING, SIZE - PADDING, SIZE - PADDING)

    # Track
    draw.arc(box, start=0, end=360, fill=(31, 42, 55), width=WEIGHT)

    # Leading arc grows and shrinks -> classic "indeterminate" feel.
    sweep = 90 + 90 * abs(math.sin(progress * math.pi * 2))
    start = (progress * 360) % 360
    draw.arc(box, start=start, end=start + sweep, fill=colour, width=WEIGHT)

    # Comet dot at the arc head
    head = math.radians(start + sweep)
    radius = (SIZE - 2 * PADDING) / 2
    cx = cy = SIZE / 2
    dot = WEIGHT / 2 + 2
    px, py = cx + radius * math.cos(head), cy + radius * math.sin(head)
    draw.ellipse((px - dot, py - dot, px + dot, py + dot), fill=(255, 255, 255))

    # Three fading trailing dots for a livelier look
    for index, alpha in enumerate((0.55, 0.35, 0.18), start=1):
        angle = head - math.radians(index * 22)
        r = radius - WEIGHT * 0.55
        px, py = cx + r * math.cos(angle), cy + r * math.sin(angle)
        shade = tuple(int(c * alpha) for c in colour)
        draw.ellipse((px - 3, py - 3, px + 3, py + 3), fill=shade)

    return img


def build(path: Path, colour: tuple[int, int, int]) -> None:
    frames = [
        _arc_frame(i / FRAMES, colour).convert("P", palette=Image.ADAPTIVE, colors=64)
        for i in range(FRAMES)
    ]
    frames[0].save(
        path,
        save_all=True,
        append_images=frames[1:],
        duration=70,
        loop=0,
        optimize=True,
        disposal=2,
    )
    print(f"{path} · {path.stat().st_size / 1024:.1f} KB · {FRAMES} frames")


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "assets"
    out.mkdir(exist_ok=True)
    build(out / "eta_download.gif", (56, 189, 248))   # sky blue - downloading
    build(out / "eta_upload.gif", (74, 222, 128))     # green   - uploading
