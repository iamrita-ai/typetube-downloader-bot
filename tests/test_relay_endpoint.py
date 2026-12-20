"""The relay endpoint pair: POST /relay and its self-test GET /relay/health."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from app import main as app_main
from app.config import Settings


def _app(monkeypatch, relay_secret: str | None, mt: tuple[int, str] | None = None):
    monkeypatch.setenv("BOT_TOKEN", "123456:test-token")
    monkeypatch.setenv("MODE", "polling")
    if relay_secret:
        monkeypatch.setenv("RELAY_SECRET", relay_secret)
    if mt:
        monkeypatch.setenv("MT_API_ID", str(mt[0]))
        monkeypatch.setenv("MT_API_HASH", mt[1])
    settings = Settings(mode="polling")
    app = app_main.build_web_app(settings, SimpleNamespace(), SimpleNamespace(), SimpleNamespace())
    return settings, app


def _routes(app) -> dict[str, str]:
    return {
        f"{resource.canonical}": sorted(route.method for route in resource)
        for resource, route in ((r, r) for r in app.router.resources())
    }


def test_relay_routes_are_registered(monkeypatch):
    _, app = _app(monkeypatch, "s3cret")
    routes = _routes(app)
    assert routes.get("/relay") == ["POST"]
    assert "GET" in routes.get("/relay/health", []), "aiohttp adds HEAD next to GET"
    assert "POST" not in routes.get("/relay/health", [])


def test_relay_health_requires_the_secret(monkeypatch):
    _, app = _app(monkeypatch, "s3cret")
    handler = next(
        route.handler
        for resource in app.router.resources()
        if resource.canonical == "/relay/health"
        for route in resource
    )
    request = SimpleNamespace(headers={})
    response = asyncio.run(handler(request))
    assert response.status == 403


def test_relay_health_reports_mtproto_state(monkeypatch):
    _, app = _app(monkeypatch, "s3cret", mt=(12345, "0123456789abcdef0123456789abcdef"))
    handler = next(
        route.handler
        for resource in app.router.resources()
        if resource.canonical == "/relay/health"
        for route in resource
    )
    request = SimpleNamespace(headers={"x-relay-secret": "s3cret"})
    response = asyncio.run(handler(request))
    assert response.status == 200
    assert b'"ok":true' in response.body.replace(b" ", b"")
    assert b"max_mb" in response.body
    assert b"0123456789abcdef" not in response.body, "no credentials in the reply"


def test_relay_is_disabled_without_a_secret(monkeypatch):
    _, app = _app(monkeypatch, None)
    handler = next(
        route.handler
        for resource in app.router.resources()
        if resource.canonical == "/relay/health"
        for route in resource
    )
    response = asyncio.run(handler(SimpleNamespace(headers={})))
    assert response.status == 404
