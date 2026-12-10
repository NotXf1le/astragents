from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from pathlib import Path

import numpy as np
from astropy.io import fits
from jsonschema import Draft202012Validator

from .measurements import (
    ALERT_POSITION_COVARIANCE_VERSION,
    DETECTION_RULE_VERSION,
    EMBEDDED_CONTEXT_FIELD_MAP,
    MOTION_MODEL_VERSION,
    derive_alert_position_covariance,
    detection_row,
    finite_float,
    fit_astrometric_motion,
    image_metrics,
    integer,
    positive_difference,
    validate_positive_detection,
)
from .release import verify_packet
from .render import validated_fits_image_shape
from .catalog_knowledge import policy as catalog_knowledge_policy
from .native_astrometry import (
    NATIVE_ASTROMETRY_ALGORITHM_VERSION,
    NATIVE_ASTROMETRY_POLICY_VERSION,
    NATIVE_PRODUCT_PROVIDER_VERSION,
    NativeMeasurementRejected,
    recompute_native_astrometry,
)
from .detection_reconciliation import (
    DETECTION_EVENT_COORDINATE_ABSOLUTE_TOLERANCE_DEG,
    DETECTION_EVENT_JD_ABSOLUTE_TOLERANCE_DAYS,
    DETECTION_EVENT_RECONCILIATION_VERSION,
    DETECTION_SOURCE_LEDGER_VERSION,
    transport_values_match,
)
from .episode import EPISODE_SUMMARY_VERSION, build_episode_summary
from .runtime_provenance import (
    RUNTIME_PROVENANCE_VERSION,
    validate_runtime_provenance,
)
from .resources import resource_path
from .sanitize import HISTORY_NORMALIZATION_VERSION, NATIVE_HISTORY_FIELDS
from .timeline import CUTOUT_SELECTION_VERSION
from .ztf_context import validate_field_availability_matrix


VERIFIER_VERSION = "deterministic-packet-verifier-v4"
REQUIRED_COUNT_FIELDS = (
    "alert_positive_detections",
    "alert_negative_detections",
    "upper_limits",
    "forced_photometry_measurements",
    "ndethist",
    "cutout_epochs",
    "distinct_nights",
)


def _validate_artifact_schema(name: str, value: object) -> list[str]:
    schema_path = resource_path("schemas", name)
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    return sorted(
        error.message
        for error in Draft202012Validator(schema).iter_errors(value)
    )


def _coded_discrepancies(discrepancies: list[dict]) -> list[dict]:
    """Attach stable machine codes to verifier diagnostics."""
    result = []
    for discrepancy in discrepancies:
        item = dict(discrepancy)
        code = item.get("code")
        if not code and item.get("error"):
            code = str(item["error"]).upper()
        if not code and item.get("check") == "detection_counts" and item.get("field"):
            code = "DECLARED_COUNT_MISMATCH"
        if not code and item.get("check") == "astrometric_motion" and item.get("field") == "classification":
            code = "ASTROMETRIC_MOTION_CLASSIFICATION_MISMATCH"
        if not code and item.get("check") == "astrometric_motion" and item.get("field"):
            code = "ASTROMETRIC_MOTION_VALUE_MISMATCH"
        if not code and item.get("check") == "image_metrics":
            code = "IMAGE_METRIC_MISMATCH"
        if code:
            item["code"] = code
        result.append(item)
    return result


def _read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def _canonical_json(value: object) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )


def _verify_live_scientist_products(
    packet_dir: Path,
    packet: dict,
    detection_rows: list[dict],
) -> tuple[dict, list[dict]]:
    checks: dict = {}
    discrepancies: list[dict] = []

    selection_path = packet_dir / "timeline" / "cutout_selection.json"
    try:
        selection = json.loads(selection_path.read_text(encoding="utf-8"))
        alert_documents = [
            json.loads(path.read_text(encoding="utf-8"))
            for path in sorted(
                (packet_dir / "observations").glob("epoch_[0-9][0-9][0-9]/alert.json")
            )
        ]
        selected_candids = [str(document["candid"]) for document in alert_documents]
        roles_by_candid = {
            str(document["candid"]): document.get("selection_roles", [])
            for document in alert_documents
        }
        allowed_roles = {"TIMELINE_SAMPLE", "EARLIEST_SELECTED", "TRIGGER"}
        if (
            not isinstance(selection, dict)
            or selection.get("schema_version") != CUTOUT_SELECTION_VERSION
            or selection.get("policy") != "EVENLY_SPACED_WITH_TRIGGER_PINNED"
            or selection.get("selected_candids") != selected_candids
            or selection.get("roles_by_candid") != roles_by_candid
            or any(
                not isinstance(roles, list)
                or not roles
                or len(roles) != len(set(roles))
                or any(role not in allowed_roles for role in roles)
                for roles in roles_by_candid.values()
            )
        ):
            raise ValueError("cutout selection does not match retained alert epochs")
        snapshot = packet.get("snapshot")
        trigger_candid = snapshot.get("trigger_candid") if isinstance(snapshot, dict) else None
        if (
            not isinstance(trigger_candid, str)
            or "TRIGGER" not in roles_by_candid.get(trigger_candid, [])
        ):
            raise ValueError("trigger epoch is not identified by the selection product")
        checks["cutout_selection"] = {
            "schema_version": selection["schema_version"],
            "selected_count": len(selected_candids),
        }
    except Exception as exc:
        discrepancies.append(
            {
                "check": "cutout_selection",
                "error": "cutout_selection_invalid",
                "detail": repr(exc),
            }
        )

    episode_path = packet_dir / "timeline" / "episode_summary.json"
    try:
        episode = json.loads(episode_path.read_text(encoding="utf-8"))
        snapshot = packet.get("snapshot")
        if not isinstance(snapshot, dict):
            raise ValueError("packet snapshot is unavailable")
        trigger_candid = snapshot.get("trigger_candid")
        trigger_jd = finite_float(snapshot.get("cutoff_jd"))
        if not isinstance(trigger_candid, str) or trigger_jd is None:
            raise ValueError("packet trigger binding is invalid")
        expected_episode = build_episode_summary(
            detection_rows,
            _read_csv(packet_dir / "timeline" / "nondetections.csv"),
            _read_csv(packet_dir / "timeline" / "forced_photometry.csv"),
            trigger_candid=trigger_candid,
            trigger_jd=trigger_jd,
        )
        if _canonical_json(episode) != _canonical_json(expected_episode):
            raise ValueError("episode summary differs from deterministic recomputation")
        checks["episode_summary"] = {
            "algorithm_version": episode.get("algorithm_version"),
            "summary_state": episode.get("summary_state"),
        }
    except Exception as exc:
        discrepancies.append(
            {
                "check": "episode_summary",
                "error": "episode_summary_invalid",
                "detail": repr(exc),
            }
        )

    provenance_path = packet_dir / "integrity" / "runtime_provenance.json"
    try:
        provenance = json.loads(provenance_path.read_text(encoding="utf-8"))
        errors = validate_runtime_provenance(provenance)
        if errors:
            raise ValueError("; ".join(errors))
        checks["runtime_provenance"] = {
            "collector_version": provenance.get("collector_version"),
            "reproducibility_state": provenance.get("reproducibility_state"),
        }
    except Exception as exc:
        discrepancies.append(
            {
                "check": "runtime_provenance",
                "error": "runtime_provenance_invalid",
                "detail": repr(exc),
            }
        )
    return checks, discrepancies


