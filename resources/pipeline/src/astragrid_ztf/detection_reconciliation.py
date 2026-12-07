from __future__ import annotations

import math
import re
from typing import Any

from .measurements import finite_float, integer, positive_difference, psf_snr, value


DETECTION_EVENT_RECONCILIATION_VERSION = "ztf-detection-event-reconciliation-v2"
DETECTION_SOURCE_LEDGER_VERSION = "ztf-detection-source-ledger-v1"
# The tolerance is only for serialization/transport noise. At 1e-9 day it is
# about 86 microseconds, far below a distinct ZTF exposure cadence.
DETECTION_EVENT_JD_ABSOLUTE_TOLERANCE_DAYS = 1e-9
DETECTION_EVENT_TRANSPORT_RELATIVE_TOLERANCE = 1e-4
DETECTION_EVENT_COORDINATE_ABSOLUTE_TOLERANCE_DEG = 1e-7

_SOURCE_KINDS = {"get_alerts", "get_object_current", "prv_candidate"}
_SOURCE_PRIORITY = {"get_alerts": 0, "get_object_current": 1, "prv_candidate": 2}
_MEASUREMENT_FIELDS = (
    "jd", "band", "isdiffpos", "pid", "field", "rcid", "magpsf",
    "sigmapsf", "diffmaglim", "psfFlux", "psfFluxErr", "snr_psf", "ra", "dec",
    "nbad", "nneg", "mindtoedge", "drb", "drbversion",
)


def canonical_candid(raw: Any) -> str:
    text = str(raw)
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)", text):
        raise ValueError("trigger_candid must be a canonical decimal string")
    return text


def transport_values_match(left: float, right: float) -> bool:
    return math.isclose(
        left,
        right,
        rel_tol=DETECTION_EVENT_TRANSPORT_RELATIVE_TOLERANCE,
        abs_tol=0.0,
    )


def _optional_value(obj: Any, name: str, default: Any = None) -> Any:
    return value(obj, name, default)


def _detection_band(point: Any) -> str | None:
    raw = _optional_value(point, "band")
    if raw is None:
        fid = integer(_optional_value(point, "fid"))
        raw = {1: "g", 2: "r", 3: "i"}.get(fid)
    if hasattr(raw, "value"):
        raw = raw.value
    normalized = str(raw).strip().lower() if raw is not None else ""
    return normalized if normalized in {"g", "r", "i"} else None


def _detection_bucket(point: Any) -> tuple[float, str, bool]:
    jd = finite_float(_optional_value(point, "jd"))
    band = _detection_band(point)
    sign = positive_difference(_optional_value(point, "isdiffpos"))
    if jd is None or band is None or sign is None:
        raise RuntimeError("DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE")
    return jd, band, sign


def _numeric_pair(point: Any, left: str, right: str) -> tuple[float, float] | None:
    first = finite_float(_optional_value(point, left))
    second = finite_float(_optional_value(point, right))
    return None if first is None or second is None else (first, second)


def _pairs_match(left: tuple[float, float], right: tuple[float, float]) -> bool:
    return all(transport_values_match(a, b) for a, b in zip(left, right, strict=True))


def _same_epoch(left: Any, right: Any) -> bool:
    left_jd, left_band, left_sign = _detection_bucket(left)
    right_jd, right_band, right_sign = _detection_bucket(right)
    return (
        abs(left_jd - right_jd) <= DETECTION_EVENT_JD_ABSOLUTE_TOLERANCE_DAYS
        and left_band == right_band
        and left_sign is right_sign
    )


def _same_time_and_band(left: Any, right: Any) -> bool:
    left_jd, left_band, _left_sign = _detection_bucket(left)
    right_jd, right_band, _right_sign = _detection_bucket(right)
    return (
        abs(left_jd - right_jd) <= DETECTION_EVENT_JD_ABSOLUTE_TOLERANCE_DAYS
        and left_band == right_band
    )


def _exposure_conflicts(left: Any, right: Any) -> bool:
    for field in ("pid", "field", "rcid"):
        left_value = integer(_optional_value(left, field))
        right_value = integer(_optional_value(right, field))
        if left_value is not None and right_value is not None and left_value != right_value:
            return True
    return False


def _coordinates(point: Any) -> tuple[float, float] | None:
    return _numeric_pair(point, "ra", "dec")


