"""Immutable provider artifacts for the on-demand Live SSO investigation.

Only packet-bound acquisition, replay, validation, and matching helpers live here.
There is no post-completion alternate scientific pipeline.
"""

from __future__ import annotations
import json
import math
import os
import shutil
import time
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any, Callable
import httpx
from jsonschema import Draft202012Validator
from ...release import verify_packet
from ...resources import pipeline_root, resource_path
from .provider import (
    CURRENT_MATCHER_VERSION,
    CURRENT_QUERY_STRATEGY_VERSION,
    _config,
    _contract,
    _normalize_provider_response,
    build_skybot_status_request,
    match_sso_candidates,
    parse_skybot_status,
)

from ...util import canonical_json, sha256_bytes, sha256_file, utc_now, write_json


WINDOWS_DEVICE_NAMES = {
    "aux", "con", "nul", "prn",
    *(f"com{index}" for index in range(1, 10)),
    *(f"lpt{index}" for index in range(1, 10)),
}


class SsoArtifactValidationError(ValueError):
    pass


def _validate_schema(value: Any, filename: str, label: str) -> None:
    schema_path = resource_path("schemas", filename)
    try:
        schema = json.loads(schema_path.read_text(encoding="utf-8"))
        errors = sorted(Draft202012Validator(schema).iter_errors(value), key=lambda item: list(item.path))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SsoArtifactValidationError(f"{label} schema is unavailable") from exc
    if errors:
        location = "/".join(str(item) for item in errors[0].path) or "<root>"
        raise SsoArtifactValidationError(f"{label} schema validation failed at {location}")


def _safe_relative(name: str) -> str:
    normalized = name.replace("\\", "/")
    without_trailing_slash = normalized.rstrip("/")
    path = PurePosixPath(without_trailing_slash)
    canonical = path.as_posix()
    expected = f"{canonical}/" if normalized.endswith("/") else canonical
    if (
        not without_trailing_slash
        or normalized.startswith("/")
        or path.is_absolute()
        or normalized != expected
        or any(part in {"", ".", ".."} for part in path.parts)
        or any(
            part.endswith((" ", "."))
            or any(ord(character) < 32 or ord(character) == 127 for character in part)
            or any(character in '<>:"|?*' for character in part)
            or part.split(".", 1)[0].casefold() in WINDOWS_DEVICE_NAMES
            for part in path.parts
        )
    ):
        raise SsoArtifactValidationError(f"unsafe archive path: {name}")
    return canonical


def _zip_is_link(info: zipfile.ZipInfo) -> bool:
    return ((info.external_attr >> 16) & 0o170000) == 0o120000


