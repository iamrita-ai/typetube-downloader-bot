# Contributing

Thanks for helping! This project is deliberately small and readable — please keep it that way.

## Quick loop

```bash
git clone https://github.com/iamrita-ai/typetube-downloader-bot.git
cd typetube-downloader-bot
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
pre-commit install           # optional but recommended

make test                    # pytest
make lint                    # ruff
make dev                     # run in polling mode
```

## Ground rules

1. **Users never see backend detail.** Engine names, stack traces, quotas and logs go to
   the owner only (`app/ui/owner_texts.py`). New user copy goes in `app/ui/texts.py`.
2. **One card, throttled.** Never add a second progress message or edit outside
   `StatusItem`/`StatusMessage`. Respect `PROGRESS_INTERVAL`.
3. **Every engine failure must be recoverable.** Raise `EngineError` (fallback allowed) or a
   `PolicyError` subclass (no fallback) — never a bare exception.
4. **No secrets in code, tests, docs or logs.** `.env`, `cookies.txt` and sessions are
   git-ignored; keep it that way.
5. **Tests or it didn't happen.** New logic needs a test; UI strings deserve one too.
6. **Clean up.** Anything written to disk must be removed in a `finally` block.

## Adding an engine

```python
from app.engines.base import BaseEngine

class MyEngine(BaseEngine):
    name = "my-engine"

    @property
    def available(self) -> bool: ...

    async def download(self, url, *, kind, quality, out_dir, on_progress,
                       should_cancel=None, max_bytes=None, max_duration=None): ...
```

Register it in `AppContext.__init__` **before** yt-dlp so it wins when healthy, and add a
pipeline test proving the fallback still works.

## Commit style

Conventional-ish, imperative, <= 72 chars:

```
feat(engines): add vimeo adapter
fix(progress): obey retry_after on caption edits
docs(render): clarify PUBLIC_BASE_URL ordering
```

## Pull requests

Fill in the PR template, keep diffs focused, and make sure CI (lint · tests · docker build)
is green.