def _validate_compatible(left: Any, right: Any) -> None:
    if not _same_epoch(left, right) or _exposure_conflicts(left, right):
        raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")
    for fields in (("psfFlux", "psfFluxErr"), ("magpsf", "sigmapsf")):
        left_pair = _numeric_pair(left, *fields)
        right_pair = _numeric_pair(right, *fields)
        if left_pair is not None and right_pair is not None and not _pairs_match(left_pair, right_pair):
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")
    for field in ("diffmaglim", "mindtoedge", "drb"):
        left_value = finite_float(_optional_value(left, field))
        right_value = finite_float(_optional_value(right, field))
        if left_value is not None and right_value is not None and not transport_values_match(left_value, right_value):
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")
    for field in ("nbad", "nneg"):
        left_value = integer(_optional_value(left, field))
        right_value = integer(_optional_value(right, field))
        if left_value is not None and right_value is not None and left_value != right_value:
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")
    left_version = (
        _optional_value(left, "drbversion")
        or _optional_value(left, "drb_version")
    )
    right_version = (
        _optional_value(right, "drbversion")
        or _optional_value(right, "drb_version")
    )
    if left_version is not None and right_version is not None and str(left_version) != str(right_version):
        raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")
    left_coordinates = _coordinates(left)
    right_coordinates = _coordinates(right)
    if left_coordinates is not None and right_coordinates is not None:
        if any(
            not math.isclose(a, b, rel_tol=0.0, abs_tol=DETECTION_EVENT_COORDINATE_ABSOLUTE_TOLERANCE_DEG)
            for a, b in zip(left_coordinates, right_coordinates, strict=True)
        ):
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")


def _has_matching_measurement(left: Any, right: Any) -> bool:
    left_pid = integer(_optional_value(left, "pid"))
    right_pid = integer(_optional_value(right, "pid"))
    if left_pid is not None and left_pid == right_pid:
        return True
    left_field_rcid = _numeric_pair(left, "field", "rcid")
    right_field_rcid = _numeric_pair(right, "field", "rcid")
    if left_field_rcid is not None and left_field_rcid == right_field_rcid:
        return True
    for fields in (("psfFlux", "psfFluxErr"), ("magpsf", "sigmapsf"), ("ra", "dec")):
        left_pair = _numeric_pair(left, *fields)
        right_pair = _numeric_pair(right, *fields)
        if left_pair is None or right_pair is None:
            continue
        if fields == ("ra", "dec"):
            return all(
                math.isclose(a, b, rel_tol=0.0, abs_tol=DETECTION_EVENT_COORDINATE_ABSOLUTE_TOLERANCE_DEG)
                for a, b in zip(left_pair, right_pair, strict=True)
            )
        return _pairs_match(left_pair, right_pair)
    return False


def _has_detection_identity(point: Any) -> bool:
    if integer(_optional_value(point, "pid")) is not None:
        return True
    if _numeric_pair(point, "field", "rcid") is not None:
        return True
    return any(
        _numeric_pair(point, *fields) is not None
        for fields in (("psfFlux", "psfFluxErr"), ("magpsf", "sigmapsf"), ("ra", "dec"))
    )


def _possible_same_event(left: Any, right: Any) -> bool:
    return _same_epoch(left, right) and not _exposure_conflicts(left, right)


def _validate_event_records(records: list[dict[str, Any]]) -> None:
    for left_index, left in enumerate(records):
        for right in records[left_index + 1:]:
            _validate_compatible(left["point"], right["point"])


def _normalized_measurement(point: Any) -> dict[str, Any]:
    return {
        "jd": _detection_bucket(point)[0],
        "band": _detection_bucket(point)[1],
        "isdiffpos": _detection_bucket(point)[2],
        "pid": integer(_optional_value(point, "pid")),
        "field": integer(_optional_value(point, "field")),
        "rcid": integer(_optional_value(point, "rcid")),
        "magpsf": finite_float(_optional_value(point, "magpsf")),
        "sigmapsf": finite_float(_optional_value(point, "sigmapsf")),
        "diffmaglim": finite_float(_optional_value(point, "diffmaglim")),
        "psfFlux": finite_float(_optional_value(point, "psfFlux")),
        "psfFluxErr": finite_float(_optional_value(point, "psfFluxErr")),
        "snr_psf": psf_snr(point),
        "ra": finite_float(_optional_value(point, "ra")),
        "dec": finite_float(_optional_value(point, "dec")),
        "nbad": integer(_optional_value(point, "nbad")),
        "nneg": integer(_optional_value(point, "nneg")),
        "mindtoedge": finite_float(_optional_value(point, "mindtoedge")),
        "drb": finite_float(_optional_value(point, "drb")),
        "drbversion": _optional_value(point, "drbversion")
        or _optional_value(point, "drb_version"),
    }


def _selection_rank(record: dict[str, Any]) -> tuple[int, int, int, int]:
    measurement = record["measurement"]
    populated = sum(measurement.get(field) is not None for field in _MEASUREMENT_FIELDS)
    return (
        int(record["candid"] is not None),
        populated,
        -_SOURCE_PRIORITY[record["source_kind"]],
        -record["source_index"],
    )


def _ledger_measurement(measurement: dict[str, Any], origin: tuple[float, float] | None) -> dict[str, Any]:
    result = {key: value for key, value in measurement.items() if key not in {"ra", "dec"}}
    ra = measurement.get("ra")
    dec = measurement.get("dec")
    result["ra_offset_deg"] = None if origin is None or ra is None else float(ra) - origin[0]
    result["dec_offset_deg"] = None if origin is None or dec is None else float(dec) - origin[1]
    return result


