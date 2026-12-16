"""Download engines, in the order the pipeline tries them.

1. :class:`TypeTubeEngine`      — Python SDK, needs an API key
2. :class:`TypeTubeNodeEngine`  — JavaScript SDK via the Node bridge (key optional)
3. :class:`YtDlpEngine`         — universal fallback, no key
"""

from app.engines.base import BaseEngine
from app.engines.typetube_engine import TypeTubeEngine
from app.engines.typetube_node_engine import TypeTubeNodeEngine
from app.engines.ytdlp_engine import YtDlpEngine

__all__ = ["BaseEngine", "TypeTubeEngine", "TypeTubeNodeEngine", "YtDlpEngine"]
