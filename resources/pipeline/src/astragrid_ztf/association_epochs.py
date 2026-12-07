from __future__ import annotations

import hashlib
import json
import math
from collections import defaultdict
from typing import Any, Iterable

from .measurements import detection_row, finite_float, positive_difference, value
from .ztf_context import field_contract, scalar


ASSOCIATION_EPOCH_INDEX_VERSION = "association-epoch-index-v1"


def _canonical_candid(raw: Any) -> str:
    text = str(raw)
    if not text.isdecimal() or (len(text) > 1 and text.startswith("0")):
        raise ValueError("Full alert candid is not a canonical decimal value")
    return text


def _candidate(alert: Any) -> Any:
    return value(alert, "candidate")


def _object_id(alert: Any) -> str:
    return str(value(alert, "objectId", value(alert, "object_id", "")))


def validate_alert_identity(alert: Any, *, requested_object_id: str) -> str:
    """Validate the object and candid identity boundary before using alert content."""
    if _object_id(alert) != requested_object_id:
        raise ValueError("Full alert object ID scope does not match the requested object ID")
    alert_candid = _canonical_candid(value(alert, "candid"))
    candidate_candid = _canonical_candid(value(_candidate(alert), "candid"))
    if alert_candid != candidate_candid:
        raise ValueError("Full alert candid identity does not match candidate.candid")
    return alert_candid


def _normalized_json(value_: Any) -> Any:
    value_ = scalar(value_)
    if value_ is None or isinstance(value_, (str, int, float, bool)):
        return value_
    if isinstance(value_, dict):
        return {str(key): _normalized_json(item) for key, item in value_.items()}
    if isinstance(value_, (list, tuple)):
        return [_normalized_json(item) for item in value_]
    raise TypeError(f"Alert content contains a non-serializable value: {type(value_)!r}")


def _candidate_content(candidate: Any) -> dict:
    if isinstance(candidate, dict):
        raw = candidate
    elif callable(getattr(candidate, "model_dump", None)):
        raw = candidate.model_dump(mode="json", exclude_none=False)
    elif hasattr(candidate, "__dict__"):
        raw = vars(candidate)
    else:
        raise TypeError("Full alert candidate has no inspectable content")
    return _normalized_json(raw)


def _normalized_alert_content(alert: Any) -> dict:
    candidate = _candidate(alert)
    return {
        "candid": _canonical_candid(value(alert, "candid")),
        "object_id": _object_id(alert),
        # Hash the complete pinned-client candidate representation. Restricting
        # this to the static-context field matrix can miss quality fields that
        # change eligibility and recreate input-order-dependent selection.
        "candidate": _candidate_content(candidate),
    }