def _ledger_pair(measurement: dict, left: str, right: str) -> tuple[float, float] | None:
    first = finite_float(measurement.get(left))
    second = finite_float(measurement.get(right))
    return None if first is None or second is None else (first, second)


def _ledger_possible_same_event(left: dict, right: dict) -> bool:
    left_jd = finite_float(left.get("jd"))
    right_jd = finite_float(right.get("jd"))
    if left_jd is None or right_jd is None:
        return False
    if (
        abs(left_jd - right_jd) > DETECTION_EVENT_JD_ABSOLUTE_TOLERANCE_DAYS
        or left.get("band") != right.get("band")
        or positive_difference(left.get("isdiffpos")) is not positive_difference(right.get("isdiffpos"))
    ):
        return False
    return not any(
        integer(left.get(field)) is not None
        and integer(right.get(field)) is not None
        and integer(left.get(field)) != integer(right.get(field))
        for field in ("pid", "field", "rcid")
    )


def _ledger_sign_conflict(left: dict, right: dict) -> bool:
    left_jd = finite_float(left.get("jd"))
    right_jd = finite_float(right.get("jd"))
    if left_jd is None or right_jd is None:
        return False
    if (
        abs(left_jd - right_jd) > DETECTION_EVENT_JD_ABSOLUTE_TOLERANCE_DAYS
        or left.get("band") != right.get("band")
        or positive_difference(left.get("isdiffpos")) is positive_difference(right.get("isdiffpos"))
    ):
        return False
    if any(
        integer(left.get(field)) is not None
        and integer(right.get(field)) is not None
        and integer(left.get(field)) != integer(right.get(field))
        for field in ("pid", "field", "rcid")
    ):
        return False
    return _ledger_has_matching_measurement(left, right)


def _ledger_measurements_compatible(left: dict, right: dict) -> bool:
    if not _ledger_possible_same_event(left, right):
        return False
    for fields in (("psfFlux", "psfFluxErr"), ("magpsf", "sigmapsf")):
        left_pair = _ledger_pair(left, *fields)
        right_pair = _ledger_pair(right, *fields)
        if left_pair is not None and right_pair is not None and not all(
            transport_values_match(a, b) for a, b in zip(left_pair, right_pair, strict=True)
        ):
            return False
    for field in ("diffmaglim", "mindtoedge", "drb"):
        left_value = finite_float(left.get(field))
        right_value = finite_float(right.get(field))
        if left_value is not None and right_value is not None and not transport_values_match(left_value, right_value):
            return False
    for field in ("nbad", "nneg"):
        left_value = integer(left.get(field))
        right_value = integer(right.get(field))
        if left_value is not None and right_value is not None and left_value != right_value:
            return False
    if (
        left.get("drbversion") is not None
        and right.get("drbversion") is not None
        and str(left["drbversion"]) != str(right["drbversion"])
    ):
        return False
    left_position = _ledger_pair(left, "ra_offset_deg", "dec_offset_deg")
    right_position = _ledger_pair(right, "ra_offset_deg", "dec_offset_deg")
    if left_position is not None and right_position is not None and any(
        not math.isclose(a, b, rel_tol=0.0, abs_tol=DETECTION_EVENT_COORDINATE_ABSOLUTE_TOLERANCE_DEG)
        for a, b in zip(left_position, right_position, strict=True)
    ):
        return False
    return True


def _ledger_has_matching_measurement(left: dict, right: dict) -> bool:
    left_pid = integer(left.get("pid"))
    right_pid = integer(right.get("pid"))
    if left_pid is not None and left_pid == right_pid:
        return True
    left_field_rcid = _ledger_pair(left, "field", "rcid")
    right_field_rcid = _ledger_pair(right, "field", "rcid")
    if left_field_rcid is not None and left_field_rcid == right_field_rcid:
        return True
    for fields in (
        ("psfFlux", "psfFluxErr"),
        ("magpsf", "sigmapsf"),
        ("ra_offset_deg", "dec_offset_deg"),
    ):
        left_pair = _ledger_pair(left, *fields)
        right_pair = _ledger_pair(right, *fields)
        if left_pair is None or right_pair is None:
            continue
        if fields == ("ra_offset_deg", "dec_offset_deg"):
            return all(
                math.isclose(a, b, rel_tol=0.0, abs_tol=DETECTION_EVENT_COORDINATE_ABSOLUTE_TOLERANCE_DEG)
                for a, b in zip(left_pair, right_pair, strict=True)
            )
        return all(
            transport_values_match(a, b) for a, b in zip(left_pair, right_pair, strict=True)
        )
    return False


def _ledger_has_detection_identity(measurement: dict) -> bool:
    if integer(measurement.get("pid")) is not None:
        return True
    if _ledger_pair(measurement, "field", "rcid") is not None:
        return True
    return any(
        _ledger_pair(measurement, *fields) is not None
        for fields in (
            ("psfFlux", "psfFluxErr"),
            ("magpsf", "sigmapsf"),
            ("ra_offset_deg", "dec_offset_deg"),
        )
    )


def _timeline_value_matches(field: str, declared: object, measured: object) -> bool:
    if measured is None:
        return declared in {None, "", "null"}
    if isinstance(measured, bool):
        return positive_difference(declared) is measured
    if isinstance(measured, (int, float)):
        parsed = finite_float(declared)
        return parsed is not None and math.isclose(parsed, float(measured), rel_tol=1e-9, abs_tol=1e-12)
    return str(declared) == str(measured)


