from __future__ import annotations

import csv
import hashlib
import hmac
import json
import os
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from astropy.time import Time


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def jd_from_iso(value: str) -> float:
    return float(Time(value, format="isot", scale="utc").jd)


def iso_from_jd(value: float) -> str:
    return str(Time(value, format="jd", scale="utc").isot)


def canonical_json(data: Any) -> bytes:
    return json.dumps(
        data,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")

    def json_default(value: Any):
        if isinstance(value, (datetime, Path)):
            return str(value)
        raise TypeError(f"Cannot serialize {type(value)!r} to JSON")

    payload = json.dumps(
        data,
        ensure_ascii=False,
        indent=2,
        allow_nan=False,
        default=json_default,
    )
    try:
        temporary.write_text(payload, encoding="utf-8")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def packet_secret(explicit: str | None = None) -> str:
    value = explicit or os.environ.get("ASTRAGRID_PACKET_SECRET")
    if value:
        if len(value) < 16:
            raise RuntimeError("ASTRAGRID_PACKET_SECRET must contain at least 16 characters")
        return value
    return secrets.token_hex(32)


def opaque_packet_id(
    secret: str,
    object_id: str,
    snapshot_jd: float,
    trigger_candid: str | None = None,
) -> str:
    identity = f"{object_id}|{snapshot_jd:.8f}"
    if trigger_candid is not None:
        identity += f"|{trigger_candid}"
    message = identity.encode()
    digest = hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()[:16]
    return f"agpkt_{digest}"


def write_csv(path: Path, rows: list[dict[str, Any]], fieldnames: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(
            stream,
            fieldnames=fieldnames,
            extrasaction="ignore",
        )
        writer.writeheader()
        writer.writerows(rows)


def select_evenly(items: list[Any], maximum: int) -> list[Any]:
    if maximum <= 0:
        raise ValueError("maximum must be positive")
    if len(items) <= maximum:
        return items
    if maximum == 1:
        return [items[0]]

    indices = sorted(
        {
            round(index * (len(items) - 1) / (maximum - 1))
            for index in range(maximum)
        }
    )
    return [items[index] for index in indices]


def build_sha256sums(root: Path) -> str:
    lines = []
    for path in sorted(root.rglob("*")):
        if path.is_file() and path.name != "SHA256SUMS":
            lines.append(
                f"{sha256_file(path)}  {path.relative_to(root).as_posix()}"
            )
    return "\n".join(lines) + "\n"