def _content_hash(content: dict) -> str:
    payload = json.dumps(content, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def prepare_alert_history(
    returned_alerts: Iterable[Any],
    *,
    fallback_alert: Any,
    requested_object_id: str,
) -> tuple[list[Any], dict]:
    field_contract()
    returned_alerts = list(returned_alerts)
    using_fallback = not returned_alerts
    source_alerts = [fallback_alert] if using_fallback else returned_alerts
    groups: dict[str, list[tuple[str, Any]]] = defaultdict(list)
    for alert in source_alerts:
        validate_alert_identity(alert, requested_object_id=requested_object_id)
        content = _normalized_alert_content(alert)
        groups[content["candid"]].append((_content_hash(content), alert))

    selected: list[Any] = []
    conflicts = []
    for candid in sorted(groups, key=lambda item: int(item)):
        records = sorted(groups[candid], key=lambda item: item[0])
        hashes = sorted({digest for digest, _alert in records})
        selected.append(records[0][1])
        if len(hashes) > 1:
            conflicts.append({
                "candid": candid,
                "record_count": len(records),
                "normalized_record_sha256": hashes,
            })
    def sort_key(alert: Any) -> tuple[float, int]:
        jd = finite_float(value(_candidate(alert), "jd"))
        return (
            jd if jd is not None else math.inf,
            int(_canonical_candid(value(alert, "candid"))),
        )

    selected.sort(key=sort_key)
    return selected, {
        "returned_record_count": len(returned_alerts),
        "deduplicated_full_alert_count": 0 if using_fallback else len(selected),
        "fallback_source": "get_object_current" if using_fallback else "none",
        "duplicate_candid_conflicts": len(conflicts),
        "duplicate_conflicts": conflicts,
        "conflict_candids": {item["candid"] for item in conflicts},
    }


def build_association_epoch_index(
    alerts: Iterable[Any],
    *,
    requested_object_id: str,
    cutoff_jd: float,
    detection_rule: dict,
    source_summary: dict,
    cutout_selected_candids: Iterable[str],
    known_partial_reasons: Iterable[str] = (),
    coordinate_contract_verified: bool = True,
    position_evidence_by_candid: dict[str, dict] | None = None,
) -> dict:
    contract = field_contract()
    alerts = list(alerts)
    for alert in alerts:
        validate_alert_identity(alert, requested_object_id=requested_object_id)
    selected = set(cutout_selected_candids)
    position_evidence_by_candid = position_evidence_by_candid or {}
    conflicts = set(source_summary.get("conflict_candids", set()))
    partial_reasons = sorted(set(str(item) for item in known_partial_reasons if str(item)))
    if source_summary["fallback_source"] != "none":
        partial_reasons.append("GET_OBJECT_CURRENT_FALLBACK")
    if source_summary["duplicate_candid_conflicts"]:
        partial_reasons.append("DUPLICATE_CANDID_CONFLICT")
    partial_reasons = sorted(set(partial_reasons))
    completeness = "partial" if partial_reasons else "unverified"
    basis = (
        ";".join(partial_reasons)
        if partial_reasons
        else "Pinned Babamul get_alerts() returns a data list without an authoritative total, pagination, or completeness assertion."
    )

    epochs = []
    for alert in alerts:
        candidate = _candidate(alert)
        candid = _canonical_candid(value(alert, "candid"))
        jd_start = finite_float(value(candidate, "jd"))
        if jd_start is not None and jd_start > cutoff_jd + 1e-9:
            continue
        exposure = finite_float(value(candidate, "exptime"))
        if exposure is not None and exposure <= 0:
            exposure = None
        if jd_start is None:
            midpoint = None
            time_state = "time_unusable"
            time_source = "unavailable"
        elif exposure is None:
            midpoint = None
            time_state = "start_only"
            time_source = "full_alert_candidate"
        else:
            midpoint = jd_start + exposure / 2.0 / 86400.0
            time_state = "midpoint_available"
            time_source = "full_alert_candidate"

        quality = detection_row(
            candidate,
            candid=value(alert, "candid"),
            rule=detection_rule,
        )
        ra = finite_float(value(candidate, "ra"))
        dec = finite_float(value(candidate, "dec"))
        reasons: list[str] = []
        if candid in conflicts:
            reasons.append("DUPLICATE_CANDID_CONFLICT")
        if not quality["valid_alert_positive_detection"]:
            reasons.append("INVALID_ALERT_POSITIVE_DETECTION")
            quality_reasons = quality.get("quality_rejection_reasons")
            if quality_reasons:
                reasons.extend(
                    f"QUALITY_REJECTION:{item.upper()}"
                    for item in str(quality_reasons).split(";")
                    if item
                )
        if positive_difference(value(candidate, "isdiffpos")) is not True:
            reasons.append("NOT_POSITIVE_SUBTRACTION")
        if jd_start is None:
            reasons.append("NONFINITE_JD")
        if ra is None:
            reasons.append("NONFINITE_RA_DEG")
        if dec is None:
            reasons.append("NONFINITE_DEC_DEG")
        if not coordinate_contract_verified:
            reasons.append("UNVERIFIED_COORDINATE_FRAME")
        coordinate_frame = contract["coordinate_frame"] if coordinate_contract_verified else "unverified"
        schema_version = contract["ztf_candidate_schema_version"] if coordinate_contract_verified else None
        position = position_evidence_by_candid.get(candid) or {}
        epochs.append({
            "candid": candid,
            "jd_start": jd_start,
            "exposure_seconds": exposure,
            "midpoint_jd": midpoint,
            "time_source": time_source,
            "time_state": time_state,
            "ra_deg": ra,
            "dec_deg": dec,
            "coordinate_frame": coordinate_frame,
            "coordinate_frame_source": contract["coordinate_frame_source"] if coordinate_contract_verified else "unverified",
            "ztf_candidate_schema_version": schema_version,
            "position_uncertainty_arcsec": finite_float(position.get("position_uncertainty_arcsec")),
            "position_uncertainty_origin": position.get("position_uncertainty_origin") or "UNKNOWN",
            "position_uncertainty_provenance": position.get("position_uncertainty_provenance"),
            "position_sigma_ra_cosdec_arcsec": finite_float(position.get("position_sigma_ra_cosdec_arcsec")),
            "position_sigma_dec_arcsec": finite_float(position.get("position_sigma_dec_arcsec")),
            "position_correlation": finite_float(position.get("position_correlation")),
            "position_covariance_arcsec2": position.get("position_covariance_arcsec2"),
            "valid_alert_positive_detection": bool(quality["valid_alert_positive_detection"]),
            "association_epoch_eligible": not reasons,
            "exclusion_reasons": reasons,
            "cutout_selected": candid in selected,
        })

    eligible_count = sum(1 for epoch in epochs if epoch["association_epoch_eligible"])
    cutout_count = sum(1 for epoch in epochs if epoch["cutout_selected"])
    return {
        "schema_version": ASSOCIATION_EPOCH_INDEX_VERSION,
        "source": {
            "api": "babamul_get_alerts_by_object_id",
            "client_version": contract["client_version"],
            "returned_record_count": source_summary["returned_record_count"],
            "deduplicated_full_alert_count": source_summary["deduplicated_full_alert_count"],
            "fallback_source": source_summary["fallback_source"],
            "duplicate_candid_conflicts": source_summary["duplicate_candid_conflicts"],
            "duplicate_conflicts": source_summary["duplicate_conflicts"],
            "epoch_universe_completeness": completeness,
            "completeness_basis": basis,
            "limitation_codes": partial_reasons,
        },
        "selection_universe": "returned_full_alerts_before_cutoff",
        "cutout_selection_independent": True,
        "observation_evidence_cutoff_jd": cutoff_jd,
        "counts": {
            "indexed_epoch_count": len(epochs),
            "eligible_epoch_count": eligible_count,
            "cutout_selected_count": cutout_count,
        },
        "epochs": epochs,
    }