def reconcile_detection_sources(
    source_records: list[tuple[str, Any, Any]],
) -> tuple[list[tuple[Any, str | None, str]], dict[str, Any]]:
    """Build canonical physical events and a complete verifier-only source ledger."""
    records: list[dict[str, Any]] = []
    source_counters = {kind: 0 for kind in _SOURCE_KINDS}
    for source_kind, point, raw_candid in source_records:
        if source_kind not in _SOURCE_KINDS:
            raise ValueError(f"Unsupported detection source kind: {source_kind}")
        source_counters[source_kind] += 1
        candid_value = raw_candid if raw_candid is not None else _optional_value(point, "candid")
        candid = canonical_candid(candid_value) if candid_value is not None else None
        measurement = _normalized_measurement(point)
        if candid is None and not _has_detection_identity(point):
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE")
        records.append({
            "source_record_id": f"{source_kind}:{source_counters[source_kind]:06d}",
            "source_kind": source_kind,
            "source_index": source_counters[source_kind],
            "point": point,
            "candid": candid,
            "measurement": measurement,
        })

    events: list[dict[str, Any]] = []
    by_candid: dict[str, list[dict[str, Any]]] = {}
    candidless: list[dict[str, Any]] = []
    for record in records:
        if record["candid"] is None:
            candidless.append(record)
        else:
            by_candid.setdefault(record["candid"], []).append(record)

    for candid, group in by_candid.items():
        _validate_event_records(group)
        events.append({"candid": candid, "records": list(group)})

    for record in candidless:
        sign_conflicts = [
            event for event in events
            if any(
                _same_time_and_band(existing["point"], record["point"])
                and not _exposure_conflicts(existing["point"], record["point"])
                and positive_difference(_optional_value(existing["point"], "isdiffpos"))
                is not positive_difference(_optional_value(record["point"], "isdiffpos"))
                and _has_matching_measurement(existing["point"], record["point"])
                for existing in event["records"]
            )
        ]
        if sign_conflicts:
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_CONFLICT")
        possible = [
            event for event in events
            if all(
                _possible_same_event(existing["point"], record["point"])
                for existing in event["records"]
            )
        ]
        compatible: list[dict[str, Any]] = []
        for event in possible:
            try:
                for existing in event["records"]:
                    _validate_compatible(existing["point"], record["point"])
            except RuntimeError:
                continue
            if any(
                _has_matching_measurement(existing["point"], record["point"])
                for existing in event["records"]
            ):
                compatible.append(event)
        if len(compatible) > 1:
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_AMBIGUOUS")
        if len(compatible) == 1:
            compatible[0]["records"].append(record)
            continue
        if possible:
            # The same physical bucket exists, but the available measurements
            # either conflict or cannot establish a unique identity.
            for event in possible:
                for existing in event["records"]:
                    _validate_compatible(existing["point"], record["point"])
            raise RuntimeError("DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE")
        events.append({"candid": None, "records": [record]})

    for event in events:
        selected = max(event["records"], key=_selection_rank)
        event["selected"] = selected
    events.sort(key=lambda event: (
        event["selected"]["measurement"]["jd"],
        event["selected"]["measurement"]["band"],
        event["selected"]["measurement"]["isdiffpos"],
        int(event["candid"]) if event["candid"] is not None else math.inf,
        event["selected"]["source_record_id"],
    ))

    coordinates = [
        (record["measurement"].get("ra"), record["measurement"].get("dec"))
        for record in records
        if record["measurement"].get("ra") is not None
        and record["measurement"].get("dec") is not None
    ]
    origin = coordinates[0] if coordinates else None
    ledger_records: list[dict[str, Any]] = []
    ledger_events: list[dict[str, Any]] = []
    canonical_records: list[tuple[Any, str | None, str]] = []
    for event_index, event in enumerate(events, start=1):
        event_id = f"event_{event_index:06d}"
        selected = event["selected"]
        source_ids = sorted(record["source_record_id"] for record in event["records"])
        ledger_events.append({
            "canonical_event_id": event_id,
            "candid": event["candid"],
            "selected_source_record_id": selected["source_record_id"],
            "source_record_ids": source_ids,
        })
        canonical_records.append((selected["point"], event["candid"], event_id))
        for record in event["records"]:
            ledger_records.append({
                "source_record_id": record["source_record_id"],
                "source_kind": record["source_kind"],
                "source_index": record["source_index"],
                "candid": record["candid"],
                "measurement": _ledger_measurement(record["measurement"], origin),
                "disposition": "CANONICAL" if record is selected else "MERGED_ECHO",
                "canonical_event_id": event_id,
            })
    ledger_records.sort(key=lambda record: (record["source_kind"], record["source_index"]))
    ledger = {
        "schema_version": DETECTION_SOURCE_LEDGER_VERSION,
        "reconciliation_version": DETECTION_EVENT_RECONCILIATION_VERSION,
        "status": "COMPLETE",
        "counts": {
            "source_record_count": len(ledger_records),
            "canonical_event_count": len(ledger_events),
            "merged_source_record_count": sum(
                record["disposition"] == "MERGED_ECHO" for record in ledger_records
            ),
        },
        "records": ledger_records,
        "events": ledger_events,
    }
    return canonical_records, ledger
