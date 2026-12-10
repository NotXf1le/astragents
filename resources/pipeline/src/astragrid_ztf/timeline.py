from __future__ import annotations

import math
from typing import Any, Iterable


PHYSICAL_EVENT_CANONICALIZATION_VERSION = "physical-event-canonicalization-v2"
CUTOUT_SELECTION_VERSION = "role-based-cutout-selection-v2"
_TIME_TOLERANCE_DAYS = 1e-6  # 86.4 ms; far below one ZTF exposure cadence.
_MISSING_TEXT = {"", "null", "none", "nan"}

# These tolerances decide whether two representations disagree materially.  They
# do not decide whether the rows describe one exposure: broker history may carry
# a reprocessed measurement with a different uncertainty for the same JD.
_MATERIAL_NUMERIC_TOLERANCES: dict[str, tuple[float, float]] = {
    "time": (0.0, _TIME_TOLERANCE_DAYS),
    "jd": (0.0, _TIME_TOLERANCE_DAYS),
    "magpsf": (1e-3, 1e-3),
    "sigmapsf": (1e-3, 1e-3),
    "diffmaglim": (1e-3, 1e-3),
    "psfFlux": (1e-3, 1e-6),
    "psfFluxErr": (1e-3, 1e-6),
    "ra": (0.0, 1e-5),
    "dec": (0.0, 1e-5),
}


def _missing(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and value.strip().lower() in _MISSING_TEXT:
        return True
    if isinstance(value, float) and math.isnan(value):
        return True
    return False


def _clean(value: Any) -> Any:
    return None if _missing(value) else value


def _finite(value: Any) -> float | None:
    value = _clean(value)
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None



def _event_time(row: dict[str, Any]) -> float | None:
    for field in ("time", "jd"):
        value = _finite(row.get(field))
        if value is not None:
            return value
    return None

def _truth(value: Any) -> bool | None:
    value = _clean(value)
    if value is True or value == 1:
        return True
    if value is False or value == 0:
        return False
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "t", "1", "+", "positive"}:
            return True
        if normalized in {"false", "f", "0", "-", "negative"}:
            return False
    return None


def normalize_timeline_row(row: dict[str, Any]) -> dict[str, Any]:
    """Normalize CSV/JSON missing-value representations without changing values."""
    return {key: _clean(value) for key, value in row.items()}


def _event_coordinates_compatible(left: dict[str, Any], right: dict[str, Any]) -> bool:
    left_time = _event_time(left)
    right_time = _event_time(right)
    if left_time is None or right_time is None:
        return False
    if abs(left_time - right_time) > _TIME_TOLERANCE_DAYS:
        return False
    if str(_clean(left.get("band")) or "") != str(_clean(right.get("band")) or ""):
        return False
    if _truth(left.get("isdiffpos")) != _truth(right.get("isdiffpos")):
        return False
    for field in ("pid", "field", "rcid"):
        left_value = _clean(left.get(field))
        right_value = _clean(right.get(field))
        if left_value is not None and right_value is not None and str(left_value) != str(right_value):
            return False
    return True


def _same_physical_detection(left: dict[str, Any], right: dict[str, Any]) -> bool:
    """Compatibility helper retained for tests and diagnostic tooling.

    Different non-missing candids are separate alert records.  A candidless
    broker row may still represent the same detector event as a candid-bearing
    alert and is resolved by the group matcher below.
    """
    if not _event_coordinates_compatible(left, right):
        return False
    left_candid = _clean(left.get("candid"))
    right_candid = _clean(right.get("candid"))
    return left_candid is None or right_candid is None or str(left_candid) == str(right_candid)


def _representation_score(row: dict[str, Any]) -> tuple[int, int, int, int]:
    return (
        1 if _clean(row.get("candid")) is not None else 0,
        sum(1 for field in ("pid", "field", "rcid") if _clean(row.get(field)) is not None),
        1 if _truth(row.get("valid_alert_positive_detection")) is not None else 0,
        sum(1 for value in row.values() if not _missing(value)),
    )


def _materially_different(field: str, left: Any, right: Any) -> bool:
    if field in {"band", "isdiffpos"}:
        return str(left) != str(right)
    tolerance = _MATERIAL_NUMERIC_TOLERANCES.get(field)
    if tolerance is None:
        return False
    left_number = _finite(left)
    right_number = _finite(right)
    if left_number is None or right_number is None:
        return str(left) != str(right)
    relative, absolute = tolerance
    return not math.isclose(left_number, right_number, rel_tol=relative, abs_tol=absolute)