def _verify_detection_source_ledger(
    packet_dir: Path,
    packet: dict,
    timeline_rows: list[dict],
    detection_rule: dict,
) -> tuple[list[dict], list[dict], dict | None]:
    discrepancies: list[dict] = []
    ledger_path = packet_dir / "verification" / "detection_source_ledger.json"
    try:
        ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return ([{
            "check": "detection_event_reconciliation",
            "error": "detection_source_ledger_missing_or_unreadable",
            "detail": repr(exc),
        }], [], None)
    schema_errors = _validate_artifact_schema("detection_source_ledger.schema.json", ledger)
    if schema_errors:
        return ([{
            "check": "detection_event_reconciliation",
            "error": "detection_source_ledger_schema_invalid",
            "detail": "; ".join(schema_errors),
        }], [], ledger)
    if (
        ledger.get("schema_version") != DETECTION_SOURCE_LEDGER_VERSION
        or ledger.get("reconciliation_version") != DETECTION_EVENT_RECONCILIATION_VERSION
    ):
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "detection_source_ledger_version_mismatch",
        })

    records = ledger["records"]
    events = ledger["events"]
    records_by_id = {record["source_record_id"]: record for record in records}
    events_by_id = {event["canonical_event_id"]: event for event in events}
    if len(records_by_id) != len(records) or len(events_by_id) != len(events):
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "detection_source_ledger_duplicate_identity",
        })
    source_indexes: dict[str, list[int]] = {}
    for record in records:
        expected_id = f'{record["source_kind"]}:{record["source_index"]:06d}'
        if record["source_record_id"] != expected_id:
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "detection_source_record_identity_invalid",
                "source_record_id": record["source_record_id"],
            })
        source_indexes.setdefault(record["source_kind"], []).append(record["source_index"])
    for source_kind, indexes in source_indexes.items():
        if sorted(indexes) != list(range(1, len(indexes) + 1)):
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "detection_source_index_sequence_invalid",
                "source_kind": source_kind,
            })
    for record in records:
        if record["candid"] is None and not _ledger_has_detection_identity(record["measurement"]):
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "detection_source_identity_unavailable",
                "source_record_id": record["source_record_id"],
            })
    expected_counts = {
        "source_record_count": len(records),
        "canonical_event_count": len(events),
        "merged_source_record_count": sum(record["disposition"] == "MERGED_ECHO" for record in records),
    }
    if ledger["counts"] != expected_counts:
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "detection_source_ledger_count_mismatch",
            "declared": ledger["counts"],
            "measured": expected_counts,
        })

    assigned: list[str] = []
    candid_events: dict[str, str] = {}
    canonical_rows: list[dict] = []
    for event in events:
        event_id = event["canonical_event_id"]
        source_ids = event["source_record_ids"]
        selected_id = event["selected_source_record_id"]
        assigned.extend(source_ids)
        event_records = [records_by_id.get(source_id) for source_id in source_ids]
        if selected_id not in source_ids or any(record is None for record in event_records):
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "detection_source_ledger_event_reference_invalid",
                "canonical_event_id": event_id,
            })
            continue
        typed_records = [record for record in event_records if record is not None]
        selected = records_by_id[selected_id]
        canonical = [record for record in typed_records if record["disposition"] == "CANONICAL"]
        if len(canonical) != 1 or canonical[0]["source_record_id"] != selected_id or any(
            record["canonical_event_id"] != event_id for record in typed_records
        ):
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "detection_source_ledger_disposition_invalid",
                "canonical_event_id": event_id,
            })
        nonnull_candids = {record["candid"] for record in typed_records if record["candid"] is not None}
        if (
            len(nonnull_candids) > 1
            or (nonnull_candids and event["candid"] not in nonnull_candids)
            or (not nonnull_candids and event["candid"] is not None)
        ):
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "detection_source_ledger_candid_conflict",
                "canonical_event_id": event_id,
            })
        if event["candid"] is not None:
            prior = candid_events.setdefault(event["candid"], event_id)
            if prior != event_id:
                discrepancies.append({
                    "check": "detection_event_reconciliation",
                    "error": "duplicate_candid_event",
                    "candid": event["candid"],
                })
        for left_index, left_record in enumerate(typed_records):
            for right_record in typed_records[left_index + 1:]:
                if _ledger_measurements_compatible(
                    left_record["measurement"], right_record["measurement"]
                ):
                    continue
                discrepancies.append({
                    "check": "detection_event_reconciliation",
                    "error": "detection_source_ledger_merged_measurement_conflict",
                    "canonical_event_id": event_id,
                    "source_record_ids": [
                        left_record["source_record_id"],
                        right_record["source_record_id"],
                    ],
                })
        if len(typed_records) > 1:
            for record in typed_records:
                if record["candid"] is not None:
                    continue
                if any(
                    other is not record
                    and _ledger_has_matching_measurement(
                        record["measurement"], other["measurement"]
                    )
                    for other in typed_records
                ):
                    continue
                discrepancies.append({
                    "check": "detection_event_reconciliation",
                    "error": "detection_source_ledger_merged_identity_insufficient",
                    "canonical_event_id": event_id,
                    "source_record_id": record["source_record_id"],
                })
        anchor = selected["measurement"]
        reconstructed = detection_row(
            anchor,
            candid=event["candid"],
            rule=detection_rule,
        )
        reconstructed["canonical_event_id"] = event_id
        reconstructed["candid"] = event["candid"]
        canonical_rows.append(reconstructed)

    if sorted(assigned) != sorted(records_by_id):
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "detection_source_ledger_record_assignment_invalid",
        })
    for left_index, left_event in enumerate(events):
        left_records = [
            records_by_id[source_id]
            for source_id in left_event["source_record_ids"]
            if source_id in records_by_id
        ]
        for right_event in events[left_index + 1:]:
            if left_event["candid"] is not None and right_event["candid"] is not None:
                continue
            right_records = [
                records_by_id[source_id]
                for source_id in right_event["source_record_ids"]
                if source_id in records_by_id
            ]
            pairs = [
                (left_record["measurement"], right_record["measurement"])
                for left_record in left_records
                for right_record in right_records
            ]
            if any(_ledger_sign_conflict(left, right) for left, right in pairs):
                discrepancies.append({
                    "check": "detection_event_reconciliation",
                    "error": "conflicting_detection_source_sign",
                    "canonical_event_ids": [left_event["canonical_event_id"], right_event["canonical_event_id"]],
                })
                continue
            possible_pairs = [
                (left, right)
                for left, right in pairs
                if _ledger_possible_same_event(left, right)
            ]
            if possible_pairs:
                if all(
                    _ledger_measurements_compatible(left, right)
                    for left, right in possible_pairs
                ):
                    discrepancies.append({
                        "check": "detection_event_reconciliation",
                        "error": "unreconciled_detection_source_events",
                        "canonical_event_ids": [left_event["canonical_event_id"], right_event["canonical_event_id"]],
                    })
                else:
                    discrepancies.append({
                        "check": "detection_event_reconciliation",
                        "error": "conflicting_detection_source_events",
                        "canonical_event_ids": [left_event["canonical_event_id"], right_event["canonical_event_id"]],
                    })

    timeline_by_event: dict[str, dict] = {}
    for row_index, row in enumerate(timeline_rows, start=2):
        event_id = str(row.get("canonical_event_id") or "")
        if event_id not in events_by_id or event_id in timeline_by_event:
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "timeline_canonical_event_identity_invalid",
                "row": row_index,
                "canonical_event_id": event_id,
            })
        else:
            timeline_by_event[event_id] = row
        candid = str(row.get("candid") or "")
        if candid and not re.fullmatch(r"(?:0|[1-9][0-9]*)", candid):
            discrepancies.append({
                "check": "detection_event_reconciliation",
                "error": "timeline_candid_not_canonical",
                "row": row_index,
            })
    if set(timeline_by_event) != set(events_by_id):
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "timeline_event_set_mismatch",
        })
    compared_fields = (
        "canonical_event_id", "jd", "band", "candid", "pid", "field", "rcid",
        "magpsf", "sigmapsf", "diffmaglim", "isdiffpos", "psfFlux", "psfFluxErr",
        "snr_psf", "nbad", "nneg", "mindtoedge_px", "drb", "drb_version",
        "quality_rule_version", "valid_alert_positive_detection", "quality_rejection_reasons",
    )
    for reconstructed in canonical_rows:
        declared = timeline_by_event.get(reconstructed["canonical_event_id"])
        if declared is None:
            continue
        for field in compared_fields:
            if not _timeline_value_matches(field, declared.get(field), reconstructed.get(field)):
                discrepancies.append({
                    "check": "detection_event_reconciliation",
                    "error": "timeline_selected_source_mismatch",
                    "canonical_event_id": reconstructed["canonical_event_id"],
                    "field": field,
                })
    return discrepancies, canonical_rows, ledger


NATIVE_POSITION_FIELDS = (
    "position_uncertainty_arcsec",
    "position_uncertainty_origin",
    "position_uncertainty_provenance",
    "position_sigma_ra_cosdec_arcsec",
    "position_sigma_dec_arcsec",
    "position_correlation",
    "position_covariance_arcsec2",
)


def _scientific_values_match(declared: object, measured: object) -> bool:
    if isinstance(declared, bool) or isinstance(measured, bool):
        return declared is measured
    if isinstance(declared, (int, float)) and isinstance(measured, (int, float)):
        return math.isclose(float(declared), float(measured), rel_tol=1e-9, abs_tol=1e-12)
    if isinstance(declared, dict) and isinstance(measured, dict):
        return declared.keys() == measured.keys() and all(
            _scientific_values_match(declared[key], measured[key]) for key in declared
        )
    if isinstance(declared, list) and isinstance(measured, list):
        return len(declared) == len(measured) and all(
            _scientific_values_match(left, right)
            for left, right in zip(declared, measured, strict=True)
        )
    return declared == measured


