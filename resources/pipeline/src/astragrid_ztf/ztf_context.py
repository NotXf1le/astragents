from __future__ import annotations

import hashlib
import json
import math
from importlib.metadata import version
from typing import Any, Iterable

from .resources import resource_path


FIELD_MATRIX_VERSION = "babamul-field-availability-v2"
STATIC_CONTEXT_VERSION = "ztf-alert-static-context-v2"
SSO_NORMALIZATION_VERSION = "ztf-embedded-sso-normalization-v2"
SSO_MAX_CONTRACT_DISTANCE_ARCSEC = 30.0


def value(obj: Any, name: str, default=None):
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def scalar(value_: Any):
    return getattr(value_, "value", value_)


def finite_float(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        result = float(raw)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _load_field_contract(filename: str, schema_version: str) -> dict:
    path = resource_path("config", filename)
    contract = json.loads(path.read_text(encoding="utf-8"))
    if contract.get("schema_version") != schema_version:
        raise RuntimeError("Unsupported Babamul field contract")
    if version("babamul") != contract.get("client_version"):
        raise RuntimeError("Installed Babamul version does not match the field contract")
    return contract


def field_contract() -> dict:
    """Validate the installed Babamul model at its semantic Pydantic boundary.

    Installed Python source bytes may legitimately differ between wheel, sdist,
    or bytecode-only layouts. The ordered public model fields are the actual
    packet-construction contract, so bind them directly and retain upstream
    source digests as provenance rather than treating local file bytes as ABI.
    """
    contract = _load_field_contract(
        "babamul_0.1.0a7_field_contract.json",
        "babamul-field-contract-v2",
    )
    try:
        from babamul.raw_models import ZtfCandidate
    except ImportError as exc:
        raise RuntimeError("Babamul is unavailable for field-contract validation") from exc

    expected = contract.get("client_exposed_candidate_fields")
    if not isinstance(expected, list) or not all(
        isinstance(item, str) and item for item in expected
    ):
        raise RuntimeError("Pinned Babamul field list is invalid")
    actual = list(ZtfCandidate.model_fields)
    if actual != expected:
        raise RuntimeError("Installed Babamul ZtfCandidate fields do not match the pinned contract")
    fingerprint = hashlib.sha256(("\n".join(actual) + "\n").encode("utf-8")).hexdigest()
    if fingerprint != contract.get("runtime_model_field_order_sha256"):
        raise RuntimeError("Pinned Babamul field fingerprint is invalid")
    return contract


def _absence_sentinel(raw: Any) -> bool:
    raw = scalar(raw)
    if raw is None:
        return True
    if isinstance(raw, str):
        return not raw.strip() or raw.strip().lower() == "null" or raw.strip() == "-999"
    return isinstance(raw, (int, float)) and float(raw) == -999.0


def normalize_sso_context(
    designation_raw: Any,
    distance_raw: Any,
    magnitude_raw: Any = None,
) -> dict:
    original_designation = scalar(designation_raw)
    original_distance = scalar(distance_raw)
    original_magnitude = scalar(magnitude_raw)
    if _absence_sentinel(original_designation):
        designation = None
    elif isinstance(original_designation, str):
        designation = original_designation.strip()
    else:
        designation = str(original_designation).strip() or None

    distance_absent = _absence_sentinel(original_distance)
    distance = None if distance_absent else finite_float(original_distance)
    distance_invalid = (
        not distance_absent
        and (distance is None or distance < 0 or distance > SSO_MAX_CONTRACT_DISTANCE_ARCSEC)
    )
    if distance_invalid:
        distance = None

    magnitude = None if _absence_sentinel(original_magnitude) else finite_float(original_magnitude)

    limitations: list[str] = []
    if designation is None:
        if distance_absent:
            state = "ABSENT"
        else:
            state = "INCONSISTENT"
            limitations.append("SSO_DISTANCE_WITHOUT_DESIGNATION")
        distance = None
        magnitude = None
    elif distance is None:
        state = "INCONSISTENT"
        limitations.append("SSO_DESIGNATION_WITH_INVALID_DISTANCE")
        designation = None
        magnitude = None
    else:
        state = "VALID"

    return {
        "schema_version": SSO_NORMALIZATION_VERSION,
        "state": state,
        "designation": designation,
        "distance_arcsec": distance,
        "magnitude": magnitude,
        "limitation_codes": limitations,
        "provenance": {
            "original_designation": original_designation,
            "original_distance": original_distance,
            "original_magnitude": original_magnitude,
            "absence_sentinels": [None, -999, "", "null"],
            "maximum_contract_distance_arcsec": SSO_MAX_CONTRACT_DISTANCE_ARCSEC,
        },
    }


def build_field_availability_matrix(
    alerts: Iterable[Any],
    *,
    sanitized_candidate_fields: set[str],
) -> dict:
    contract = field_contract()
    alerts = list(alerts)
    retained_fields = set(sanitized_candidate_fields) | {"candid"}
    required_retained_fields = set(contract["required_packet_candidate_fields"])
    missing_required_retention = sorted(required_retained_fields - retained_fields)
    if missing_required_retention:
        raise RuntimeError(
            "Live candidate retention policy is incomplete: "
            + ", ".join(missing_required_retention)
        )
    fields = []
    for name in contract["client_exposed_candidate_fields"]:
        populated = any(value(value(alert, "candidate"), name) is not None for alert in alerts)
        preserved = name in retained_fields
        if populated and not preserved:
            state = "NOT_RETAINED_BY_PACKET_POLICY"
        elif populated:
            state = "PRESENT_AND_POPULATED"
        else:
            state = "PRESENT_BUT_NULL"
        fields.append({"field": f"candidate.{name}", "availability": state})
    for name in contract["desired_but_not_exposed_candidate_fields"]:
        fields.append({
            "field": f"candidate.{name}",
            "availability": "NOT_EXPOSED_BY_PINNED_CLIENT",
        })
    return {
        "schema_version": FIELD_MATRIX_VERSION,
        "client_distribution": contract["client_distribution"],
        "client_version": contract["client_version"],
        "runtime_model": contract["runtime_model"],
        "runtime_model_field_order_sha256": contract["runtime_model_field_order_sha256"],
        "packet_retention_policy_version": contract["packet_retention_policy_version"],
        "source_provenance": contract["source_provenance"],
        "source_hashes": contract["source_hashes"],
        "ztf_candidate_schema_version": contract["ztf_candidate_schema_version"],
        "coordinate_frame": contract["coordinate_frame"],
        "fields": fields,
    }


def validate_field_availability_matrix(matrix: Any) -> list[str]:
    current_contract = field_contract()
    errors: list[str] = []
    if not isinstance(matrix, dict):
        return ["field matrix is not an object"]
    schema_version = matrix.get("schema_version")
    if schema_version != FIELD_MATRIX_VERSION:
        return ["field matrix schema version is unsupported"]
    contract = current_contract
    expected_metadata = {
        "schema_version": schema_version,
        "client_distribution": contract["client_distribution"],
        "client_version": contract["client_version"],
        "source_hashes": contract["source_hashes"],
        "ztf_candidate_schema_version": contract["ztf_candidate_schema_version"],
        "coordinate_frame": contract["coordinate_frame"],
    }
    expected_metadata.update({
        "runtime_model": contract["runtime_model"],
        "runtime_model_field_order_sha256": contract["runtime_model_field_order_sha256"],
        "packet_retention_policy_version": contract["packet_retention_policy_version"],
        "source_provenance": contract["source_provenance"],
    })
    for key, expected in expected_metadata.items():
        if matrix.get(key) != expected:
            errors.append(f"{key} does not match the pinned field contract")

    fields = matrix.get("fields")
    if not isinstance(fields, list):
        return [*errors, "fields is not an array"]
    by_name: dict[str, str] = {}
    for item in fields:
        if not isinstance(item, dict) or not isinstance(item.get("field"), str):
            errors.append("field entry is invalid")
            continue
        name = item["field"]
        if name in by_name:
            errors.append(f"duplicate field entry: {name}")
        by_name[name] = str(item.get("availability"))

    exposed = {f"candidate.{name}" for name in contract["client_exposed_candidate_fields"]}
    not_exposed = {f"candidate.{name}" for name in contract["desired_but_not_exposed_candidate_fields"]}
    expected_names = exposed | not_exposed
    if set(by_name) != expected_names:
        errors.append("field set does not match the pinned field contract")
    exposed_states = {
        "PRESENT_AND_POPULATED", "PRESENT_BUT_NULL", "LOST_BY_ASTRAGENTS_SANITIZER",
    }
    if schema_version == FIELD_MATRIX_VERSION:
        exposed_states.add("NOT_RETAINED_BY_PACKET_POLICY")
    for name in exposed:
        if name in by_name and by_name[name] not in exposed_states:
            errors.append(f"pinned-client field has an invalid availability: {name}")
    for name in not_exposed:
        if name in by_name and by_name[name] != "NOT_EXPOSED_BY_PINNED_CLIENT":
            errors.append(f"client capability gap has an invalid availability: {name}")
    return sorted(set(errors))
