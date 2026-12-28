from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

from .core import Trace


class Store:
    """Traces in one SQLite file."""

    def __init__(self, path: str | Path = "traces.db"):
        self._db = sqlite3.connect(str(path), check_same_thread=False)
        self._lock = threading.Lock()
        with self._lock, self._db:
            self._db.execute(
                "CREATE TABLE IF NOT EXISTS traces "
                "(id TEXT PRIMARY KEY, name TEXT, status TEXT, started REAL, body TEXT)"
            )

    def save(self, trace: Trace) -> None:
        row = (trace.id, trace.name, trace.status, trace.started, json.dumps(trace.to_dict()))
        with self._lock, self._db:
            self._db.execute("INSERT OR REPLACE INTO traces VALUES (?, ?, ?, ?, ?)", row)

    def load(self, trace_id: str) -> Trace:
        with self._lock:
            rows = self._db.execute(
                "SELECT body FROM traces WHERE substr(id, 1, ?) = ? LIMIT 2", (len(trace_id), trace_id)
            ).fetchall()
        if len(rows) != 1:
            raise KeyError(f"{'several traces start' if rows else 'no trace starts'} with {trace_id!r}")
        return Trace.from_dict(json.loads(rows[0][0]))

    def list(self, limit: int = 20) -> list[dict]:
        with self._lock:
            rows = self._db.execute(
                "SELECT id, name, status, started FROM traces ORDER BY started DESC LIMIT ?", (limit,)
            ).fetchall()
        return [dict(zip(("id", "name", "status", "started"), r)) for r in rows]

    def close(self) -> None:
        self._db.close()
