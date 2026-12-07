from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from typing import Callable, TypeVar


T = TypeVar("T")

_BABAMUL_API_BASE_URL_ENV = "BABAMUL_API_BASE_URL"
_OFFICIAL_API_BASE_URLS = frozenset(
    {
        "https://babamul.caltech.edu/api/babamul",
        "https://babamul.umn.edu/api/babamul",
    }
)


def require_token() -> None:
    if not os.environ.get("BABAMUL_API_TOKEN"):
        raise RuntimeError("BABAMUL_API_TOKEN is not set")


def _configure_api_base_url() -> None:
    configured = os.environ.get(_BABAMUL_API_BASE_URL_ENV)
    if configured is None:
        return

    selected = configured.strip().rstrip("/")
    if selected not in _OFFICIAL_API_BASE_URLS:
        raise RuntimeError(
            f"{_BABAMUL_API_BASE_URL_ENV} must identify an official Babamul API endpoint"
        )

    from babamul import config as babamul_config

    # Babamul 0.1.0a7 has no public base-URL setting, but get_base_url() reads
    # this module-owned map on every request. Keep the override runner-only and
    # constrained to the two endpoints published by the Babamul client.
    babamul_config.API_URLS["production"] = selected


def client():
    require_token()
    import httpx

    if (
        httpx.__version__ != "0.28.1"
        or not hasattr(httpx, "request")
        or not hasattr(httpx, "RequestError")
    ):
        raise RuntimeError(f"Incompatible httpx: {httpx.__version__}")

    _configure_api_base_url()

    from babamul.api import (
        get_alerts,
        get_cross_matches,
        get_cutouts,
        get_object,
        get_profile,
    )

    return get_alerts, get_cross_matches, get_cutouts, get_object, get_profile


def retry_api_call(
    operation: Callable[[], T],
    *,
    attempts: int = 3,
    base_delay: float = 0.5,
) -> T:
    """Retry transient Babamul transport and server failures only."""
    if attempts < 1:
        raise ValueError("attempts must be positive")

    import httpx
    from babamul.exceptions import APIError

    for attempt in range(1, attempts + 1):
        try:
            return operation()
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if status not in {408, 425, 429} and status < 500:
                raise
            if attempt == attempts:
                raise
        except httpx.RequestError:
            if attempt == attempts:
                raise
        except APIError as exc:
            status = exc.status_code
            if status is not None and status not in {408, 425, 429} and status < 500:
                raise
            if attempt == attempts:
                raise
        time.sleep(base_delay * (2 ** (attempt - 1)))

    raise RuntimeError("unreachable retry state")


def current_jd() -> float:
    return datetime.now(timezone.utc).timestamp() / 86400.0 + 2440587.5


def day_windows(days: float, width: float = 0.99):
    """Yield non-overlapping API windows no wider than one Julian day."""
    if days <= 0:
        raise ValueError("days must be positive")
    if not 0 < width < 1:
        raise ValueError("width must be between 0 and 1 Julian day")

    now = current_jd()
    lower = now - days
    end = now

    while end > lower:
        start = max(lower, end - width)
        yield start, end
        end = start
