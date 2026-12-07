from __future__ import annotations

import hashlib
import hmac
import re


FINGERPRINT = re.compile(r"^[a-f0-9]{64}$")


def object_fingerprint(
    key: str,
    *,
    source: str,
    survey: str,
    source_object_id: str,
) -> str:
    if len(key) < 32:
        raise RuntimeError("object fingerprint key is too short")
    values = (source, survey, source_object_id)
    if any(
        not isinstance(value, str)
        or not value
        or len(value) > 256
        or value != value.strip()
        or any(ord(character) < 32 or ord(character) == 127 for character in value)
        for value in values
    ):
        raise RuntimeError("object fingerprint identity is invalid")
    return hmac.new(
        key.encode("utf-8"),
        "\0".join(values).encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def require_object_fingerprint(value: object) -> str:
    if not isinstance(value, str) or not FINGERPRINT.fullmatch(value):
        raise RuntimeError("object fingerprint is invalid")
    return value