def _extract_zip_safe(
    archive_path: Path,
    destination: Path,
    *,
    max_entries: int,
    max_bytes: int,
) -> list[str]:
    names: set[str] = set()
    portable_names: set[str] = set()
    total = 0
    with zipfile.ZipFile(archive_path) as archive:
        infos = archive.infolist()
        if len(infos) > max_entries:
            raise SsoArtifactValidationError("archive entry bound exceeded")
        for info in infos:
            name = _safe_relative(info.filename)
            portable_name = name.casefold()
            if name in names or portable_name in portable_names:
                raise SsoArtifactValidationError("duplicate or non-portable archive entry")
            names.add(name)
            portable_names.add(portable_name)
            if _zip_is_link(info):
                raise SsoArtifactValidationError("archive links are forbidden")
            if info.is_dir():
                continue
            total += info.file_size
            if total > max_bytes:
                raise SsoArtifactValidationError("archive size bound exceeded")
            target = destination.joinpath(*PurePosixPath(name).parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, target.open("wb") as output:
                shutil.copyfileobj(source, output)
    return sorted(name for name in names if not name.endswith("/"))


def _load_public_packet(archive_path: Path, root: Path) -> tuple[dict, dict, str, str]:
    _extract_zip_safe(archive_path, root, max_entries=1000, max_bytes=64 * 1024 * 1024)
    integrity = verify_packet(root)
    if not integrity.get("valid"):
        raise SsoArtifactValidationError("base public packet integrity failed")
    try:
        packet_raw = (root / "packet.json").read_bytes()
        packet = json.loads(packet_raw.decode("utf-8"))
        index_raw = (root / "timeline" / "association_epoch_index.json").read_bytes()
        index = json.loads(index_raw.decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SsoArtifactValidationError("base public packet substrate is unreadable") from exc
    if (
        not isinstance(packet, dict)
        or packet.get("mode") != "live"
        or packet.get("schema_version") != "2.2"
        or not isinstance(packet.get("packet_id"), str)
        or (packet.get("catalog_knowledge") or {}).get("mode") != "trigger_embedded"
        or any(str(item).startswith("context/sso_asof/") for item in packet.get("files", []))
    ):
        raise SsoArtifactValidationError("base packet is not an accepted public Live packet")
    if (
        not isinstance(index, dict)
        or index.get("schema_version") != "association-epoch-index-v1"
        or not isinstance(index.get("epochs"), list)
        or not isinstance(index.get("source"), dict)
        or not isinstance(index.get("counts"), dict)
    ):
        raise SsoArtifactValidationError("association epoch index is invalid")
    _validate_schema(packet, "packet.schema.json", "base public packet")
    _validate_schema(index, "association_epoch_index.schema.json", "association epoch index")
    return packet, index, sha256_file(archive_path), sha256_bytes(index_raw)


def _embedded_trigger_mpc_identity(root: Path, packet: dict, trigger_candid: str) -> tuple[str | None, str | None]:
    matches: list[dict] = []
    for relative in packet.get("files", []):
        if not isinstance(relative, str) or not relative.startswith("observations/epoch_") or not relative.endswith("/alert.json"):
            continue
        path = root.joinpath(*PurePosixPath(_safe_relative(relative)).parts)
        try:
            alert = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return None, "TRIGGER_ALERT_UNREADABLE"
        if isinstance(alert, dict) and str(alert.get("candid")) == trigger_candid:
            matches.append(alert)
    if len(matches) != 1:
        return None, "TRIGGER_ALERT_NOT_UNIQUE"
    candidate = matches[0].get("candidate")
    if not isinstance(candidate, dict):
        return None, "TRIGGER_CANDIDATE_UNAVAILABLE"
    context = candidate.get("sso_context")
    if (
        not isinstance(context, dict)
        or context.get("state") != "VALID"
        or context.get("limitation_codes") != []
    ):
        return None, "ZTF_EMBEDDED_SSO_IDENTITY_UNAVAILABLE"
    raw_number = candidate.get("ssnamenr")
    if isinstance(raw_number, bool) or raw_number is None:
        return None, "ZTF_EMBEDDED_SSO_IDENTITY_UNAVAILABLE"
    number = str(raw_number).strip()
    if not number or not number.isascii() or not number.isdecimal():
        return None, "ZTF_EMBEDDED_SSO_IDENTITY_UNSUPPORTED"
    return f"mpc_number:{int(number)}", None


def _trigger_identity_corroboration_for_candid(
    *,
    root: Path,
    packet: dict,
    trigger_candid: str,
    matcher: dict,
) -> dict:
    embedded_identity, embedded_limitation = _embedded_trigger_mpc_identity(root, packet, trigger_candid)
    queries = [item for item in matcher.get("queries", []) if str(item.get("candid")) == trigger_candid]
    query = queries[0] if len(queries) == 1 else None
    query_state = query.get("query_state") if query else None
    response_completeness = query.get("response_completeness") if query else None

    compatible_identities: set[str] = set()
    for identity in matcher.get("identities", []):
        canonical_identity = identity.get("canonical_identity")
        if not isinstance(canonical_identity, str) or int(identity.get("conflicting_duplicate_rows", 0)) != 0:
            continue
        trigger_epochs = [
            item for item in identity.get("epochs", [])
            if str(item.get("candid")) == trigger_candid
        ]
        if (
            len(trigger_epochs) == 1
            and trigger_epochs[0].get("returned_in_epoch_cone") is True
            and trigger_epochs[0].get("epoch_compatible") is True
        ):
            compatible_identities.add(canonical_identity)

    ordered_identities = sorted(compatible_identities)
    matched_identity = ordered_identities[0] if len(ordered_identities) == 1 else None
    if query_state != "COMPLETE" or response_completeness != "complete":
        state = "INDETERMINATE"
        reason = "TRIGGER_QUERY_NOT_COMPLETE"
    elif embedded_limitation is not None:
        state = "INDETERMINATE"
        reason = embedded_limitation
    elif len(ordered_identities) > 1:
        state = "AMBIGUOUS"
        reason = "MULTIPLE_COMPATIBLE_TRIGGER_IDENTITIES"
    elif matched_identity is None:
        state = "INDETERMINATE"
        reason = "NO_COMPATIBLE_TRIGGER_IDENTITY"
    elif matched_identity != embedded_identity:
        state = "CONFLICTED"
        reason = "ZTF_SKYBOT_TRIGGER_IDENTITY_MISMATCH"
    else:
        state = "CORROBORATED"
        reason = "ZTF_SKYBOT_TRIGGER_IDENTITY_MATCH"

    return {
        "schema_version": "sso-trigger-identity-corroboration-v1",
        "policy_version": "sso-known-object-association-v1",
        "decision_eligibility": "scientist_tool_only",
        "state": state,
        "trigger_candid": trigger_candid,
        "ztf_embedded_canonical_identity": embedded_identity,
        "skybot_compatible_canonical_identity": matched_identity,
        "compatible_trigger_identity_count": len(ordered_identities),
        "query_state": query_state,
        "response_completeness": response_completeness,
        "reason_codes": [reason],
    }


def _iso_datetime(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.utcoffset() is None or parsed.utcoffset().total_seconds() != 0:
        raise SsoArtifactValidationError("timestamp is not UTC")
    return parsed


def _source_manifest_sha256() -> str:
    root = pipeline_root()
    contract_path = root / "config" / "sso_provider_contract.json"
    contract = _contract()
    entries = [{"path": "config/sso_provider_contract.json", "sha256": sha256_file(contract_path)}]
    for fixture in contract["sanitized_fixtures"]:
        fixture_path = root / fixture["path"]
        digest = sha256_file(fixture_path)
        if digest != fixture["sha256"]:
            raise SsoArtifactValidationError(f"sanitized fixture hash mismatch: {fixture['path']}")
        entries.append({"path": fixture["path"], "sha256": digest})
    return sha256_bytes(canonical_json(entries))


def _queryable_epochs(index: dict) -> tuple[list[dict], list[dict]]:
    contract = _contract()
    queryable: list[dict] = []
    skipped: list[dict] = []
    for epoch in index["epochs"]:
        if epoch.get("association_epoch_eligible") is not True:
            continue
        candid = str(epoch.get("candid"))
        reasons: list[str] = []
        start = epoch.get("jd_start")
        exposure = epoch.get("exposure_seconds")
        midpoint = epoch.get("midpoint_jd")
        if (
            epoch.get("time_state") != "midpoint_available"
            or epoch.get("time_source") != "full_alert_candidate"
            or not isinstance(start, (int, float)) or isinstance(start, bool) or not math.isfinite(float(start))
            or not isinstance(midpoint, (int, float)) or isinstance(midpoint, bool) or not math.isfinite(float(midpoint))
        ):
            reasons.append("ASSOCIATION_MIDPOINT_UNAVAILABLE")
        if (
            not isinstance(exposure, (int, float)) or isinstance(exposure, bool)
            or not math.isfinite(float(exposure)) or float(exposure) <= 0
        ):
            reasons.append("EXPOSURE_DURATION_UNVERIFIED")
        if not reasons and abs(float(midpoint) - (float(start) + float(exposure) / 2.0 / 86400.0)) > 1e-10:
            reasons.append("EXPOSURE_MIDPOINT_INCONSISTENT")
        if epoch.get("coordinate_frame") != "ztf_j2000":
            reasons.append("UNVERIFIED_COORDINATE_FRAME")
        if epoch.get("ztf_candidate_schema_version") != "4.02":
            reasons.append("UNVERIFIED_ZTF_TIME_SCALE")
        ra = epoch.get("ra_deg")
        dec = epoch.get("dec_deg")
        if (
            not isinstance(ra, (int, float)) or isinstance(ra, bool) or not math.isfinite(float(ra))
            or not 0 <= float(ra) < 360
            or not isinstance(dec, (int, float)) or isinstance(dec, bool) or not math.isfinite(float(dec))
            or not -90 <= float(dec) <= 90
        ):
            reasons.append("UNVERIFIED_EPOCH_ASTROMETRY")
        if isinstance(midpoint, (int, float)) and not (
            contract["cone"]["epoch_jd_min"] <= float(midpoint) <= contract["cone"]["epoch_jd_max"]
        ):
            reasons.append("OUTSIDE_PROVIDER_PERIOD")
        if reasons:
            skipped.append({"candid": candid, "reasons": sorted(set(reasons))})
            continue
        queryable.append({
            **epoch,
            "time_scale": contract["ztf_time"]["time_scale"],
            "time_scale_source": contract["ztf_time"]["source_version"],
        })
    return queryable, skipped


def _required_query_set(epochs: list[dict]) -> list[dict]:
    return [{
        "candid": str(item.get("candid")),
        "observation_start_jd": item.get("jd_start"),
        "exposure_seconds": item.get("exposure_seconds"),
        "observation_midpoint_jd": item.get("midpoint_jd"),
        "ra_deg": item.get("ra_deg"),
        "dec_deg": item.get("dec_deg"),
        "required": True,
    } for item in epochs]


def _ordered_confirmation_epochs(queryable: list[dict], trigger: dict) -> list[dict]:
    """Order all independent epochs by temporal leverage, without a count cap."""
    trigger_midpoint = float(trigger["midpoint_jd"])
    return sorted(
        (item for item in queryable if str(item["candid"]) != str(trigger["candid"])),
        key=lambda item: (
            -abs(float(item["midpoint_jd"]) - trigger_midpoint),
            float(item["midpoint_jd"]),
            str(item["candid"]),
        ),
    )


def _query_plan(index: dict, trigger_candid: str, config: dict) -> dict:
    eligible = [item for item in index["epochs"] if item.get("association_epoch_eligible") is True]
    all_queryable, skipped = _queryable_epochs(index)
    if config["matcher_version"] != CURRENT_MATCHER_VERSION:
        raise SsoArtifactValidationError("unsupported SSO query strategy")
    trigger_matches = [item for item in all_queryable if str(item["candid"]) == trigger_candid]
    if len(trigger_matches) > 1:
        raise SsoArtifactValidationError("association epoch index contains duplicate trigger epochs")
    trigger = trigger_matches[0] if trigger_matches else None
    planned = [trigger, *_ordered_confirmation_epochs(all_queryable, trigger)] if trigger is not None else []
    return {
        "strategy_version": CURRENT_QUERY_STRATEGY_VERSION,
        "eligible": eligible,
        "all_queryable": all_queryable,
        "planned": planned,
        "trigger": trigger,
        "skipped": skipped,
    }


def _assert_trigger_epoch(index: dict, trigger_candid: str, trigger_jd: float) -> None:
    """Bind an investigation to the unique trigger epoch from the packet substrate."""
    if isinstance(trigger_jd, bool):
        raise SsoArtifactValidationError("SSO trigger epoch is invalid")
    try:
        canonical_trigger_jd = float(trigger_jd)
    except (TypeError, ValueError) as exc:
        raise SsoArtifactValidationError("SSO trigger epoch is invalid") from exc
    if not math.isfinite(canonical_trigger_jd):
        raise SsoArtifactValidationError("SSO trigger epoch is invalid")
    matches = [item for item in index["epochs"] if str(item.get("candid")) == trigger_candid]
    if len(matches) != 1:
        raise SsoArtifactValidationError("association epoch index does not contain one unique trigger epoch")
    raw_jd = matches[0].get("jd_start")
    if isinstance(raw_jd, bool):
        raise SsoArtifactValidationError("association trigger epoch time is invalid")
    try:
        indexed_jd = float(raw_jd)
    except (TypeError, ValueError) as exc:
        raise SsoArtifactValidationError("association trigger epoch time is invalid") from exc
    if not math.isfinite(indexed_jd) or abs(indexed_jd - canonical_trigger_jd) > 1e-9:
        raise SsoArtifactValidationError("association trigger epoch does not match the decision binding")


def _trigger_has_resolved_compatible_identity(epoch: dict, search: dict, config: dict) -> bool:
    if search.get("query_state") != "COMPLETE":
        return False
    probe = match_sso_candidates([epoch], [search], provider_state_fence="unverified", config=config)
    return any(
        identity["returned_epoch_count"] == 1
        and identity["compatible_epoch_count"] == 1
        and identity["conflicting_duplicate_rows"] == 0
        for identity in probe["identities"]
    )


def _query_selection(plan: dict, selected: list[dict], trigger_match: bool, stop_reason: str) -> dict:
    all_queryable = plan["all_queryable"]
    return {
        "strategy_version": plan["strategy_version"],
        "trigger_candid": str(plan["trigger"]["candid"]) if plan["trigger"] is not None else None,
        "planned_query_candids": [str(item["candid"]) for item in plan["planned"]],
        "selected_query_candids": [str(item["candid"]) for item in selected],
        "resolved_compatible_trigger_identity_found": trigger_match,
        "stop_reason": stop_reason,
        "full_queryable_epoch_count": len(all_queryable),
        "unselected_queryable_epoch_count": max(0, len(all_queryable) - len(selected)),
    }


def _selection_stop_reason(
    plan: dict,
    selected: list[dict],
    searches: list[dict],
    trigger_match: bool,
    config: dict,
) -> str:
    if not plan["planned"]:
        return "TRIGGER_NOT_QUERYABLE"
    if not searches or searches[0]["query_state"] != "COMPLETE":
        return "TRIGGER_QUERY_NOT_COMPLETE"
    if not trigger_match:
        return "NO_RESOLVED_COMPATIBLE_TRIGGER_IDENTITY"
    if len(plan["planned"]) == 1:
        return "NO_INDEPENDENT_CONFIRMATION_AVAILABLE"
    if len(searches) < 2:
        return "MORE_CONFIRMATION_REQUIRED"
    if searches[-1].get("query_state") != "COMPLETE":
        return "CONFIRMATION_QUERY_NOT_COMPLETE"
    probe = match_sso_candidates(selected, searches, provider_state_fence="unverified", config=config)
    if probe["conclusion"] == "COMPATIBLE":
        return "IDENTITY_STABLE_AFTER_INDEPENDENT_CONFIRMATION"
    if probe["diagnostic_conclusion"] in {"AMBIGUOUS", "CONFLICTED"}:
        return "IDENTITY_CONFLICT_DETECTED"
    if len(selected) >= len(plan["planned"]):
        return "QUERYABLE_EPOCHS_EXHAUSTED"
    return "MORE_CONFIRMATION_REQUIRED"


def _write_bytes_atomic(path: Path, value: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_bytes(value)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _artifact_id(root: Path, path: Path) -> str:
    try:
        relative = path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError as exc:
        raise SsoArtifactValidationError("artifact path escapes staging root") from exc
    return _safe_relative(relative)


def _retryable_status(status_code: int) -> bool:
    return status_code in {408, 429} or 500 <= status_code <= 599


def _transport_error(error: BaseException) -> bool:
    return isinstance(error, (httpx.TransportError, TimeoutError))


def _acquire_logical_request(
    *,
    root: Path,
    logical_dir: Path,
    request: dict,
    request_order: int,
    attempt_id: str,
    kind: str,
    requested_epochs: list[float],
    fetch: Callable[[dict], dict],
    cancelled: Callable[[], bool],
) -> tuple[dict, dict]:
    config = _config()
    logical_name = "status" if kind == "status" else f"epoch:{request['candid']}"
    request_artifact = {
        **request,
        "attempt_id": attempt_id,
        "request_order": request_order,
        "logical_request": logical_name,
    }
    _validate_schema(request_artifact, "sso_provider_artifact.schema.json", "provider request artifact")
    write_json(logical_dir / "request.json", request_artifact)
    attempts: list[dict] = []
    accepted_attempt: int | None = None
    accepted_response: dict | None = None
    retry_liveness_seconds = float(config["bounds"]["retry_liveness_seconds"])
    retry_deadline = time.monotonic() + retry_liveness_seconds
    initial_backoff = float(config["bounds"]["retry_initial_backoff_milliseconds"]) / 1000.0
    maximum_backoff = float(config["bounds"]["retry_max_backoff_milliseconds"]) / 1000.0
    backoff = initial_backoff
    attempt_number = 0
    stop_reason = "RETRY_LIVENESS_EXHAUSTED"
    while True:
        if attempt_number > 0 and time.monotonic() >= retry_deadline:
            break
        attempt_number += 1
        if cancelled():
            raise InterruptedError("SSO investigation acquisition cancelled")
        started = utc_now()
        clock = time.perf_counter()
        response: dict | None = None
        error_type: str | None = None
        try:
            response = fetch(request)
        except BaseException as exc:
            if isinstance(exc, (KeyboardInterrupt, SystemExit)):
                raise
            error_type = type(exc).__name__
            if not _transport_error(exc):
                attempts.append({
                    "attempt": attempt_number,
                    "started_at_utc": started,
                    "completed_at_utc": utc_now(),
                    "latency_milliseconds": (time.perf_counter() - clock) * 1000.0,
                    "status_code": None,
                    "transport_error": error_type,
                    "media_type": None,
                    "byte_count": 0,
                    "body_truncated": False,
                    "response_artifact_id": None,
                    "retryable": False,
                })
                stop_reason = "NON_RETRYABLE_TRANSPORT_ERROR"
                break
        completed = utc_now()
        latency = (time.perf_counter() - clock) * 1000.0
        if response is None:
            attempts.append({
                "attempt": attempt_number,
                "started_at_utc": started,
                "completed_at_utc": completed,
                "latency_milliseconds": latency,
                "status_code": None,
                "transport_error": error_type,
                "media_type": None,
                "byte_count": 0,
                "body_truncated": False,
                "response_artifact_id": None,
                "retryable": True,
            })
            should_retry = True
        else:
            try:
                status_code = int(response.get("status_code"))
                if isinstance(response.get("status_code"), bool) or not 100 <= status_code <= 599:
                    raise ValueError("status code is invalid")
                raw_body = response.get("body") or b""
                if not isinstance(raw_body, (bytes, bytearray)):
                    raise TypeError("response body is not bytes")
                content_type = str(response.get("content_type") or "")
                if len(content_type) > int(config["bounds"]["max_string_characters"]):
                    raise ValueError("content type is too long")
            except (TypeError, ValueError, OverflowError) as exc:
                attempts.append({
                    "attempt": attempt_number,
                    "started_at_utc": started,
                    "completed_at_utc": completed,
                    "latency_milliseconds": latency,
                    "status_code": None,
                    "transport_error": f"INVALID_TRANSPORT_RESPONSE_{type(exc).__name__}",
                    "media_type": None,
                    "byte_count": 0,
                    "body_truncated": False,
                    "response_artifact_id": None,
                    "retryable": False,
                })
                stop_reason = "INVALID_TRANSPORT_RESPONSE"
                break
            maximum_body = int(config["bounds"][
                "max_status_response_bytes" if kind == "status" else "max_response_bytes"
            ])
            body = bytes(raw_body[: maximum_body + 1])
            body_truncated = bool(response.get("body_truncated")) or len(raw_body) > maximum_body
            response_path = logical_dir / "responses" / f"attempt_{attempt_number:03d}.bin"
            _write_bytes_atomic(response_path, body)
            retryable = _retryable_status(status_code)
            attempts.append({
                "attempt": attempt_number,
                "started_at_utc": started,
                "completed_at_utc": completed,
                "latency_milliseconds": latency,
                "status_code": status_code,
                "transport_error": None,
                "media_type": content_type,
                "byte_count": len(body),
                "body_truncated": body_truncated,
                "response_artifact_id": _artifact_id(root, response_path),
                "response_sha256": sha256_bytes(body),
                "retryable": retryable,
            })
            should_retry = retryable
            if not should_retry:
                accepted_attempt = attempt_number
                accepted_response = {
                    "status_code": status_code,
                    "content_type": content_type,
                    "body": body,
                    "body_truncated": body_truncated,
                }
                stop_reason = "ACCEPTED_TERMINAL_RESPONSE"
        if not should_retry:
            break
        remaining_liveness = retry_deadline - time.monotonic()
        if remaining_liveness <= 0:
            stop_reason = "RETRY_LIVENESS_EXHAUSTED"
            break
        sleep_deadline = time.monotonic() + min(backoff, remaining_liveness)
        while time.monotonic() < sleep_deadline:
            if cancelled():
                raise InterruptedError("SSO investigation acquisition cancelled")
            time.sleep(min(0.05, max(0.0, sleep_deadline - time.monotonic())))
        backoff = min(maximum_backoff, max(initial_backoff, backoff * 2.0))
    attempts_artifact = {
        "schema_version": "sso-transport-attempts-v2",
        "attempt_id": attempt_id,
        "logical_request": logical_name,
        "request_order": request_order,
        "retry_liveness_seconds": retry_liveness_seconds,
        "attempts": attempts,
        "accepted_attempt": accepted_attempt,
        "stop_reason": stop_reason,
    }
    _validate_schema(attempts_artifact, "sso_provider_artifact.schema.json", "transport attempts artifact")
    write_json(logical_dir / "attempts.json", attempts_artifact)
    transport_errors = [
        {"attempt": item["attempt"], "error_type": item["transport_error"]}
        for item in attempts
        if item["transport_error"]
    ]
    if kind == "status":
        if accepted_response is None:
            normalized = {
                "schema_version": "skybot-status-normalized-v1",
                "available": False,
                "state": "unavailable",
                "reason_code": "TRANSPORT_ATTEMPTS_EXHAUSTED",
                "requested_epoch_count": len(requested_epochs),
                "all_requested_epochs_covered": False,
            }
        elif accepted_response["status_code"] != 200 or accepted_response["body_truncated"]:
            normalized = {
                "schema_version": "skybot-status-normalized-v1",
                "available": False,
                "state": "unavailable",
                "reason_code": f"HTTP_{accepted_response['status_code']}",
                "requested_epoch_count": len(requested_epochs),
                "all_requested_epochs_covered": False,
            }
        else:
            try:
                normalized = parse_skybot_status(
                    accepted_response["body"], accepted_response["content_type"], requested_epochs,
                )
            except ValueError as exc:
                normalized = {
                    "schema_version": "skybot-status-normalized-v1",
                    "available": False,
                    "state": "unavailable",
                    "reason_code": "STATUS_PARSE_FAILED",
                    "error_type": type(exc).__name__,
                    "requested_epoch_count": len(requested_epochs),
                    "all_requested_epochs_covered": False,
                }
        write_json(logical_dir / "normalized.json", normalized)
    else:
        if accepted_response is None:
            normalized, query_state = _normalize_provider_response(
                status_code=None,
                content_type=None,
                raw=b"",
                body_truncated=False,
                errors=transport_errors,
                config=config,
                request=request,
            )
        else:
            normalized, query_state = _normalize_provider_response(
                status_code=accepted_response["status_code"],
                content_type=accepted_response["content_type"],
                raw=accepted_response["body"],
                body_truncated=accepted_response["body_truncated"],
                errors=transport_errors,
                config=config,
                request=request,
            )
        normalized["query_state"] = query_state
        write_json(logical_dir / "normalized_candidates.json", normalized)
    _validate_schema(normalized, "sso_provider_artifact.schema.json", "normalized provider artifact")
    return attempts_artifact, normalized


def _write_suppressed_status(
    root: Path,
    logical_dir: Path,
    request_order: int,
    attempt_id: str,
    *,
    reason: str,
    requested_epoch_count: int,
) -> tuple[dict, dict]:
    request = {
        **build_skybot_status_request(),
        "attempt_id": attempt_id,
        "request_order": request_order,
        "logical_request": "status",
        "network_suppressed_reason": reason,
    }
    _validate_schema(request, "sso_provider_artifact.schema.json", "suppressed status request artifact")
    write_json(logical_dir / "request.json", request)
    attempts = {
        "schema_version": "sso-transport-attempts-v2",
        "attempt_id": attempt_id,
        "logical_request": "status",
        "request_order": request_order,
        "retry_liveness_seconds": float(_config()["bounds"]["retry_liveness_seconds"]),
        "attempts": [],
        "accepted_attempt": None,
        "stop_reason": "NETWORK_SUPPRESSED",
    }
    _validate_schema(attempts, "sso_provider_artifact.schema.json", "suppressed transport attempts artifact")
    write_json(logical_dir / "attempts.json", attempts)
    normalized = {
        "schema_version": "skybot-status-normalized-v1",
        "available": False,
        "state": "unavailable",
        "reason_code": reason,
        "requested_epoch_count": requested_epoch_count,
        "all_requested_epochs_covered": False,
    }
    _validate_schema(normalized, "sso_provider_artifact.schema.json", "suppressed normalized status artifact")
    write_json(logical_dir / "normalized.json", normalized)
    return attempts, normalized


def _write_unqueried_status(
    root: Path,
    logical_dir: Path,
    request_order: int,
    attempt_id: str,
) -> tuple[dict, dict]:
    return _write_suppressed_status(
        root, logical_dir, request_order, attempt_id,
        reason="NO_QUERYABLE_EPOCHS", requested_epoch_count=0,
    )


def _media_type(path: str) -> str:
    if path.endswith(".json"):
        return "application/json"
    if path.endswith(".bin"):
        return "application/octet-stream"
    return "text/plain"


def _payload_registry(root: Path) -> list[dict]:
    registry = []
    for path in sorted(item for item in root.rglob("*") if item.is_file()):
        relative = _artifact_id(root, path)
        if relative in {"manifest.json", "SHA256SUMS"}:
            continue
        registry.append({
            "path": relative,
            "media_type": _media_type(relative),
            "bytes": path.stat().st_size,
            "sha256": sha256_file(path),
        })
    return registry


def _load_json(path: Path, label: str) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SsoArtifactValidationError(f"{label} is unreadable") from exc
    if not isinstance(value, dict):
        raise SsoArtifactValidationError(f"{label} is not an object")
    return value


def _accepted_response(root: Path, attempts: dict) -> tuple[dict | None, list[dict]]:
    records = attempts.get("attempts")
    accepted = attempts.get("accepted_attempt")
    retry_liveness_seconds = float(_config()["bounds"]["retry_liveness_seconds"])
    stop_reason = attempts.get("stop_reason")
    if (
        set(attempts) != {
            "schema_version", "attempt_id", "logical_request", "request_order",
            "retry_liveness_seconds", "attempts", "accepted_attempt", "stop_reason",
        }
        or attempts.get("schema_version") != "sso-transport-attempts-v2"
        or attempts.get("retry_liveness_seconds") != retry_liveness_seconds
        or not isinstance(records, list)
        or stop_reason not in {
            "ACCEPTED_TERMINAL_RESPONSE", "NON_RETRYABLE_TRANSPORT_ERROR",
            "INVALID_TRANSPORT_RESPONSE", "RETRY_LIVENESS_EXHAUSTED", "NETWORK_SUPPRESSED",
        }
    ):
        raise SsoArtifactValidationError("transport attempt list is invalid")
    if [item.get("attempt") for item in records if isinstance(item, dict)] != list(range(1, len(records) + 1)):
        raise SsoArtifactValidationError("transport attempt order is not contiguous")
    response: dict | None = None
    previous_completed = None
    for item in records:
        if not isinstance(item, dict):
            raise SsoArtifactValidationError("transport attempt record is invalid")
        base_fields = {
            "attempt", "started_at_utc", "completed_at_utc", "latency_milliseconds",
            "status_code", "transport_error", "media_type", "byte_count",
            "body_truncated", "response_artifact_id", "retryable",
        }
        expected_fields = base_fields | ({"response_sha256"} if item.get("response_artifact_id") is not None else set())
        try:
            started = _iso_datetime(str(item.get("started_at_utc")))
            completed = _iso_datetime(str(item.get("completed_at_utc")))
        except (ValueError, TypeError) as exc:
            raise SsoArtifactValidationError("transport attempt timestamp is invalid") from exc
        if (
            set(item) != expected_fields
            or completed < started
            or (previous_completed is not None and started < previous_completed)
            or not isinstance(item.get("latency_milliseconds"), (int, float))
            or isinstance(item.get("latency_milliseconds"), bool)
            or not math.isfinite(float(item["latency_milliseconds"]))
            or float(item["latency_milliseconds"]) < 0
            or not isinstance(item.get("byte_count"), int) or isinstance(item.get("byte_count"), bool)
            or item["byte_count"] < 0
            or not isinstance(item.get("body_truncated"), bool)
            or not isinstance(item.get("retryable"), bool)
        ):
            raise SsoArtifactValidationError("transport attempt record is invalid")
        previous_completed = completed
        artifact = item.get("response_artifact_id")
        if artifact is None:
            if (
                item.get("status_code") is not None
                or item.get("byte_count") != 0
                or item.get("media_type") is not None
                or not isinstance(item.get("transport_error"), str)
                or not item["transport_error"]
            ):
                raise SsoArtifactValidationError("transport attempt without body is incoherent")
        else:
            relative = _safe_relative(str(artifact))
            if not relative.endswith(f"/responses/attempt_{item['attempt']:03d}.bin"):
                raise SsoArtifactValidationError("transport response artifact identity is invalid")
            path = root.joinpath(*PurePosixPath(relative).parts)
            if not path.is_file():
                raise SsoArtifactValidationError("transport response artifact is missing")
            raw = path.read_bytes()
            status_code = item.get("status_code")
            if (
                not isinstance(status_code, int) or isinstance(status_code, bool) or not 100 <= status_code <= 599
                or item.get("transport_error") is not None
                or not isinstance(item.get("media_type"), str)
                or len(item["media_type"]) > int(_config()["bounds"]["max_string_characters"])
                or item.get("retryable") != _retryable_status(status_code)
                or len(raw) != item.get("byte_count")
                or sha256_bytes(raw) != item.get("response_sha256")
            ):
                raise SsoArtifactValidationError("transport response artifact metadata is invalid")
            if accepted == item["attempt"]:
                response = {
                    "status_code": item["status_code"],
                    "content_type": item["media_type"],
                    "body": raw,
                    "body_truncated": item["body_truncated"],
                }
    if accepted is not None and (
        not isinstance(accepted, int) or isinstance(accepted, bool)
        or accepted != len(records) or response is None
    ):
        raise SsoArtifactValidationError("accepted transport attempt is invalid")
    for item in records[:-1]:
        if item.get("retryable") is not True:
            raise SsoArtifactValidationError("transport attempt continued after a terminal result")
    if stop_reason == "NETWORK_SUPPRESSED" and (records or accepted is not None):
        raise SsoArtifactValidationError("suppressed transport attempts are not empty")
    if stop_reason == "ACCEPTED_TERMINAL_RESPONSE" and accepted is None:
        raise SsoArtifactValidationError("terminal response is not selected")
    if stop_reason == "RETRY_LIVENESS_EXHAUSTED" and (
        not records or accepted is not None or records[-1].get("retryable") is not True
    ):
        raise SsoArtifactValidationError("retry liveness termination is incoherent")
    if stop_reason in {"NON_RETRYABLE_TRANSPORT_ERROR", "INVALID_TRANSPORT_RESPONSE"} and (
        not records or accepted is not None or records[-1].get("retryable") is not False
    ):
        raise SsoArtifactValidationError("terminal transport error is incoherent")
    return response, records


def _replay_logical(
    root: Path,
    logical_dir: Path,
    *,
    kind: str,
    requested_epochs: list[float],
    candidate_capacity: int | None = None,
    config: dict,
    parser_version: str,
    normalized_response_schema_version: str,
) -> tuple[dict, dict, dict, int]:
    request = _load_json(logical_dir / "request.json", "artifact request")
    attempts = _load_json(logical_dir / "attempts.json", "artifact attempts")
    _validate_schema(request, "sso_provider_artifact.schema.json", "replayed provider request artifact")
    _validate_schema(attempts, "sso_provider_artifact.schema.json", "replayed transport attempts artifact")
    if (
        request.get("attempt_id") != attempts.get("attempt_id")
        or request.get("request_order") != attempts.get("request_order")
        or request.get("logical_request") != attempts.get("logical_request")
    ):
        raise SsoArtifactValidationError("request and attempt identities differ")
    response, records = _accepted_response(root, attempts)
    errors = [
        {"attempt": item["attempt"], "error_type": item["transport_error"]}
        for item in records if item.get("transport_error")
    ]
    parsed_candidate_count = 0
    if kind == "status":
        declared = _load_json(logical_dir / "normalized.json", "normalized status")
        suppressed_reason = request.get("network_suppressed_reason")
        if suppressed_reason in {"NO_QUERYABLE_EPOCHS", "POSITIVE_ONLY_QUERY_STRATEGY"}:
            expected = {
                "schema_version": "skybot-status-normalized-v1", "available": False,
                "state": "unavailable", "reason_code": suppressed_reason,
                "requested_epoch_count": len(requested_epochs), "all_requested_epochs_covered": False,
            }
        elif response is None:
            expected = {
                "schema_version": "skybot-status-normalized-v1", "available": False,
                "state": "unavailable", "reason_code": "TRANSPORT_ATTEMPTS_EXHAUSTED",
                "requested_epoch_count": len(requested_epochs), "all_requested_epochs_covered": False,
            }
        elif response["status_code"] != 200 or response["body_truncated"]:
            expected = {
                "schema_version": "skybot-status-normalized-v1", "available": False,
                "state": "unavailable", "reason_code": f"HTTP_{response['status_code']}",
                "requested_epoch_count": len(requested_epochs), "all_requested_epochs_covered": False,
            }
        else:
            try:
                expected = parse_skybot_status(response["body"], response["content_type"], requested_epochs)
            except ValueError as exc:
                expected = {
                    "schema_version": "skybot-status-normalized-v1", "available": False,
                    "state": "unavailable", "reason_code": "STATUS_PARSE_FAILED",
                    "error_type": type(exc).__name__, "requested_epoch_count": len(requested_epochs),
                    "all_requested_epochs_covered": False,
                }
    else:
        declared = _load_json(logical_dir / "normalized_candidates.json", "normalized cone response")
        if response is None:
            expected, query_state = _normalize_provider_response(
                status_code=None, content_type=None, raw=b"", body_truncated=False,
                errors=errors, config=config, request=request, parser_version=parser_version,
            )
        else:
            expected, query_state = _normalize_provider_response(
                status_code=response["status_code"], content_type=response["content_type"],
                raw=response["body"], body_truncated=response["body_truncated"],
                errors=errors, config=config, request=request, parser_version=parser_version,
            )
        expected["query_state"] = query_state
        parsed_candidate_count = len(expected.get("candidates", []))
        if candidate_capacity is not None and parsed_candidate_count > candidate_capacity:
            expected = {
                "schema_version": normalized_response_schema_version,
                "parse_state": "BOUND_EXCEEDED",
                "response_completeness": "partial",
                "row_count": 0,
                "candidates": [],
                "query_state": "INCOMPLETE",
            }
    if canonical_json(expected) != canonical_json(declared):
        raise SsoArtifactValidationError("normalized provider response differs from replay")
    _validate_schema(declared, "sso_provider_artifact.schema.json", "replayed normalized provider artifact")
    return request, attempts, declared, parsed_candidate_count


def _logical_payload_paths(root: Path, logical_dir: Path, attempts: dict, normalized_name: str) -> set[str]:
    paths = {
        _artifact_id(root, logical_dir / "request.json"),
        _artifact_id(root, logical_dir / "attempts.json"),
        _artifact_id(root, logical_dir / normalized_name),
    }
    for item in attempts["attempts"]:
        artifact = item.get("response_artifact_id")
        if artifact is not None:
            paths.add(_safe_relative(str(artifact)))
    return paths
