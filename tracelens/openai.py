"""Record any OpenAI-style client without changing how the agent calls it."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from .core import Session


class Reply(dict):
    """A recorded answer that still reads like the client's own object."""

    def __getattr__(self, name: str) -> Any:
        try:
            return _wrap(self[name])
        except KeyError:
            raise AttributeError(name) from None

    def model_dump(self, exclude_none: bool = False, **_) -> dict:
        return {k: v for k, v in self.items() if not (exclude_none and v is None)}


def _wrap(value: Any) -> Any:
    if isinstance(value, dict):
        return Reply(value)
    if isinstance(value, list):
        return [_wrap(v) for v in value]
    return value


def wrap(session: Session, client: Any) -> Any:
    """client.chat.completions.create(...) as before, now recorded."""

    def create(**kwargs):
        if kwargs.get("stream"):
            raise ValueError("TraceLens does not record streams yet. Call with stream=False.")
        return _wrap(session.call("model", kwargs.get("model", "model"), client.chat.completions.create, kwargs))

    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
