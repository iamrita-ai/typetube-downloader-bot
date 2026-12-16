"""The no-API-key Node engine: event mapping, failure translation, real subprocess.

The integration test runs a *stub* bridge with the real `node` binary, so the
NDJSON contract, file discovery and progress plumbing are exercised for real
without touching the TypeTube cluster.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from app.core.types import CancelledByUser, EngineError, FileTooLarge, MediaKind, MediaTooLong, Progress, Stage
from app.engines.typetube_node_engine import TypeTubeNodeEngine, map_event_progress

NODE = shutil.which("node")

STUB_BRIDGE = r"""
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const payload = JSON.parse(process.argv[2] ?? "{}");
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");

if (payload.url.includes("boom")) {
  emit({ type: "error", message: "cluster said no", code: 1 });
  process.exit(1);
}
if (payload.url.includes("huge")) {
  emit({ type: "error", message: "file too large: 3000000000 bytes", code: 2, policy: "too_large" });
  process.exit(2);
}
if (payload.url.includes("long")) {
  emit({ type: "meta", title: "long one", duration: 99_999 });
  process.exit(2);
}

emit({ type: "meta", id: "vid1", title: "Stub track", uploader: "Stub artist", duration: 61, thumbnail: "" });
emit({ type: "heartbeat" });
emit({ type: "progress", downloaded: 512, total: 1024, percent: 50, speed: 2048, stage: "downloading" });
emit({ type: "progress", downloaded: 1024, total: 1024, percent: 100, speed: 0, stage: "muxing" });

