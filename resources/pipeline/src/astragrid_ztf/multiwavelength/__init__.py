"""Deterministic, packet-bound multiwavelength context for Live decisions.

The package keeps lightweight normalization utilities importable without the
full astronomy runtime.  Build/verify entry points import their heavier packet
and astrometry dependencies only when called.
"""

from __future__ import annotations

from typing import Any


def build_multiwavelength_investigation(*args: Any, **kwargs: Any) -> Any:
    from .investigation import build_multiwavelength_investigation as implementation

    return implementation(*args, **kwargs)


def verify_multiwavelength_investigation(*args: Any, **kwargs: Any) -> Any:
    from .investigation import verify_multiwavelength_investigation as implementation

    return implementation(*args, **kwargs)


__all__ = ["build_multiwavelength_investigation", "verify_multiwavelength_investigation"]