def _merge_rows(preferred: dict[str, Any], secondary: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Field-wise merge preserving the more complete alert representation."""
    merged = normalize_timeline_row(preferred)
    material_difference = False
    for key, raw_value in normalize_timeline_row(secondary).items():
        value = _clean(raw_value)
        current = _clean(merged.get(key))
        if current is None and value is not None:
            merged[key] = value
        elif current is not None and value is not None and _materially_different(key, current, value):
            material_difference = True
    return merged, material_difference


def _measurement_distance(left: dict[str, Any], right: dict[str, Any]) -> float:
    """Dimensionless distance used only to resolve multiple same-JD candidates."""
    distances: list[float] = []
    left_mag = _finite(left.get("magpsf"))
    right_mag = _finite(right.get("magpsf"))
    if left_mag is not None and right_mag is not None:
        left_sigma = _finite(left.get("sigmapsf")) or 0.0
        right_sigma = _finite(right.get("sigmapsf")) or 0.0
        scale = max(0.02, math.hypot(left_sigma, right_sigma))
        distances.append(abs(left_mag - right_mag) / scale)
    left_flux = _finite(left.get("psfFlux"))
    right_flux = _finite(right.get("psfFlux"))
    if left_flux is not None and right_flux is not None:
        left_error = _finite(left.get("psfFluxErr"))
        right_error = _finite(right.get("psfFluxErr"))
        if left_error is not None and right_error is not None and left_error > 0 and right_error > 0:
            scale = max(math.hypot(left_error, right_error), 1e-12)
            distances.append(abs(left_flux - right_flux) / scale)
    return sum(distances) / len(distances) if distances else math.inf


def _choose_match(row: dict[str, Any], output: list[dict[str, Any]]) -> tuple[int | None, bool]:
    """Return a unique physical-event match and whether matching was ambiguous."""
    candidates = [
        index
        for index, existing in enumerate(output)
        if _same_physical_detection(existing, row)
    ]
    if not candidates:
        return None, False

    candid = _clean(row.get("candid"))
    if candid is not None:
        same_candid = [
            index
            for index in candidates
            if _clean(output[index].get("candid")) is not None
            and str(output[index].get("candid")) == str(candid)
        ]
        if len(same_candid) == 1:
            return same_candid[0], False
        # A candid-bearing alert must never be absorbed into a different candid.
        candidless = [index for index in candidates if _clean(output[index].get("candid")) is None]
        return (candidless[0], False) if len(candidless) == 1 else (None, len(candidless) > 1)

    # A candidless broker row can correspond to one of several alerts at the
    # same timestamp.  Resolve only a unique, clearly closest representation.
    if len(candidates) == 1:
        return candidates[0], False
    ranked = sorted((_measurement_distance(row, output[index]), index) for index in candidates)
    best_distance, best_index = ranked[0]
    second_distance = ranked[1][0]
    if (math.isfinite(best_distance)
            and best_distance <= 1.0
            and second_distance - best_distance >= 0.75):
        return best_index, False
    return None, True


def canonicalize_detection_rows(
    rows: Iterable[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    normalized = [normalize_timeline_row(dict(row)) for row in rows]
    normalized.sort(
        key=lambda item: (
            (value if (value := _event_time(item)) is not None else float("inf")),
            str(item.get("band") or ""),
            0 if _clean(item.get("candid")) is not None else 1,
            str(item.get("candid") or ""),
        )
    )
    output: list[dict[str, Any]] = []
    merged_count = 0
    merged_material_difference_count = 0
    ambiguous_count = 0
    for row in normalized:
        duplicate_index, ambiguous = _choose_match(row, output)
        if duplicate_index is None:
            output.append(row)
            ambiguous_count += int(ambiguous)
            continue
        existing = output[duplicate_index]
        preferred, secondary = (
            (row, existing)
            if _representation_score(row) > _representation_score(existing)
            else (existing, row)
        )
        output[duplicate_index], material_difference = _merge_rows(preferred, secondary)
        merged_count += 1
        merged_material_difference_count += int(material_difference)

    limitation_codes: list[str] = []
    if merged_material_difference_count:
        limitation_codes.append("MERGED_REPRESENTATIONS_HAVE_MEASUREMENT_DIFFERENCES")
    if ambiguous_count:
        limitation_codes.append("AMBIGUOUS_SAME_EPOCH_REPRESENTATIONS_PRESERVED")
    summary = {
        "schema_version": "1.0",
        "algorithm_version": PHYSICAL_EVENT_CANONICALIZATION_VERSION,
        "calibration_state": "HEURISTIC_UNCALIBRATED_MATCH_RESOLUTION",
        "input_row_count": len(normalized),
        "physical_event_count": len(output),
        "merged_representation_count": merged_count,
        "merged_material_difference_count": merged_material_difference_count,
        "unresolved_ambiguous_representation_count": ambiguous_count,
        "unresolved_conflict_count": ambiguous_count,
        # Compatibility alias for the earliest V2 prototype.
        "non_identity_field_conflict_count": ambiguous_count,
        "time_tolerance_days": _TIME_TOLERANCE_DAYS,
        "unique_match_distance_max": 1.0,
        "unique_match_margin_min": 0.75,
        "status": "READY" if not limitation_codes else "READY_WITH_LIMITATIONS",
        "limitation_codes": limitation_codes,
    }
    return output, summary


def dedupe_detection_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Compatibility wrapper returning only canonical physical detections."""
    return canonicalize_detection_rows(rows)[0]


def dedupe_photometry_rows(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Remove exact duplicate photometry records after missing-value normalization."""
    seen: set[tuple[Any, ...]] = set()
    output: list[dict[str, Any]] = []
    for raw_row in sorted(
        (normalize_timeline_row(dict(row)) for row in rows),
        key=lambda item: (
            (value if (value := _event_time(item)) is not None else float("inf")),
            str(item.get("band") or ""),
        ),
    ):
        time_value = _event_time(raw_row)
        key = (
            round(time_value, 9) if time_value is not None else None,
            str(raw_row.get("band") or ""),
            _clean(raw_row.get("magpsf")),
            _clean(raw_row.get("sigmapsf")),
            _truth(raw_row.get("isdiffpos")),
            _clean(raw_row.get("psfFlux")),
            _clean(raw_row.get("psfFluxErr")),
            _clean(raw_row.get("diffmaglim")),
            _clean(raw_row.get("field")),
            _clean(raw_row.get("ccdid")),
            _clean(raw_row.get("qid")),
            _clean(raw_row.get("pid")),
            _clean(raw_row.get("rfid")),
            *(_clean(raw_row.get(field)) for field in ("fid", "rcid", "forcediffimflux_dn", "forcediffimfluxunc_dn", "magzpsci", "magzpsciunc", "magzpscirms")),
        )
        if key in seen:
            continue
        seen.add(key)
        output.append(raw_row)
    return output
