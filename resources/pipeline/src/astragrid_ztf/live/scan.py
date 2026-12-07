from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Iterable

from ..babamul_io import client, current_jd, retry_api_call
from ..identifiers import canonical_candid
from ..measurements import detection_row
from ..util import write_json


def _passes_post_filters(candidate: Any, post_filters: dict, candid: str) -> bool:
    minimum = int(post_filters.get("minimum_ndethist", 0))
    if int(getattr(candidate, "ndethist", 0) or 0) < minimum:
        return False

    if post_filters.get("require_valid_current_alert"):
        row = detection_row(
            candidate,
            candid=candid,
        )
        if not row["valid_alert_positive_detection"]:
            return False

    max_age = post_filters.get("max_candidate_age_days")
    if max_age is not None:
        age = current_jd() - float(candidate.jd)
        if age > float(max_age):
            return False

    return True


def _alert_row(alert: Any) -> tuple[Any, dict[str, Any]]:
    object_id = str(getattr(alert, "objectId", "")).strip()
    if not object_id or len(object_id) > 128 or any(ord(char) < 32 or ord(char) == 127 for char in object_id):
        raise ValueError("Live alert objectId is missing")
    top_level_candid = canonical_candid(getattr(alert, "candid", None))
    if len(top_level_candid) > 32:
        raise ValueError("Live alert candid is too long")
    candidate = getattr(alert, "candidate", None)
    if candidate is None:
        raise ValueError("Live alert candidate is missing")
    nested_raw = getattr(candidate, "candid", None)
    if nested_raw is not None and canonical_candid(nested_raw) != top_level_candid:
        raise ValueError("Live alert top-level and nested candid differ")
    jd = float(candidate.jd)
    if not math.isfinite(jd) or jd <= 0:
        raise ValueError("Live alert candidate JD is invalid")
    return candidate, {
        "object_id": object_id,
        "candid": top_level_candid,
        "jd": jd,
        "ra": getattr(candidate, "ra", None),
        "dec": getattr(candidate, "dec", None),
        "magpsf": getattr(candidate, "magpsf", None),
        "drb": getattr(candidate, "drb", None),
        "ndethist": getattr(candidate, "ndethist", None),
    }


def select_live_candidates(
    alerts: Iterable[Any],
    post_filters: dict | None = None,
) -> list[dict[str, Any]]:
    """Select the newest eligible alert per object independent of provider order."""
    post_filters = post_filters or {}
    best_by_object: dict[str, dict[str, Any]] = {}
    for alert in alerts:
        try:
            candidate, row = _alert_row(alert)
            if not _passes_post_filters(candidate, post_filters, row["candid"]):
                continue
        except (AttributeError, TypeError, ValueError, OverflowError):
            # One malformed provider row cannot suppress a later valid alert.
            continue
        existing = best_by_object.get(row["object_id"])
        if existing is None or (row["jd"], int(row["candid"])) > (
            existing["jd"], int(existing["candid"]),
        ):
            best_by_object[row["object_id"]] = row

    rows = sorted(
        best_by_object.values(),
        key=lambda row: (-float(row["jd"]), -int(row["candid"]), row["object_id"]),
    )
    if len({row["candid"] for row in rows}) != len(rows):
        raise ValueError("Live scan returned one candid for multiple objects")
    return rows


def cmd_scan_live(args: Any) -> None:
    start_jd = float(args.start_jd)
    end_jd = float(args.end_jd)
    if (
        not math.isfinite(start_jd)
        or not math.isfinite(end_jd)
        or start_jd <= 0
        or end_jd <= start_jd
        or end_jd - start_jd >= 1
    ):
        raise ValueError("Live scan requires one positive provider window narrower than one Julian day")

    get_alerts, _get_cross, _get_cutouts, _get_object, _profile = client()
    config = json.loads(Path(args.filter).read_text(encoding="utf-8"))
    filters = config["filters"]
    post_filters = config.get("post_filters", {})

    alerts = retry_api_call(
        lambda: list(get_alerts(
            "ZTF", start_jd=start_jd, end_jd=end_jd, **filters,
        ))
    )
    rows = select_live_candidates(alerts, post_filters)

    write_json(Path(args.output), {
        "schema_version": "live-scan-batch-v1",
        "selection_version": "live-newest-eligible-per-object-v1",
        "window": {"start_jd": start_jd, "end_jd": end_jd},
        "filters": filters,
        "post_filters": post_filters,
        "candidates": rows,
    })
    print(f"Saved {len(rows)} candidates to {args.output}")