def _native_astrometry_checks(
    packet_dir: Path,
    packet: dict,
    metric_rows: list[dict],
) -> tuple[list[dict], list[dict], list[str]]:
    policy = packet.get("policy") if isinstance(packet.get("policy"), dict) else {}
    native_required = any(str(key).startswith("native_astrometry_") for key in policy)
    if not native_required:
        return [], [], []
    discrepancies: list[dict] = []
    warnings: list[str] = []
    results: list[dict] = []
    expected_policy = {
        "native_astrometry_algorithm_version": NATIVE_ASTROMETRY_ALGORITHM_VERSION,
        "native_astrometry_policy_version": NATIVE_ASTROMETRY_POLICY_VERSION,
        "native_astrometry_provider_version": NATIVE_PRODUCT_PROVIDER_VERSION,
    }
    for field, expected in expected_policy.items():
        if policy.get(field) != expected:
            discrepancies.append({
                "check": "native_astrometry",
                "field": field,
                "error": "native_astrometry_policy_contract_mismatch",
                "declared": policy.get(field),
                "expected": expected,
            })
    metrics_by_epoch = {
        str(row.get("epoch_id")): row
        for row in metric_rows
        if isinstance(row, dict) and row.get("epoch_id")
    }
    observations = packet_dir / "observations"
    epoch_directories = (
        sorted(path for path in observations.glob("epoch_[0-9][0-9][0-9]") if path.is_dir())
        if observations.is_dir()
        else []
    )
    for epoch in epoch_directories:
        artifact_path = epoch / "native_astrometry.json"
        if not artifact_path.is_file():
            discrepancies.append({
                "check": "native_astrometry",
                "epoch_id": epoch.name,
                "error": "native_astrometry_missing",
            })
            continue
        try:
            artifact = json.loads(artifact_path.read_text(encoding="utf-8"))
            schema_errors = _validate_artifact_schema("native_astrometry.schema.json", artifact)
            if schema_errors:
                raise ValueError("; ".join(schema_errors))
        except Exception as exc:
            discrepancies.append({
                "check": "native_astrometry",
                "epoch_id": epoch.name,
                "error": "native_astrometry_invalid",
                "detail": str(exc),
            })
            continue
        metric = metrics_by_epoch.get(epoch.name)
        alert_candid = None
        alert_candidate: dict = {}
        try:
            alert = json.loads((epoch / "alert.json").read_text(encoding="utf-8"))
            alert_candid = str(alert.get("candid"))
            if not isinstance(alert.get("candidate"), dict):
                raise ValueError("alert candidate is missing")
            alert_candidate = alert["candidate"]
        except Exception as exc:
            discrepancies.append({
                "check": "native_astrometry",
                "epoch_id": epoch.name,
                "error": "native_astrometry_alert_identity_unavailable",
                "detail": str(exc),
            })
        if artifact.get("epoch_id") != epoch.name or artifact.get("candid") != alert_candid:
            discrepancies.append({
                "check": "native_astrometry",
                "epoch_id": epoch.name,
                "error": "native_astrometry_identity_mismatch",
            })
        # Live alert.json intentionally exposes only its existing sanitized
        # role contract. Compare every exposed identity field; the packet-bound
        # metadata replay below independently binds pid/field/rcid to IRSA.
        identity_matches = all((
            field not in alert_candidate
            or integer(artifact.get(field)) == integer(alert_candidate.get(field))
            for field in ("pid", "field", "rcid", "fid")
        )) and all((
            _scientific_values_match(artifact.get(artifact_field), alert_candidate.get(alert_field))
            for artifact_field, alert_field in (
                ("jd", "jd"),
                ("alert_ra_deg", "ra"),
                ("alert_dec_deg", "dec"),
            )
        ))
        if not identity_matches:
            discrepancies.append({
                "check": "native_astrometry",
                "epoch_id": epoch.name,
                "error": "native_astrometry_alert_product_identity_mismatch",
            })
        if artifact.get("policy_sha256") != policy.get("native_astrometry_policy_sha256"):
            discrepancies.append({
                "check": "native_astrometry",
                "epoch_id": epoch.name,
                "error": "native_astrometry_packet_policy_hash_mismatch",
            })
        metadata = artifact.get("metadata")
        if isinstance(metadata, dict) and metadata.get("response_path") is not None:
            metadata_path = epoch / str(metadata.get("response_path"))
            if metadata.get("response_path") != "native_metadata.csv" or not metadata_path.is_file():
                discrepancies.append({
                    "check": "native_astrometry",
                    "epoch_id": epoch.name,
                    "error": "native_astrometry_metadata_evidence_missing",
                })
            else:
                payload = metadata_path.read_bytes()
                if (
                    hashlib.sha256(payload).hexdigest() != metadata.get("response_sha256")
                    or len(payload) != metadata.get("response_bytes")
                ):
                    discrepancies.append({
                        "check": "native_astrometry",
                        "epoch_id": epoch.name,
                        "error": "native_astrometry_metadata_evidence_mismatch",
                    })
        status = artifact.get("status")
        recomputed = None
        try:
            recomputed = recompute_native_astrometry(epoch, artifact)
        except NativeMeasurementRejected as exc:
            if status != "REJECTED" or exc.code not in (artifact.get("limitation_codes") or []):
                discrepancies.append({
                    "check": "native_astrometry",
                    "epoch_id": epoch.name,
                    "error": "native_astrometry_reproduction_failed",
                    "detail": exc.code,
                })
            else:
                recomputed = {
                    "status": "REJECTED",
                    "limitation_codes": [exc.code],
                    "measurement": None,
                    "diagnostics": {"rejection_detail": exc.detail},
                }
        if status == "AVAILABLE" and recomputed is not None:
            for field in ("status", "limitation_codes", "measurement", "diagnostics"):
                if not _scientific_values_match(artifact.get(field), recomputed.get(field)):
                    discrepancies.append({
                        "check": "native_astrometry",
                        "epoch_id": epoch.name,
                        "field": field,
                        "error": "native_astrometry_reproduction_mismatch",
                    })
        elif status == "REJECTED" and recomputed is not None:
            if recomputed.get("status") != "REJECTED":
                discrepancies.append({
                    "check": "native_astrometry",
                    "epoch_id": epoch.name,
                    "error": "native_astrometry_rejection_not_reproduced",
                })
            else:
                for field in ("limitation_codes", "measurement", "diagnostics"):
                    if not _scientific_values_match(artifact.get(field), recomputed.get(field)):
                        discrepancies.append({
                            "check": "native_astrometry",
                            "epoch_id": epoch.name,
                            "field": field,
                            "error": "native_astrometry_rejection_mismatch",
                        })
        measurement = artifact.get("measurement") if status == "AVAILABLE" else None
        if (
            not isinstance(measurement, dict)
            and status in {"UNAVAILABLE", "REJECTED"}
            and isinstance(metric, dict)
            and metric.get("valid_alert_positive_detection") is True
        ):
            measurement = derive_alert_position_covariance(alert_candidate)
        if not isinstance(metric, dict):
            discrepancies.append({
                "check": "native_astrometry_transport",
                "epoch_id": epoch.name,
                "error": "native_astrometry_metric_missing",
            })
        else:
            for field in NATIVE_POSITION_FIELDS:
                if field not in metric:
                    discrepancies.append({
                        "check": "native_astrometry_transport",
                        "epoch_id": epoch.name,
                        "field": field,
                        "error": "native_astrometry_metric_field_missing",
                    })
                    continue
                expected = (
                    measurement.get(field)
                    if isinstance(measurement, dict)
                    else ("UNKNOWN" if field == "position_uncertainty_origin" else None)
                )
                if not _scientific_values_match(metric.get(field), expected):
                    discrepancies.append({
                        "check": "native_astrometry_transport",
                        "epoch_id": epoch.name,
                        "field": field,
                        "error": "native_astrometry_metric_mismatch",
                        "declared": metric.get(field),
                        "measured": expected,
                    })
        if status != "AVAILABLE":
            warnings.append(
                f"{epoch.name}: native astrometry {str(status).lower()} "
                f"({';'.join(artifact.get('limitation_codes') or [])})"
            )
        results.append({
            "epoch_id": epoch.name,
            "status": status,
            "limitation_codes": artifact.get("limitation_codes"),
            "declared_measurement": artifact.get("measurement"),
            "recomputed_measurement": (
                recomputed.get("measurement") if isinstance(recomputed, dict) else None
            ),
        })
    return results, discrepancies, warnings


