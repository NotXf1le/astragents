from __future__ import annotations

from typing import Any


_CANONICAL_DECIMAL_MESSAGE = "candid must be a canonical non-negative decimal string"


def canonical_candid(value: Any, *, allow_missing: bool = False) -> str | None:
    """Return a lossless canonical ZTF candid.

    The identifier can exceed JavaScript's safe integer range.  Only exact
    non-negative Python integers and canonical ASCII decimal strings are
    accepted.  Floats, booleans, signs, whitespace, exponent notation,
    leading zeroes, and Unicode digits are rejected.
    """
    if value is None or value == "":
        if allow_missing:
            return None
        raise ValueError(_CANONICAL_DECIMAL_MESSAGE)
    if isinstance(value, bool):
        raise ValueError(_CANONICAL_DECIMAL_MESSAGE)
    if isinstance(value, int):
        if value < 0:
            raise ValueError(_CANONICAL_DECIMAL_MESSAGE)
        return str(value)
    if isinstance(value, str):
        if value == "0" or (
            value
            and value.isascii()
            and value.isdecimal()
            and not value.startswith("0")
        ):
            return value
    raise ValueError(_CANONICAL_DECIMAL_MESSAGE)