mkdirSync(dirname(payload.output), { recursive: true });
writeFileSync(payload.output, "z".repeat(1024));
emit({ type: "done", output: payload.output, size: 1024, title: "Stub track", uploader: "Stub artist", duration: 61 });
"""


# Emits exactly one JSON verdict followed by a newline. Built with json.dumps so no
# backslash escaping can ever corrupt the generated JavaScript.
def _probe_stub(bridge: Path, verdict: dict) -> None:
    literal = json.dumps(json.dumps(verdict))
    (bridge / "index.mjs").write_text(
        "process.stdout.write(" + literal + " + String.fromCharCode(10));\n"
    )


def _bridge_dir(tmp_path: Path) -> Path:
    bridge = tmp_path / "bridge"
    bridge.mkdir()
    (bridge / "index.mjs").write_text(STUB_BRIDGE)
    (bridge / "node_modules" / "typetube").mkdir(parents=True)
    return bridge


# ------------------------------------------------------------------ pure parts
def test_progress_mapping_uses_real_byte_counters():
    progress = map_event_progress(
        {"type": "progress", "downloaded": 5_000_000, "total": 10_000_000, "percent": 50, "speed": 1_000_000}
    )
    assert isinstance(progress, Progress)
    assert progress.stage is Stage.DOWNLOADING
    assert progress.downloaded == 5_000_000
    assert progress.total == 10_000_000
    assert progress.resolved_percent() == 50.0
    assert progress.resolved_eta() == 5


def test_muxing_maps_to_converting_stage():
    assert map_event_progress({"type": "progress", "percent": 100, "stage": "muxing"}).stage is Stage.CONVERTING


def test_non_progress_events_are_ignored():
    assert map_event_progress({"type": "meta"}) is None
    assert map_event_progress({"type": "heartbeat"}) is None


def test_parse_size():
    assert TypeTubeNodeEngine._parse_size("file too large: 3000000000 bytes") == 3000000000
    assert TypeTubeNodeEngine._parse_size("no digits here") == 0


def test_failure_translation():
    engine = TypeTubeNodeEngine(Path("/nonexistent"))
    assert isinstance(engine._translate_failure({"message": "done"}, 3, None), CancelledByUser)
    assert isinstance(
        engine._translate_failure({"message": "file too large: 99 bytes", "policy": "too_large"}, 2, 10),
        FileTooLarge,
    )
    assert isinstance(
        engine._translate_failure({"message": "media too long: 999s", "policy": "too_long"}, 2, None),
        MediaTooLong,
    )
    assert isinstance(engine._translate_failure({"message": "nope"}, 1, None), EngineError)


# ------------------------------------------------------------------ availability
def test_unavailable_without_node_modules(tmp_path):
    bridge = tmp_path / "bridge"
    bridge.mkdir()
    (bridge / "index.mjs").write_text("// stub")
    engine = TypeTubeNodeEngine(bridge, node_bin="node")
    assert engine.available is False
    assert "npm install" in engine.detail


def test_disabled_engine_reports_it(tmp_path):
    engine = TypeTubeNodeEngine(_bridge_dir(tmp_path), enabled=False)
    assert engine.available is False
    assert "disabled" in engine.detail


def test_missing_node_binary(tmp_path):
    engine = TypeTubeNodeEngine(_bridge_dir(tmp_path), node_bin="definitely-not-node-xyz")
    assert engine.available is False
    assert "node not found" in engine.detail


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_available_when_everything_is_present(tmp_path):
    engine = TypeTubeNodeEngine(_bridge_dir(tmp_path), node_bin=str(NODE))
    assert engine.available is True
    assert "probe at boot" in engine.detail


@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_failed_probe_disables_the_engine_with_a_reason(tmp_path):
    """typetube@4 needs a key: a rejected probe must switch the engine off."""
    bridge = _bridge_dir(tmp_path)
    _probe_stub(
        bridge,
        {"type": "probe", "ping": True, "auth": False, "reason": "API key or token is required"},
    )
    engine = TypeTubeNodeEngine(bridge, node_bin=str(NODE))
    ok, reason = await engine.probe()
    assert ok is False
    assert "API key or token is required" in reason
    assert engine.available is False
    assert "auth rejected at boot" in engine.detail


@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_successful_probe_keeps_the_engine_in_the_chain(tmp_path):
    bridge = _bridge_dir(tmp_path)
    _probe_stub(bridge, {"type": "probe", "ping": True, "auth": True, "latencyMs": 42})
    engine = TypeTubeNodeEngine(bridge, node_bin=str(NODE))
    ok, _ = await engine.probe()
    assert ok is True
    assert engine.available is True
    assert "boot probe ok" in engine.detail


@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_keyless_override_forces_the_engine_stay_on(tmp_path):
    bridge = _bridge_dir(tmp_path)
    _probe_stub(bridge, {"type": "probe", "auth": False, "reason": "nope"})
    engine = TypeTubeNodeEngine(bridge, node_bin=str(NODE), allow_keyless=True)
    ok, _ = await engine.probe()
    assert ok is False
    assert engine.available is True          # forced on purpose
    assert "keyless forced" in engine.detail


# ------------------------------------------------------- real subprocess (stub)
@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_download_through_a_real_node_process(tmp_path):
    out_dir = tmp_path / "work"
    out_dir.mkdir()
    engine = TypeTubeNodeEngine(_bridge_dir(tmp_path), node_bin=str(NODE))

    events: list[Progress] = []

    async def collect(progress: Progress) -> None:
        events.append(progress)

    result = await engine.download(
        "https://example.com/watch",
        kind=MediaKind.VIDEO,
        quality="720p",
        out_dir=out_dir,
        on_progress=collect,
    )

    assert result.engine == "typetube-node"
    assert result.title == "Stub track"
    assert result.size == 1024
    assert result.duration == 61
    assert [e.stage for e in events] == [Stage.DOWNLOADING, Stage.CONVERTING]
    assert events[0].downloaded == 512


@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_audio_request_and_engine_error(tmp_path):
    out_dir = tmp_path / "work"
    out_dir.mkdir()
    engine = TypeTubeNodeEngine(_bridge_dir(tmp_path), node_bin=str(NODE))

    async def noop(_: Progress) -> None:
        return None

    audio = await engine.download(
        "https://example.com/song", kind=MediaKind.AUDIO, quality="best", out_dir=out_dir, on_progress=noop
    )
    assert audio.kind is MediaKind.AUDIO
    assert audio.path.suffix == ".m4a"

    with pytest.raises(EngineError):
        await engine.download(
            "https://example.com/boom", kind=MediaKind.VIDEO, quality="720p", out_dir=out_dir, on_progress=noop
        )


@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_policy_errors_propagate(tmp_path):
    out_dir = tmp_path / "work"
    out_dir.mkdir()
    engine = TypeTubeNodeEngine(_bridge_dir(tmp_path), node_bin=str(NODE))

    async def noop(_: Progress) -> None:
        return None

    with pytest.raises(FileTooLarge):
        await engine.download(
            "https://example.com/huge", kind=MediaKind.VIDEO, quality="720p",
            out_dir=out_dir, on_progress=noop, max_bytes=50 * 1024 * 1024,
        )

    with pytest.raises(MediaTooLong):
        await engine.download(
            "https://example.com/long", kind=MediaKind.VIDEO, quality="720p",
            out_dir=out_dir, on_progress=noop, max_duration=60,
        )


@pytest.mark.skipif(NODE is None, reason="node is not installed")
async def test_cancel_kills_the_bridge(tmp_path):
    out_dir = tmp_path / "work"
    out_dir.mkdir()
    bridge = _bridge_dir(tmp_path)
    (bridge / "index.mjs").write_text(
        "import { setTimeout as wait } from 'node:timers/promises';\n"
        "process.stdout.write(JSON.stringify({type:'meta',title:'slow'}) + '\\n');\n"
        "await wait(30000);\n"
    )
    engine = TypeTubeNodeEngine(bridge, node_bin=str(NODE), timeout=20)

    async def noop(_: Progress) -> None:
        return None

    with pytest.raises((CancelledByUser, EngineError)):
        await engine.download(
            "https://example.com/slow", kind=MediaKind.VIDEO, quality="720p",
            out_dir=out_dir, on_progress=noop, should_cancel=lambda: True,
        )