def _difference_image_checks(packet_dir: Path, packet: dict) -> tuple[list[dict], list[dict], list[str]]:
    results: list[dict] = []
    discrepancies: list[dict] = []
    warnings: list[str] = []
    epoch_root = packet_dir / "observations"
    if not epoch_root.is_dir():
        return results, [{"check": "images", "error": "observations_directory_missing"}], warnings
    epoch_directories = sorted(path for path in epoch_root.iterdir() if path.is_dir())
    if not epoch_directories:
        return results, [{"check": "images", "error": "difference_fits_missing"}], warnings
    for epoch in epoch_directories:
        fits_path = epoch / "difference.fits"
        mask_path = epoch / "difference_bad_pixel_mask.fits"
        if not fits_path.is_file():
            discrepancies.append(
                {"check": "images", "epoch_id": epoch.name, "error": "difference_fits_missing"}
            )
            continue
        try:
            with fits.open(fits_path, memmap=False) as hdul:
                declared_shape = validated_fits_image_shape(hdul[0])
                if declared_shape is None:
                    raise ValueError("FITS has no pixels")
                data = np.asarray(hdul[0].data, dtype=np.float32)
                if data.shape != declared_shape:
                    raise ValueError(f"Unsafe FITS image shape: {data.shape}")
        except Exception as exc:
            discrepancies.append(
                {
                    "check": "images",
                    "epoch_id": epoch.name,
                    "error": "difference_fits_unreadable",
                    "detail": repr(exc),
                }
            )
            continue
        measured = image_metrics(data)
        if packet.get("mode") != "live":
            for live_only_field in (
                "centroid_offset_px",
                "bad_pixel_count_center_5x5",
                "bad_pixel_count_stamp",
            ):
                measured.pop(live_only_field, None)
        mask_matches = None
        if mask_path.is_file():
            try:
                with fits.open(mask_path, memmap=False) as hdul:
                    declared_mask_shape = validated_fits_image_shape(hdul[0])
                    if declared_mask_shape is None:
                        raise ValueError("FITS mask has no pixels")
                    mask = np.asarray(hdul[0].data, dtype=np.uint8)
                    if mask.shape != declared_mask_shape:
                        raise ValueError(f"Unsafe FITS mask shape: {mask.shape}")
                mask_matches = bool(
                    mask.shape == data.shape
                    and np.array_equal(mask.astype(bool), ~np.isfinite(data))
                )
                if not mask_matches:
                    discrepancies.append(
                        {"check": "bad_pixel_mask", "epoch_id": epoch.name, "error": "mask_mismatch"}
                    )
            except Exception as exc:
                discrepancies.append(
                    {
                        "check": "bad_pixel_mask",
                        "epoch_id": epoch.name,
                        "error": "mask_unreadable",
                        "detail": repr(exc),
                    }
                )
        else:
            discrepancies.append(
                {"check": "bad_pixel_mask", "epoch_id": epoch.name, "error": "mask_missing"}
            )
        if measured["masked_fraction_center_5x5"] > 0:
            warnings.append(f"{epoch.name}: masked pixels overlap the candidate-centered 5x5 region")
        results.append(
            {
                "epoch_id": epoch.name,
                "difference_fits": fits_path.relative_to(packet_dir).as_posix(),
                "mask_fits": mask_path.relative_to(packet_dir).as_posix() if mask_path.is_file() else None,
                "mask_matches_nan_pixels": mask_matches,
                **measured,
            }
        )
    return results, discrepancies, warnings


