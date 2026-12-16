"""Router registration."""

from __future__ import annotations

from aiogram import Dispatcher

from app.handlers import callbacks, common, download, owner


def setup_routers(dp: Dispatcher) -> None:
    """Order matters: owner first, then menus, then the catch-all downloader."""
    dp.include_router(owner.router)
    dp.include_router(common.router)
    dp.include_router(callbacks.router)
    dp.include_router(download.router)


__all__ = ["setup_routers"]