def verify_science_packet(packet_dir: Path, config: dict) -> dict:
    inputs = {
        # Keep verifier output reproducible and safe to persist or submit. The
        # absolute extraction directory is an execution detail, not evidence.
        "packet_dir": ".",
        "packet_json": "packet.json",
        "detections": "timeline/detections.csv",
        "detection_source_ledger": "verification/detection_source_ledger.json",
        "epoch_metrics": "timeline/epoch_metrics.json",
        "motion_fit": "timeline/motion_fit.json",
        "native_astrometry": "observations/epoch_NNN/native_astrometry.json",
        "association_epoch_index": "timeline/association_epoch_index.json",
        "embedded_field_availability": "context/embedded_field_availability.json",
        "cutout_selection": "timeline/cutout_selection.json",
        "episode_summary": "timeline/episode_summary.json",
        "runtime_provenance": "integrity/runtime_provenance.json",
    }
    algorithms = {
        "verifier": VERIFIER_VERSION,
        "detection_rule": DETECTION_RULE_VERSION,
        "detection_event_reconciliation": DETECTION_EVENT_RECONCILIATION_VERSION,
        "motion_model": MOTION_MODEL_VERSION,
        "image_metrics": "nan-mask-centroid-dipole-v1",
        "episode_summary": EPISODE_SUMMARY_VERSION,
        "runtime_provenance": RUNTIME_PROVENANCE_VERSION,
    }
    discrepancies: list[dict] = []
    warnings: list[str] = []
    integrity = verify_packet(packet_dir)
    packet_path = packet_dir / "packet.json"
    if not packet_path.is_file():
        return {
            "schema_version": "1.0",
            "status": "FAIL",
            "reproduction_pass": False,
            "inputs": inputs,
            "algorithm_versions": algorithms,
            "checks": {"packet_hashes": integrity},
            "computed": {},
            "discrepancies": _coded_discrepancies([{"check": "packet", "error": "packet_json_missing"}]),
            "warnings": [],
            "hard_blocks": [],
        }
    try:
        packet = json.loads(packet_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return {
            "schema_version": "1.0",
            "status": "FAIL",
            "reproduction_pass": False,
            "inputs": inputs,
            "algorithm_versions": algorithms,
            "checks": {"packet_hashes": integrity},
            "computed": {},
            "discrepancies": _coded_discrepancies([{"check": "packet", "error": "packet_json_invalid", "detail": repr(exc)}]),
            "warnings": [],
            "hard_blocks": [],
        }
    if not integrity["valid"]:
        discrepancies.append({"check": "packet_hashes", "error": "integrity_failed"})
    packet_schema_errors = _validate_artifact_schema("packet.schema.json", packet)
    history_policy = packet.get("policy")
    if isinstance(history_policy, dict):
        current_history = history_policy.get("history_normalization") == HISTORY_NORMALIZATION_VERSION
        if "history_normalization" in history_policy and not current_history:
            packet_schema_errors.append("history_normalization: unsupported version")
        for filename in ("nondetections.csv", "forced_photometry.csv"):
            history_path = packet_dir / "timeline" / filename
            if history_path.is_file():
                try:
                    with history_path.open(encoding="utf-8", newline="") as stream:
                        fields = csv.DictReader(stream).fieldnames or []
                    count = sum(field in fields for field in NATIVE_HISTORY_FIELDS)
                    if count != (len(NATIVE_HISTORY_FIELDS) if current_history else 0) or current_history and len(fields) != len(set(fields)):
                        packet_schema_errors.append("history_normalization: CSV layout mismatch")
                except (OSError, UnicodeError, csv.Error):
                    packet_schema_errors.append("history_normalization: CSV header unreadable")
    if packet_schema_errors:
        discrepancies.append({
            "check": "packet",
            "error": "packet_schema_invalid",
            "detail": "; ".join(packet_schema_errors),
        })

    packet_policy = packet.get("policy") if isinstance(packet.get("policy"), dict) else {}
    declared_reconciliation_version = packet_policy.get(
        "detection_event_reconciliation_version"
    )
    if declared_reconciliation_version is None:
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "detection_event_reconciliation_version_missing",
            "expected": DETECTION_EVENT_RECONCILIATION_VERSION,
        })
    elif (
        declared_reconciliation_version is not None
        and declared_reconciliation_version != DETECTION_EVENT_RECONCILIATION_VERSION
    ):
        discrepancies.append({
            "check": "detection_event_reconciliation",
            "error": "detection_event_reconciliation_version_mismatch",
            "declared": declared_reconciliation_version,
            "expected": DETECTION_EVENT_RECONCILIATION_VERSION,
        })

    detections_path = packet_dir / "timeline" / "detections.csv"
    detection_rows: list[dict] = []
    if detections_path.is_file():
        try:
            detection_rows = _read_csv(detections_path)
        except Exception as exc:
            discrepancies.append(
                {"check": "detection_counts", "error": "detections_unreadable", "detail": repr(exc)}
            )
    else:
        discrepancies.append({"check": "detection_counts", "error": "detections_missing"})

    detection_rule = config.get("detection_rule", {})
    reconciliation_discrepancies, canonical_detection_rows, detection_source_ledger = (
        _verify_detection_source_ledger(
            packet_dir,
            packet,
            detection_rows,
            detection_rule,
        )
    )
    discrepancies.extend(reconciliation_discrepancies)

    auxiliary_counts = {}
    for filename, key in (
        ("nondetections.csv", "upper_limits"),
        ("forced_photometry.csv", "forced_photometry_measurements"),
    ):
        source = packet_dir / "timeline" / filename
        if source.is_file():
            try:
                auxiliary_counts[key] = len(_read_csv(source))
            except Exception as exc:
                discrepancies.append(
                    {"check": "detection_counts", "error": f"{key}_unreadable", "detail": repr(exc)}
                )
                auxiliary_counts[key] = 0
        else:
            discrepancies.append({"check": "detection_counts", "error": f"{key}_missing"})
            auxiliary_counts[key] = 0

    recomputed_positive = 0
    recomputed_negative = 0
    valid_jds: list[float] = []
    for row in canonical_detection_rows:
        valid, _reasons = validate_positive_detection(row, detection_rule)
        if valid:
            recomputed_positive += 1
            jd = finite_float(row.get("jd")) or finite_float(row.get("time"))
            if jd is not None:
                valid_jds.append(jd)
        if positive_difference(row.get("isdiffpos")) is False:
            recomputed_negative += 1
    recomputed_counts = {
        "alert_positive_detections": recomputed_positive,
        "alert_negative_detections": recomputed_negative,
        "distinct_nights": len({int(jd + 0.5) for jd in valid_jds}),
        **auxiliary_counts,
    }
    is_live_packet = packet.get("mode") == "live"
    scientist_checks = {}
    scientist_contract = packet_policy.get("scientist_evidence_contract_version")
    if scientist_contract != "live-scientist-evidence-v1":
        discrepancies.append({
            "check": "packet",
            "error": "scientist_evidence_contract_unsupported",
            "declared": scientist_contract,
        })
    if is_live_packet:
        scientist_checks, scientist_discrepancies = _verify_live_scientist_products(
            packet_dir,
            packet,
            canonical_detection_rows,
        )
        discrepancies.extend(scientist_discrepancies)
    declared_counts = packet.get("counts")
    observations_dir = packet_dir / "observations"
    recomputed_counts["cutout_epochs"] = (
        sum(
            1
            for epoch in observations_dir.glob("epoch_[0-9][0-9][0-9]")
            if epoch.is_dir()
        )
        if observations_dir.is_dir()
        else 0
    )
    required_count_fields = set(REQUIRED_COUNT_FIELDS)
    invalid_count_fields: set[str] = set()
    if not isinstance(declared_counts, dict):
        discrepancies.append({"check": "detection_counts", "error": "declared_counts_invalid"})
        declared_counts = {}
    for key in REQUIRED_COUNT_FIELDS:
        if key not in declared_counts:
            discrepancies.append({
                "check": "detection_counts",
                "field": key,
                "error": "declared_count_missing",
            })
            continue
        declared = declared_counts[key]
        minimum = 1 if key == "cutout_epochs" else 0
        if isinstance(declared, bool) or not isinstance(declared, int) or declared < minimum:
            invalid_count_fields.add(key)
            discrepancies.append({
                "check": "detection_counts",
                "field": key,
                "error": "declared_count_invalid",
                "declared": declared,
            })
    for key, measured in recomputed_counts.items():
        declared = declared_counts.get(key)
        if declared is None:
            continue
        if key not in invalid_count_fields:
            try:
                differs = int(declared) != measured
            except (TypeError, ValueError):
                differs = True
            if differs:
                discrepancies.append(
                    {
                        "check": "detection_counts",
                        "field": key,
                        "declared": declared,
                        "measured": measured,
                    }
                )

    metrics_path = packet_dir / "timeline" / "epoch_metrics.json"
    metric_rows: list[dict] = []
    if metrics_path.is_file():
        try:
            metric_document = json.loads(metrics_path.read_text(encoding="utf-8"))
            metric_rows = metric_document.get("epochs", [])
            if not isinstance(metric_rows, list):
                raise ValueError("epochs is not an array")
        except Exception as exc:
            discrepancies.append(
                {"check": "astrometry", "error": "epoch_metrics_invalid", "detail": repr(exc)}
            )
    else:
        discrepancies.append({"check": "astrometry", "error": "epoch_metrics_missing"})

    if is_live_packet:
        metrics_by_epoch = {
            str(row.get("epoch_id")): row
            for row in metric_rows
            if isinstance(row, dict) and row.get("epoch_id")
        }
        for alert_path in sorted((packet_dir / "observations").glob("epoch_*/alert.json")):
            try:
                alert_document = json.loads(alert_path.read_text(encoding="utf-8"))
                epoch_id = str(alert_document.get("epoch_id"))
                candidate = alert_document.get("candidate")
                metric = metrics_by_epoch.get(epoch_id)
                if not isinstance(candidate, dict) or not isinstance(metric, dict):
                    raise ValueError("selected alert has no matching typed metric row")
                for candidate_field, metric_field in EMBEDDED_CONTEXT_FIELD_MAP.items():
                    if metric_field not in metric:
                        raise ValueError(f"{metric_field} is missing")
                    expected = finite_float(candidate.get(candidate_field))
                    measured = finite_float(metric.get(metric_field))
                    if expected != measured:
                        raise ValueError(
                            f"{candidate_field}->{metric_field} differs: {expected!r} != {measured!r}"
                        )
                for metric_field in (
                    "ssdistnr_arcsec", "ssnamenr", "sso_context_state", "sso_limitation_codes",
                ):
                    if metric_field not in metric:
                        raise ValueError(f"{metric_field} is missing")
                sso_context = candidate.get("sso_context")
                expected_state = sso_context.get("state") if isinstance(sso_context, dict) else None
                expected_limitations = (
                    ";".join(sso_context.get("limitation_codes", [])) or None
                    if isinstance(sso_context, dict)
                    else None
                )
                if (
                    metric.get("ssnamenr") != candidate.get("ssnamenr")
                    or finite_float(metric.get("ssdistnr_arcsec"))
                    != finite_float(candidate.get("ssdistnr"))
                    or metric.get("sso_context_state") != expected_state
                    or metric.get("sso_limitation_codes") != expected_limitations
                ):
                    raise ValueError("normalized SSO context differs")
            except Exception as exc:
                discrepancies.append({
                    "check": "embedded_context_transport",
                    "epoch_id": alert_path.parent.name,
                    "error": "embedded_context_metric_mismatch",
                    "detail": str(exc),
                })
    native_results, native_discrepancies, native_warnings = _native_astrometry_checks(
        packet_dir,
        packet,
        metric_rows,
    )
    discrepancies.extend(native_discrepancies)
    warnings.extend(native_warnings)
    packet_policy = packet.get("policy") if isinstance(packet.get("policy"), dict) else {}
    if any(str(key).startswith("native_astrometry_") for key in packet_policy):
        algorithms["native_astrometry"] = NATIVE_ASTROMETRY_ALGORITHM_VERSION
        algorithms["native_astrometry_policy"] = NATIVE_ASTROMETRY_POLICY_VERSION
        algorithms["native_product_provider"] = NATIVE_PRODUCT_PROVIDER_VERSION
        algorithms["alert_position_covariance"] = ALERT_POSITION_COVARIANCE_VERSION
    motion_policy = config.get("motion_policy", {})
    measured_motion = fit_astrometric_motion(
        metric_rows,
        default_uncertainty_arcsec=float(
            motion_policy.get("default_position_uncertainty_arcsec", 0.5)
        ),
        minimum_motion_arcsec_per_day=float(
            motion_policy.get("minimum_motion_arcsec_per_day", 0.3)
        ),
        minimum_delta_bic=float(motion_policy.get("minimum_delta_bic", 6.0)),
        enforce_epoch_eligibility=is_live_packet,
    )
    algorithms["motion_model"] = measured_motion["model_version"]
    if is_live_packet:
        algorithms["motion_eligibility_rule"] = measured_motion["eligibility_rule_version"]
        algorithms["position_uncertainty_policy"] = measured_motion["uncertainty_policy_version"]
    if packet.get("mode") != "live":
        measured_motion.pop("input_summary", None)
        measured_motion.pop("limitations", None)

    declared_motion = None
    motion_path = packet_dir / "timeline" / "motion_fit.json"
    if motion_path.is_file():
        try:
            declared_motion = json.loads(motion_path.read_text(encoding="utf-8"))
            if declared_motion.get("classification") != measured_motion.get("classification"):
                discrepancies.append(
                    {
                        "check": "astrometric_motion",
                        "field": "classification",
                        "declared": declared_motion.get("classification"),
                        "measured": measured_motion.get("classification"),
                    }
                )
            if is_live_packet:
                for field in (
                    "model_version",
                    "eligibility_rule_version",
                    "uncertainty_policy_version",
                    "reliability",
                    "astrometric_inputs",
                    "input_epochs",
                    "input_summary",
                    "limitations",
                ):
                    if declared_motion.get(field) != measured_motion.get(field):
                        discrepancies.append(
                            {
                                "check": "astrometric_motion",
                                "field": field,
                                "declared": declared_motion.get(field),
                                "measured": measured_motion.get(field),
                            }
                        )
            for section, fields in {
                "parameters": (
                    "mu_ra_arcsec_per_day",
                    "mu_dec_arcsec_per_day",
                    "speed_arcsec_per_day",
                    "mu_ra_uncertainty",
                    "mu_dec_uncertainty",
                    "speed_uncertainty",
                ),
                "fit_quality": (
                    "h0_chi2",
                    "h1_chi2",
                    "delta_bic_h0_minus_h1",
                ),
            }.items():
                for field in fields:
                    declared_value = finite_float(
                        (declared_motion.get(section) or {}).get(field)
                    )
                    measured_value = finite_float(
                        (measured_motion.get(section) or {}).get(field)
                    )
                    if declared_value is None and measured_value is None:
                        continue
                    if declared_value is None or measured_value is None or abs(declared_value - measured_value) > 1e-6:
                        discrepancies.append(
                            {
                                "check": "astrometric_motion",
                                "section": section,
                                "field": field,
                                "declared": declared_value,
                                "measured": measured_value,
                            }
                        )
        except Exception as exc:
            discrepancies.append(
                {"check": "astrometric_motion", "error": "motion_fit_invalid", "detail": repr(exc)}
            )
    else:
        discrepancies.append({"check": "astrometric_motion", "error": "motion_fit_missing"})

    association_epoch_index = None
    field_availability = None
    if is_live_packet:
        association_path = packet_dir / "timeline" / "association_epoch_index.json"
        if association_path.is_file():
            try:
                association_epoch_index = json.loads(association_path.read_text(encoding="utf-8"))
                errors = _validate_artifact_schema("association_epoch_index.schema.json", association_epoch_index)
                if errors:
                    raise ValueError("; ".join(errors))
                cutoff = finite_float(association_epoch_index.get("observation_evidence_cutoff_jd"))
                packet_cutoff = finite_float((packet.get("snapshot") or {}).get("cutoff_jd"))
                epochs = association_epoch_index.get("epochs", [])
                counts = association_epoch_index.get("counts", {})
                if cutoff != packet_cutoff:
                    raise ValueError("association index cutoff does not match packet cutoff")
                if counts.get("indexed_epoch_count") != len(epochs):
                    raise ValueError("association index epoch count is inconsistent")
                if counts.get("eligible_epoch_count") != sum(
                    1 for epoch in epochs if epoch.get("association_epoch_eligible") is True
                ):
                    raise ValueError("association index eligible count is inconsistent")
                if any(
                    finite_float(epoch.get("jd_start")) is not None
                    and float(epoch["jd_start"]) > packet_cutoff + 1e-9
                    for epoch in epochs
                ):
                    raise ValueError("association index contains an epoch after the cutoff")
                if any(str(key).startswith("native_astrometry_") for key in packet_policy):
                    metrics_by_candid = {
                        str(row.get("candid")): row
                        for row in metric_rows
                        if isinstance(row, dict) and row.get("candid") is not None
                    }
                    index_by_candid = {
                        str(epoch.get("candid")): epoch
                        for epoch in epochs
                        if isinstance(epoch, dict) and epoch.get("candid") is not None
                    }
                    for candid, metric in metrics_by_candid.items():
                        indexed = index_by_candid.get(candid)
                        if indexed is None:
                            raise ValueError(
                                f"association index omits selected astrometric candid {candid}"
                            )
                        for field in NATIVE_POSITION_FIELDS:
                            if field not in indexed or not _scientific_values_match(
                                indexed.get(field), metric.get(field)
                            ):
                                raise ValueError(
                                    f"association index position evidence differs for {candid}:{field}"
                                )
            except Exception as exc:
                discrepancies.append({
                    "check": "association_epoch_index",
                    "error": "association_epoch_index_invalid",
                    "detail": repr(exc),
                })
        else:
            discrepancies.append({"check": "association_epoch_index", "error": "association_epoch_index_missing"})

        matrix_path = packet_dir / "context" / "embedded_field_availability.json"
        if matrix_path.is_file():
            try:
                field_availability = json.loads(matrix_path.read_text(encoding="utf-8"))
                declared_matrix_version = packet_policy.get("embedded_field_matrix_version")
                expected_matrix_version = "babamul-field-availability-v2"
                if declared_matrix_version != expected_matrix_version:
                    raise ValueError("packet policy does not declare the expected embedded field matrix")
                if field_availability.get("schema_version") != declared_matrix_version:
                    raise ValueError("embedded field matrix does not match packet policy")
                errors = _validate_artifact_schema("embedded_field_availability.schema.json", field_availability)
                errors.extend(validate_field_availability_matrix(field_availability))
                if errors:
                    raise ValueError("; ".join(errors))
            except Exception as exc:
                discrepancies.append({
                    "check": "embedded_field_availability",
                    "error": "embedded_field_availability_invalid",
                    "detail": repr(exc),
                })
        else:
            discrepancies.append({
                "check": "embedded_field_availability",
                "error": "embedded_field_availability_missing",
            })

        catalog_knowledge = packet.get("catalog_knowledge")
        catalog_policy = catalog_knowledge_policy()
        knowledge_valid = isinstance(catalog_knowledge, dict) and (
            catalog_knowledge.get("schema_version") == "catalog-knowledge-v1"
            and catalog_knowledge.get("mode") == "trigger_embedded"
            and finite_float(catalog_knowledge.get("observation_evidence_cutoff_jd"))
            == finite_float((packet.get("snapshot") or {}).get("cutoff_jd"))
        )
        if knowledge_valid:
            knowledge_valid = (
                catalog_knowledge.get("freshness_state") == "not_applicable"
                and catalog_knowledge.get("freshness_policy_version")
                == catalog_policy["trigger_embedded_freshness_policy_version"]
                and catalog_knowledge.get("catalog_knowledge_cutoff_utc") is None
                and catalog_knowledge.get("trigger_to_decision_lag_seconds") is None
            )
        if not knowledge_valid:
            discrepancies.append({
                "check": "catalog_knowledge",
                "error": "catalog_knowledge_invalid",
            })

    image_results, image_discrepancies, image_warnings = _difference_image_checks(packet_dir, packet)
    discrepancies.extend(image_discrepancies)
    warnings.extend(image_warnings)
    declared_by_epoch = {
        str(row.get("epoch_id")): row
        for row in metric_rows
        if isinstance(row, dict) and row.get("epoch_id")
    }
    for measured in image_results:
        declared = declared_by_epoch.get(str(measured["epoch_id"]))
        if declared is None:
            discrepancies.append(
                {
                    "check": "image_metrics",
                    "epoch_id": measured["epoch_id"],
                    "error": "declared_epoch_metrics_missing",
                }
            )
            continue
        for field in (
            "centroid_dx_px",
            "centroid_dy_px",
            "centroid_offset_px",
            "dipole_score",
            "masked_fraction",
            "masked_fraction_center_5x5",
            "masked_fraction_stamp",
            "bad_pixel_count_center_5x5",
            "bad_pixel_count_stamp",
        ):
            declared_value = finite_float(declared.get(field))
            measured_value = finite_float(measured.get(field))
            if declared_value is None and measured_value is None:
                continue
            if declared_value is None or measured_value is None or abs(declared_value - measured_value) > 1e-6:
                discrepancies.append(
                    {
                        "check": "image_metrics",
                        "epoch_id": measured["epoch_id"],
                        "field": field,
                        "declared": declared.get(field),
                        "measured": measured.get(field),
                    }
                )

    hard_blocks: list[str] = []
    # ZTF's embedded ssnamenr/ssdistnr values remain verified, typed context in
    # epoch_metrics.  They are not an independent provider result and establish
    # neither identity corroboration nor a physical track, so they cannot
    # override the measured motion result or create an explaining association.
    association = {
        "type": "none",
        "distance_arcsec": None,
        "explains_event": "unresolved",
        "hard_block": False,
    }
    motion_classification = measured_motion["classification"]

    mandatory_unavailable = any(
        discrepancy.get("error")
        in {
            "detections_missing",
            "detections_unreadable",
            "upper_limits_missing",
            "upper_limits_unreadable",
            "forced_photometry_measurements_missing",
            "forced_photometry_measurements_unreadable",
            "epoch_metrics_missing",
            "epoch_metrics_invalid",
            "motion_fit_missing",
            "motion_fit_invalid",
            "association_epoch_index_missing",
            "association_epoch_index_invalid",
            "embedded_field_availability_missing",
            "embedded_field_availability_invalid",
            "catalog_knowledge_invalid",
            "embedded_context_metric_mismatch",
            "observations_directory_missing",
            "difference_fits_missing",
            "difference_fits_unreadable",
        }
        for discrepancy in discrepancies
    )
    if not integrity["valid"] or any(
        discrepancy.get("error") in {"mask_mismatch", "mask_missing", "mask_unreadable"}
        or (discrepancy.get("field") in recomputed_counts)
        or (discrepancy.get("field") in required_count_fields)
        or discrepancy.get("check") == "image_metrics"
        or discrepancy.get("check") == "packet"
        or discrepancy.get("check") == "detection_event_reconciliation"
        or discrepancy.get("error") == "embedded_field_availability_invalid"
        or discrepancy.get("check") in {"native_astrometry", "native_astrometry_transport"}
        or discrepancy.get("check") in {
            "cutout_selection", "episode_summary", "runtime_provenance",
        }
        or (
            discrepancy.get("check") == "astrometric_motion"
            and discrepancy.get("field") is not None
        )
        for discrepancy in discrepancies
    ):
        status = "FAIL"
    elif mandatory_unavailable:
        status = "INDETERMINATE"
    else:
        status = "PASS"
    return {
        "schema_version": "1.0",
        "packet_id": packet.get("packet_id"),
        "status": status,
        "reproduction_pass": status == "PASS",
        "inputs": inputs,
        "algorithm_versions": algorithms,
        "checks": {
            "packet_hashes": integrity,
            "detection_counts": {
                "declared": declared_counts,
                "measured": recomputed_counts,
            },
            "detection_event_reconciliation": {
                "declared_version": declared_reconciliation_version,
                "expected_version": DETECTION_EVENT_RECONCILIATION_VERSION,
                "source_ledger": (
                    {
                        "schema_version": detection_source_ledger.get("schema_version"),
                        "status": detection_source_ledger.get("status"),
                        "counts": detection_source_ledger.get("counts"),
                    }
                    if isinstance(detection_source_ledger, dict)
                    else None
                ),
                "discrepancies": reconciliation_discrepancies,
            },
            **scientist_checks,
            "image_metrics": image_results,
            "native_astrometry": native_results,
            "astrometric_motion": {
                "declared": declared_motion,
                "measured": measured_motion,
            },
            "association_epoch_index": association_epoch_index,
            "embedded_field_availability": field_availability,
        },
        "computed": {
            "counts": recomputed_counts,
            "motion": motion_classification,
            "motion_fit": measured_motion,
            "association_epoch_index": association_epoch_index,
            "embedded_field_availability": field_availability,
            "association": association,
        },
        "discrepancies": _coded_discrepancies(discrepancies),
        "warnings": sorted(set(warnings)),
        "hard_blocks": hard_blocks,
    }
