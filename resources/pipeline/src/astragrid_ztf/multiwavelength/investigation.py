from __future__ import annotations

import hashlib
import json
import math
import os
import re
import tempfile
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path, PurePosixPath
from typing import Callable

from jsonschema import Draft202012Validator

from ..identifiers import canonical_candid
from ..live.sso.artifact import _extract_zip_safe, _safe_relative
from ..live.decision_binding import _assert_binding_files, _parse_binding
from ..release import verify_packet
from ..resources import resource_path
from ..util import canonical_json, sha256_bytes, sha256_file, utc_now, write_json
from .model import (
    NORMALIZER_VERSION,
    SCHEMA_VERSION,
    build_model_payload,
    finite,
    iso_to_mjd,
    normalize_allwise,
    normalize_mast_galex,
    normalize_swift_lsxps,
    normalize_vlass,
    representative_records,
    validate_request,
)
from .providers import (
    HttpTransport,
    ProviderResponse,
    ProviderUnavailable,
    allwise_request,
    allwise_request_value,
    mast_galex_request,
    mast_galex_request_value,
    swift_lsxps_request,
    swift_lsxps_request_value,
    selected_vlass_observations,
    vlass_cutout_redirect_is_allowed,
    vlass_data_request_value,
    vlass_datalink_request_value,
    vlass_epoch_key,
    vlass_request,
    vlass_sia_redirect_is_allowed,
    vlass_sia_request_value,
    vlass_soda_descriptor,
    vlass_soda_request_value,
    vlass_soda_subset,
)

BUILD_RESULT_VERSION = "multiwavelength-investigation-build-result-v1"
VERIFY_RESULT_VERSION = "multiwavelength-investigation-verification-result-v1"
VERIFIER_VERSION = "multiwavelength-investigation-verifier-v3"
REGISTRY_VERSION = "multiwavelength-provider-registry-v2"
PROVIDER_PLAN = (
    ("X_RAY", "SWIFT_LSXPS", "swift_lsxps"),
    ("INFRARED", "IRSA_ALLWISE", "irsa_tap"),
    ("ULTRAVIOLET", "MAST_CAOM", "mast_caom"),
    ("RADIO", "RADIO_LOCAL_RMS", "radio"),
)


class MultiwavelengthValidationError(ValueError):
    pass


def _config_path() -> Path:
    return resource_path("config", "multiwavelength.json")


def _schema_path() -> Path:
    return resource_path("schemas", "multiwavelength_investigation.schema.json")


def _positive_int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _finite_config_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    result = float(value)
    return result if math.isfinite(result) else None


def _validate_config_value(value: object) -> dict:
    if (
        not isinstance(value, dict)
        or value.get("schema_version") != "multiwavelength-provider-policy-v2"
        or value.get("normalizer_version") != NORMALIZER_VERSION
        or value.get("knowledge_boundary") != "LIVE_CURRENT"
    ):
        raise MultiwavelengthValidationError("multiwavelength configuration is invalid")
    transport = value.get("transport")
    artifact = value.get("artifact")
    providers = value.get("providers")
    if not isinstance(transport, dict) or not isinstance(artifact, dict) or not isinstance(providers, dict):
        raise MultiwavelengthValidationError("multiwavelength configuration sections are invalid")
    numeric_transport: dict[str, float] = {}
    for key in (
        "request_timeout_seconds", "retry_liveness_seconds",
        "retry_initial_milliseconds", "retry_maximum_milliseconds",
    ):
        raw = _finite_config_number(transport.get(key))
        if raw is None or raw <= 0:
            raise MultiwavelengthValidationError(f"multiwavelength transport field {key} is invalid")
        numeric_transport[key] = raw
    if (_positive_int(transport.get("maximum_response_bytes")) is None
        or numeric_transport["request_timeout_seconds"] > numeric_transport["retry_liveness_seconds"]
        or numeric_transport["retry_initial_milliseconds"] > numeric_transport["retry_maximum_milliseconds"]
        or numeric_transport["retry_maximum_milliseconds"] > numeric_transport["retry_liveness_seconds"] * 1000.0):
        raise MultiwavelengthValidationError("multiwavelength transport bounds are invalid")
    if (_positive_int(artifact.get("maximum_entries")) is None
        or _positive_int(artifact.get("maximum_uncompressed_bytes")) is None):
        raise MultiwavelengthValidationError("multiwavelength artifact bounds are invalid")
    expected_endpoints = {
        "swift_lsxps": "https://www.swift.ac.uk/API/main.php",
        "irsa_tap": "https://irsa.ipac.caltech.edu/TAP/sync",
        "mast_caom": "https://mast.stsci.edu/api/v0/invoke",
    }
    for provider_id, endpoint in expected_endpoints.items():
        provider = providers.get(provider_id)
        if not isinstance(provider, dict) or provider.get("endpoint") != endpoint or not isinstance(provider.get("enabled"), bool):
            raise MultiwavelengthValidationError(f"multiwavelength provider {provider_id} is invalid")
    swift = providers["swift_lsxps"]
    irsa = providers["irsa_tap"]
    mast = providers["mast_caom"]
    radio = providers.get("radio")
    if swift.get("api_version") != "1.0.5" or swift.get("catalog") != "LSXPS":
        raise MultiwavelengthValidationError("Swift LSXPS contract is invalid")
    local_radius = _finite_config_number(irsa.get("allwise_local_density_radius_arcsec"))
    match_radius = _finite_config_number(irsa.get("allwise_match_radius_arcsec"))
    release_mjd = _finite_config_number(irsa.get("allwise_release_mjd"))
    max_irsa_rows = _positive_int(irsa.get("maximum_rows"))
    if (irsa.get("allwise_catalog") != "allwise_p3as_psd"
        or local_radius is None or match_radius is None or release_mjd is None
        or not 0 < match_radius < local_radius or max_irsa_rows is None or max_irsa_rows < 2):
        raise MultiwavelengthValidationError("IRSA AllWISE contract is invalid")
    fallback_release = mast.get("galex_fallback_release_mjd")
    mast_radius = _finite_config_number(mast.get("radius_degrees"))
    if (mast_radius is None or mast_radius <= 0
        or _positive_int(mast.get("maximum_rows")) is None
        or (fallback_release is not None and _finite_config_number(fallback_release) is None)):
        raise MultiwavelengthValidationError("MAST GALEX contract is invalid")
    expected_radio = {
        "sia_endpoint": "https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/sia/v2query",
        "datalink_endpoint": "https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/caom2ops/datalink",
        "soda_endpoint": "https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/caom2ops/sync",
        "data_endpoint": "https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/data/pub/VLASS",
        "sia_redirect_host": "ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca",
        "cutout_redirect_host": "cadc-west-01.canfar.net",
        "storage_redirect_host": "ws-cadc.canfar.net",
    }
    if (not isinstance(radio, dict) or not isinstance(radio.get("enabled"), bool)
        or radio.get("collection") != "VLASS"
        or any(radio.get(key) != expected for key, expected in expected_radio.items())
        or _positive_int(radio.get("maximum_sia_rows")) is None
        or not 1 <= int(radio["maximum_sia_rows"]) <= 256
        or _positive_int(radio.get("maximum_epochs")) is None
        or not 1 <= int(radio["maximum_epochs"]) <= 4
        or _positive_int(radio.get("minimum_local_rms_pixels")) is None):
        raise MultiwavelengthValidationError("radio provider policy is invalid")
    radio_numbers = {
        key: _finite_config_number(radio.get(key))
        for key in (
            "search_radius_degrees", "cutout_radius_arcsec", "minimum_finite_pixel_fraction",
            "local_rms_annulus_inner_beams", "local_rms_annulus_outer_beams",
            "forced_fit_radius_beams", "confusion_inner_beams", "confusion_outer_beams",
            "confusion_sigma_threshold", "confusion_fraction_of_forced_peak",
            "maximum_fit_residual_rms_ratio", "maximum_background_rms_ratio",
            "maximum_fit_residual_fraction_of_peak",
            "detection_sigma", "upper_limit_sigma",
        )
    }
    if (any(value is None or value <= 0 for value in radio_numbers.values())
        or radio_numbers["search_radius_degrees"] > 0.05
        or not 30 <= radio_numbers["cutout_radius_arcsec"] <= 90
        or radio_numbers["minimum_finite_pixel_fraction"] > 1
        or radio_numbers["local_rms_annulus_inner_beams"] >= radio_numbers["local_rms_annulus_outer_beams"]
        or radio_numbers["confusion_inner_beams"] >= radio_numbers["confusion_outer_beams"]
        or radio_numbers["upper_limit_sigma"] >= radio_numbers["detection_sigma"]
        or radio_numbers["confusion_fraction_of_forced_peak"] > 1
        or radio_numbers["maximum_fit_residual_fraction_of_peak"] > 1):
        raise MultiwavelengthValidationError("radio scientific bounds are invalid")
    return value


def _config() -> dict:
    try:
        value = json.loads(_config_path().read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MultiwavelengthValidationError("multiwavelength configuration is unavailable") from exc
    return _validate_config_value(value)


def _schema_validate(value: dict) -> None:
    schema = json.loads(_schema_path().read_text(encoding="utf-8"))
    errors = sorted(Draft202012Validator(schema).iter_errors(value), key=lambda item: list(item.path))
    if errors:
        where = "/".join(str(part) for part in errors[0].path) or "<root>"
        raise MultiwavelengthValidationError(f"multiwavelength schema validation failed at {where}: {errors[0].message}")


def _load_packet(packet_zip: Path, destination: Path) -> tuple[dict, dict, str]:
    config = _config()
    _extract_zip_safe(
        packet_zip, destination,
        max_entries=int(config["artifact"]["maximum_entries"]) * 20,
        max_bytes=128 * 1024 * 1024,
    )
    integrity = verify_packet(destination)
    if not integrity.get("valid"):
        raise MultiwavelengthValidationError("base packet integrity failed")
    try:
        packet = json.loads((destination / "packet.json").read_text(encoding="utf-8"))
        association_index = json.loads(
            (destination / "timeline" / "association_epoch_index.json").read_text(encoding="utf-8")
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MultiwavelengthValidationError("base packet is unreadable") from exc
    if (
        not isinstance(packet, dict)
        or packet.get("mode") != "live"
        or packet.get("schema_version") not in {"2.1", "2.2"}
        or not isinstance(packet.get("packet_id"), str)
        or not isinstance(packet.get("snapshot"), dict)
        or not isinstance(association_index, dict)
        or association_index.get("schema_version") != "association-epoch-index-v1"
        or not isinstance(association_index.get("epochs"), list)
    ):
        raise MultiwavelengthValidationError("base packet is not an accepted Live packet")
    return packet, association_index, sha256_file(packet_zip)


def _target(packet: dict, association_index: dict, binding: dict, packet_sha256: str) -> dict:
    snapshot = packet["snapshot"]
    raw_candid = snapshot.get("trigger_candid")
    try:
        candid = canonical_candid(raw_candid) if isinstance(raw_candid, str) else None
    except ValueError:
        candid = None
    trigger_epochs = [
        item for item in association_index["epochs"]
        if isinstance(item, dict) and item.get("candid") == binding.get("trigger_candid")
    ]
    if len(trigger_epochs) != 1:
        raise MultiwavelengthValidationError("association epoch index does not contain one unique trigger epoch")
    trigger_epoch = trigger_epochs[0]
    ra = trigger_epoch.get("ra_deg")
    dec = trigger_epoch.get("dec_deg")
    trigger = trigger_epoch.get("jd_start")
    snapshot_cutoff = snapshot.get("cutoff_jd")
    index_cutoff = association_index.get("observation_evidence_cutoff_jd")
    if (
        candid is None
        or isinstance(ra, bool) or not isinstance(ra, (int, float)) or not math.isfinite(float(ra)) or not 0 <= float(ra) < 360
        or isinstance(dec, bool) or not isinstance(dec, (int, float)) or not math.isfinite(float(dec)) or not -90 <= float(dec) <= 90
        or isinstance(trigger, bool) or not isinstance(trigger, (int, float)) or not math.isfinite(float(trigger))
        or isinstance(snapshot_cutoff, bool) or not isinstance(snapshot_cutoff, (int, float)) or not math.isfinite(float(snapshot_cutoff))
        or isinstance(index_cutoff, bool) or not isinstance(index_cutoff, (int, float)) or not math.isfinite(float(index_cutoff))
        or snapshot.get("time_basis") != "absolute_jd"
        or trigger_epoch.get("coordinate_frame") != "ztf_j2000"
        or trigger_epoch.get("association_epoch_eligible") is not True
        or trigger_epoch.get("time_source") != "full_alert_candidate"
        or trigger_epoch.get("ztf_candidate_schema_version") != "4.02"
        or binding["packet_id"] != packet["packet_id"]
        or binding["packet_sha256"] != packet_sha256
        or binding["trigger_candid"] != candid
        or abs(float(binding["trigger_jd"]) - float(trigger)) > 1e-9
        or abs(float(snapshot_cutoff) - float(trigger)) > 1e-9
        or abs(float(index_cutoff) - float(trigger)) > 1e-9
    ):
        raise MultiwavelengthValidationError("packet and decision binding do not agree")
    return {"ra_deg": float(ra), "dec_deg": float(dec), "trigger_mjd": float(trigger) - 2400000.5, "trigger_jd": float(trigger), "trigger_candid": candid}


def _sha256(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _write_response(staging: Path, response: ProviderResponse) -> dict:
    extension = (
        "json" if "json" in response.content_type
        else "csv" if "csv" in response.content_type
        else "xml" if "votable" in response.content_type or "xml" in response.content_type
        else "fits" if "fits" in response.content_type
        else "bin"
    )
    relative = f"raw/{response.request_id}.{extension}"
    body_path = staging.joinpath(*PurePosixPath(relative).parts)
    body_path.parent.mkdir(parents=True, exist_ok=True)
    body_path.write_bytes(response.body)
    metadata_relative = f"raw/{response.request_id}.request.json"
    metadata = {
        "schema_version": "multiwavelength-provider-response-v2",
        "provider_id": response.provider_id,
        "request_id": response.request_id,
        "request": response.request,
        "status_code": response.status_code,
        "content_type": response.content_type,
        "body_file": relative,
        "body_sha256": _sha256(response.body),
        "started_at_utc": response.started_at_utc,
        "completed_at_utc": response.completed_at_utc,
        "attempt_count": response.attempts,
        "transient_error_codes": list(response.transient_error_codes),
        "response_headers": response.response_headers,
    }
    write_json(staging.joinpath(*PurePosixPath(metadata_relative).parts), metadata)
    return {**metadata, "metadata_file": metadata_relative}


_CANONICAL_UTC = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?Z$")


def _mast_cachebreaker(declared_request: dict) -> tuple[str, float]:
    form = declared_request.get("form")
    if not isinstance(form, dict) or set(form) != {"request"} or not isinstance(form["request"], str):
        raise MultiwavelengthValidationError("MAST request provenance is invalid")
    try:
        request_value = json.loads(form["request"])
    except json.JSONDecodeError as exc:
        raise MultiwavelengthValidationError("MAST request provenance is invalid") from exc
    cachebreaker = request_value.get("cachebreaker") if isinstance(request_value, dict) else None
    if not isinstance(cachebreaker, str) or len(cachebreaker) > 128 or not _CANONICAL_UTC.fullmatch(cachebreaker):
        raise MultiwavelengthValidationError("MAST request cache boundary is invalid")
    try:
        return cachebreaker, iso_to_mjd(cachebreaker)
    except (ValueError, OverflowError, OSError) as exc:
        raise MultiwavelengthValidationError("MAST request cache boundary is invalid") from exc


def _expected_provider_request(provider_id: str, target: dict, config: dict,
                               declared_request: dict) -> dict:
    coordinates = {"ra_deg": target["ra_deg"], "dec_deg": target["dec_deg"], "config": config}
    if provider_id == "SWIFT_LSXPS":
        return swift_lsxps_request_value(**coordinates)
    if provider_id == "IRSA_ALLWISE":
        return allwise_request_value(**coordinates)
    if provider_id == "MAST_CAOM":
        cachebreaker, _cache_mjd = _mast_cachebreaker(declared_request)
        return mast_galex_request_value(**coordinates, cachebreaker=cachebreaker)
    raise MultiwavelengthValidationError("unsupported provider response")


def _validate_response_registry_entry(staging: Path, entry: object, config: dict,
                                      target: dict, *, tool_started_mjd: float | None = None,
                                      expected_radio: dict | None = None) -> dict:
    if not isinstance(entry, dict):
        raise MultiwavelengthValidationError("multiwavelength provider response registry is invalid")
    expected_keys = {
        "schema_version", "provider_id", "request_id", "request", "status_code", "content_type",
        "body_file", "body_sha256", "started_at_utc", "completed_at_utc", "attempt_count",
        "transient_error_codes", "response_headers", "metadata_file",
    }
    if set(entry) != expected_keys or entry.get("schema_version") != "multiwavelength-provider-response-v2":
        raise MultiwavelengthValidationError("multiwavelength provider response registry is invalid")
    provider_id = entry.get("provider_id")
    contracts = {
        "SWIFT_LSXPS": ("swift_lsxps", "POST", "swift_lsxps_upper_limits"),
        "IRSA_ALLWISE": ("irsa_tap", "GET", "irsa_allwise_local_cone"),
        "MAST_CAOM": ("mast_caom", "POST", "mast_galex_coverage"),
    }
    request = entry.get("request")
    if not isinstance(request, dict) or set(request) != {"method", "url", "params", "json", "form"}:
        raise MultiwavelengthValidationError("multiwavelength provider response contract is invalid")
    contract = contracts.get(provider_id)
    if provider_id == "RADIO_LOCAL_RMS":
        if (
            not isinstance(expected_radio, dict)
            or set(expected_radio) != {"request_id", "request", "status_code", "response_headers", "content_types"}
            or entry.get("request_id") != expected_radio["request_id"]
            or canonical_json(request) != canonical_json(expected_radio["request"])
        ):
            raise MultiwavelengthValidationError("VLASS provider request differs from replay-derived provenance")
    else:
        if contract is None:
            raise MultiwavelengthValidationError("multiwavelength provider response contract is invalid")
        config_key, method, request_id = contract
        if (entry.get("request_id") != request_id
            or request.get("method") != method
            or request.get("url") != config["providers"][config_key]["endpoint"]):
            raise MultiwavelengthValidationError("multiwavelength provider request provenance is invalid")
        expected_request = _expected_provider_request(str(provider_id), target, config, request)
        if canonical_json(request) != canonical_json(expected_request):
            raise MultiwavelengthValidationError("multiwavelength provider request differs from the packet-bound target")
    status_code = entry.get("status_code")
    attempts = entry.get("attempt_count")
    transient_codes = entry.get("transient_error_codes")
    response_headers = entry.get("response_headers")
    content_type = entry.get("content_type")
    digest = entry.get("body_sha256")
    expected_status_ok = (
        status_code == expected_radio["status_code"]
        if provider_id == "RADIO_LOCAL_RMS" and expected_radio is not None
        else isinstance(status_code, int) and not isinstance(status_code, bool) and 200 <= status_code < 300
    )
    expected_headers_ok = (
        response_headers == expected_radio["response_headers"]
        if provider_id == "RADIO_LOCAL_RMS" and expected_radio is not None
        else response_headers == {}
    )
    expected_content_ok = (
        content_type in expected_radio["content_types"]
        if provider_id == "RADIO_LOCAL_RMS" and expected_radio is not None
        else isinstance(content_type, str) and len(content_type) <= 255
    )
    if (not expected_status_ok
        or not isinstance(attempts, int) or isinstance(attempts, bool) or attempts <= 0
        or not isinstance(transient_codes, list) or any(not isinstance(code, str) or not code for code in transient_codes)
        or not expected_content_ok
        or not expected_headers_ok
        or not isinstance(digest, str) or len(digest) != 64 or any(ch not in "0123456789abcdef" for ch in digest)):
        raise MultiwavelengthValidationError("multiwavelength provider response metadata is invalid")
    try:
        started = iso_to_mjd(str(entry.get("started_at_utc")))
        completed = iso_to_mjd(str(entry.get("completed_at_utc")))
    except (ValueError, OverflowError, OSError) as exc:
        raise MultiwavelengthValidationError("multiwavelength provider response timestamp is invalid") from exc
    if completed + 1e-12 < started:
        raise MultiwavelengthValidationError("multiwavelength provider response time order is invalid")
    if provider_id == "MAST_CAOM":
        _nonce, cache_mjd = _mast_cachebreaker(request)
        if (tool_started_mjd is None
                or cache_mjd + 1e-12 < tool_started_mjd
                or cache_mjd > started + 1e-12):
            raise MultiwavelengthValidationError("MAST request cache boundary falls outside the provider request")
    body_relative = _safe_relative(str(entry.get("body_file")))
    metadata_relative = _safe_relative(str(entry.get("metadata_file")))
    body_path = staging.joinpath(*PurePosixPath(body_relative).parts)
    metadata_path = staging.joinpath(*PurePosixPath(metadata_relative).parts)
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MultiwavelengthValidationError("multiwavelength provider metadata file is unreadable") from exc
    expected_metadata = {key: value for key, value in entry.items() if key != "metadata_file"}
    if canonical_json(metadata) != canonical_json(expected_metadata):
        raise MultiwavelengthValidationError("multiwavelength provider metadata file does not match registry")
    try:
        body = body_path.read_bytes()
    except OSError as exc:
        raise MultiwavelengthValidationError("multiwavelength raw provider response is unreadable") from exc
    if _sha256(body) != digest:
        raise MultiwavelengthValidationError("multiwavelength raw provider response hash mismatch")
    return entry


def _radio_expected(request_id: str, request: dict, status_code: int,
                    response_headers: dict[str, str], *content_types: str) -> dict:
    return {
        "request_id": request_id,
        "request": request,
        "status_code": status_code,
        "response_headers": response_headers,
        "content_types": set(content_types),
    }


def _rejected_redirect_headers(value: object) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {"rejected_location_sha256"}
        and isinstance(value["rejected_location_sha256"], str)
        and len(value["rejected_location_sha256"]) == 64
        and all(character in "0123456789abcdef" for character in value["rejected_location_sha256"])
    )


def _valid_storage_headers(value: object, *, dataset_id: str, subset: str,
                           config: dict) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {"location_sha256", "redirect_host", "dataset_id", "subset"}
        and isinstance(value["location_sha256"], str)
        and len(value["location_sha256"]) == 64
        and all(character in "0123456789abcdef" for character in value["location_sha256"])
        and value["redirect_host"] == config["providers"]["radio"]["storage_redirect_host"]
        and value["dataset_id"] == dataset_id
        and value["subset"] == subset
    )


def _validate_radio_response_entries(staging: Path, raw_entries: list[object], config: dict,
                                     target: dict, tool_started_mjd: float) -> list[dict]:
    entries: dict[str, dict] = {}
    for raw_entry in raw_entries:
        if not isinstance(raw_entry, dict) or raw_entry.get("provider_id") != "RADIO_LOCAL_RMS":
            raise MultiwavelengthValidationError("VLASS response registry contains an invalid provider")
        request_id = raw_entry.get("request_id")
        if not isinstance(request_id, str) or request_id in entries:
            raise MultiwavelengthValidationError("VLASS response registry identifier is invalid or duplicated")
        entries[request_id] = raw_entry
    query = entries.get("vlass_sia_query")
    if query is None:
        raise MultiwavelengthValidationError("VLASS discovery request is missing")
    query_headers = query.get("response_headers")
    valid_query_redirect = (
        isinstance(query_headers, dict)
        and set(query_headers) == {"location"}
        and isinstance(query_headers["location"], str)
        and vlass_sia_redirect_is_allowed(query_headers["location"], config)
    )
    if not valid_query_redirect and not _rejected_redirect_headers(query_headers):
        raise MultiwavelengthValidationError("VLASS discovery redirect provenance is invalid")
    sia_request = vlass_sia_request_value(
        ra_deg=target["ra_deg"], dec_deg=target["dec_deg"], config=config,
    )
    validated = [_validate_response_registry_entry(
        staging, query, config, target, tool_started_mjd=tool_started_mjd,
        expected_radio=_radio_expected(
            "vlass_sia_query", sia_request, 303, query_headers, "",
        ),
    )]
    result = entries.get("vlass_sia_result")
    if not valid_query_redirect:
        if len(entries) != 1:
            raise MultiwavelengthValidationError("VLASS responses continue after a rejected discovery redirect")
        return validated
    if result is None:
        if len(entries) != 1:
            raise MultiwavelengthValidationError("VLASS discovery chain is incomplete and inconsistent")
        return validated
    validated.append(_validate_response_registry_entry(
        staging, result, config, target, tool_started_mjd=tool_started_mjd,
        expected_radio=_radio_expected(
            "vlass_sia_result", sia_request, 200, {}, "application/x-votable+xml",
        ),
    ))
    result_body = staging.joinpath(*PurePosixPath(_safe_relative(str(result["body_file"]))).parts).read_bytes()
    try:
        observations, _limitations = selected_vlass_observations(
            result_body, target_ra=target["ra_deg"], target_dec=target["dec_deg"],
            trigger_mjd=target["trigger_mjd"], query_started_at_utc=query["started_at_utc"],
            config=config,
        )
    except ValueError:
        observations = []
    allowed_ids = {"vlass_sia_query", "vlass_sia_result"}
    for observation in observations:
        key = vlass_epoch_key(observation["publisher_id"])
        datalink_id = f"vlass_datalink_{key}"
        datalink = entries.get(datalink_id)
        allowed_ids.add(datalink_id)
        if datalink is None:
            continue
        datalink_request = vlass_datalink_request_value(
            publisher_id=observation["publisher_id"], config=config,
        )
        validated.append(_validate_response_registry_entry(
            staging, datalink, config, target, tool_started_mjd=tool_started_mjd,
            expected_radio=_radio_expected(
                datalink_id, datalink_request, 200, {}, "application/x-votable+xml",
            ),
        ))
        datalink_body = staging.joinpath(
            *PurePosixPath(_safe_relative(str(datalink["body_file"]))).parts
        ).read_bytes()
        try:
            descriptor = vlass_soda_descriptor(
                datalink_body, observation_id=observation["observation_id"], config=config,
            )
        except ValueError:
            continue
        soda_id = f"vlass_soda_{key}"
        data_id = f"vlass_data_{key}"
        cutout_id = f"vlass_cutout_{key}"
        allowed_ids.update({soda_id, data_id, cutout_id})
        soda = entries.get(soda_id)
        if soda is None:
            continue
        soda_request = vlass_soda_request_value(
            dataset_id=descriptor["dataset_id"], ra_deg=target["ra_deg"],
            dec_deg=target["dec_deg"], config=config,
        )
        soda_headers = soda.get("response_headers")
        valid_soda_redirect = (
            isinstance(soda_headers, dict)
            and set(soda_headers) == {"location"}
            and isinstance(soda_headers["location"], str)
            and vlass_cutout_redirect_is_allowed(
                soda_headers["location"], descriptor["dataset_id"], config,
            )
        )
        if not valid_soda_redirect and not _rejected_redirect_headers(soda_headers):
            raise MultiwavelengthValidationError("VLASS cutout redirect provenance is invalid")
        validated.append(_validate_response_registry_entry(
            staging, soda, config, target, tool_started_mjd=tool_started_mjd,
            expected_radio=_radio_expected(soda_id, soda_request, 303, soda_headers, ""),
        ))
        cutout = entries.get(cutout_id)
        if not valid_soda_redirect:
            if entries.get(data_id) is not None or entries.get(cutout_id) is not None:
                raise MultiwavelengthValidationError("VLASS cutout follows a rejected redirect")
            continue
        subset = vlass_soda_subset(soda_headers["location"], descriptor["dataset_id"], config)
        data_entry = entries.get(data_id)
        if data_entry is None:
            continue
        data_request = vlass_data_request_value(
            dataset_id=descriptor["dataset_id"], subset=subset, config=config,
        )
        data_headers = data_entry.get("response_headers")
        valid_data_redirect = _valid_storage_headers(
            data_headers, dataset_id=descriptor["dataset_id"], subset=subset, config=config,
        )
        if not valid_data_redirect and not _rejected_redirect_headers(data_headers):
            raise MultiwavelengthValidationError("VLASS storage redirect provenance is invalid")
        validated.append(_validate_response_registry_entry(
            staging, data_entry, config, target, tool_started_mjd=tool_started_mjd,
            expected_radio=_radio_expected(data_id, data_request, 303, data_headers, ""),
        ))
        cutout = entries.get(cutout_id)
        if not valid_data_redirect:
            if cutout is not None:
                raise MultiwavelengthValidationError("VLASS cutout follows a rejected storage redirect")
            continue
        if cutout is None:
            continue
        validated.append(_validate_response_registry_entry(
            staging, cutout, config, target, tool_started_mjd=tool_started_mjd,
            expected_radio=_radio_expected(
                cutout_id, data_request, 200, {}, "application/fits",
            ),
        ))
    if set(entries) - allowed_ids:
        raise MultiwavelengthValidationError("VLASS response registry contains an unexpected request")
    return validated


def _provider_failure(provider_id: str, domain: str, error: Exception) -> dict:
    code = error.code if isinstance(error, ProviderUnavailable) else type(error).__name__.upper()
    return {
        "provider_id": provider_id,
        "domain": domain,
        "state": "UNAVAILABLE",
        # Reaching this path means acquisition was attempted.  Disabled
        # providers are represented separately with request_count=0.
        "request_count": 1,
        "response_artifacts": [],
        "error_codes": [code],
        "limitation_codes": ["PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE"],
    }


def _acquire_provider(provider_id: str, *, target: dict, config: dict,
                      transport: HttpTransport,
                      cancelled: Callable[[], bool]) -> tuple[ProviderResponse, ...]:
    if provider_id == "SWIFT_LSXPS":
        return (swift_lsxps_request(ra_deg=target["ra_deg"], dec_deg=target["dec_deg"], config=config, transport=transport, cancelled=cancelled),)
    if provider_id == "IRSA_ALLWISE":
        return (allwise_request(ra_deg=target["ra_deg"], dec_deg=target["dec_deg"], config=config, transport=transport, cancelled=cancelled),)
    if provider_id == "MAST_CAOM":
        return (mast_galex_request(ra_deg=target["ra_deg"], dec_deg=target["dec_deg"], config=config, transport=transport, cancelled=cancelled),)
    if provider_id == "RADIO_LOCAL_RMS":
        return vlass_request(
            ra_deg=target["ra_deg"], dec_deg=target["dec_deg"],
            trigger_mjd=target["trigger_mjd"], config=config,
            transport=transport, cancelled=cancelled,
        )
    raise MultiwavelengthValidationError("unsupported provider")


def _normalize_response(entry: dict, body: bytes, *, target: dict, request: dict, config: dict) -> tuple[list[dict], list[str]]:
    expected_content_types = {
        "SWIFT_LSXPS": "application/json",
        "IRSA_ALLWISE": "text/csv",
        "MAST_CAOM": "application/json",
    }
    if entry.get("content_type") != expected_content_types.get(entry.get("provider_id")):
        raise ValueError("multiwavelength provider response content type is invalid")
    common = {
        "trigger_mjd": target["trigger_mjd"],
        "request": request,
        "query_started_at_utc": entry["started_at_utc"],
        "retrieved_at_utc": entry["completed_at_utc"],
        "raw_artifact_id": entry["body_file"],
        "raw_sha256": entry["body_sha256"],
    }
    if entry["provider_id"] == "SWIFT_LSXPS":
        return normalize_swift_lsxps(body, target_ra=target["ra_deg"], target_dec=target["dec_deg"], **common)
    if entry["provider_id"] == "IRSA_ALLWISE":
        provider = config["providers"]["irsa_tap"]
        return normalize_allwise(
            body, target_ra=target["ra_deg"], target_dec=target["dec_deg"],
            search_radius_arcsec=float(provider["allwise_local_density_radius_arcsec"]),
            match_radius_arcsec=float(provider["allwise_match_radius_arcsec"]),
            max_records=int(provider["maximum_rows"]), release_mjd=float(provider["allwise_release_mjd"]),
            **common,
        )
    if entry["provider_id"] == "MAST_CAOM":
        provider = config["providers"]["mast_caom"]
        return normalize_mast_galex(
            body, fallback_release_mjd=finite(provider.get("galex_fallback_release_mjd")), **common,
        )
    raise MultiwavelengthValidationError("unsupported provider response")


def _normalize_provider_responses(provider_id: str, entries: list[dict], bodies: dict[str, bytes],
                                  *, target: dict, request: dict,
                                  config: dict) -> tuple[list[dict], list[str]]:
    if provider_id != "RADIO_LOCAL_RMS":
        if len(entries) != 1:
            raise ValueError("provider must have exactly one response")
        entry = entries[0]
        return _normalize_response(
            entry, bodies[entry["body_file"]], target=target, request=request, config=config,
        )
    query = next((entry for entry in entries if entry["request_id"] == "vlass_sia_query"), None)
    result = next((entry for entry in entries if entry["request_id"] == "vlass_sia_result"), None)
    if query is None or result is None:
        raise ValueError("VLASS discovery chain did not return a result")
    observations, discovery_limitations = selected_vlass_observations(
        bodies[result["body_file"]], target_ra=target["ra_deg"], target_dec=target["dec_deg"],
        trigger_mjd=target["trigger_mjd"], query_started_at_utc=query["started_at_utc"],
        config=config,
    )
    return normalize_vlass(
        observations=observations, entries=entries, bodies=bodies,
        target_ra=target["ra_deg"], target_dec=target["dec_deg"],
        trigger_mjd=target["trigger_mjd"], request=request, config=config,
        discovery_limitations=discovery_limitations,
    )


def _canonical_records(records: list[dict]) -> list[dict]:
    by_id: dict[str, dict] = {}
    for record in records:
        record_id = record.get("record_id")
        if not isinstance(record_id, str) or not record_id:
            raise MultiwavelengthValidationError("multiwavelength record identifier is invalid")
        prior = by_id.get(record_id)
        if prior is None:
            by_id[record_id] = record
        elif canonical_json(prior) != canonical_json(record):
            raise MultiwavelengthValidationError("multiwavelength duplicate record identifier conflict")
    return list(by_id.values())


def _normalization_state(record_count: int, limitations: list[str]) -> str:
    if record_count > 0:
        return "PARTIAL" if limitations else "COMPLETE"
    return "INDETERMINATE" if limitations else "COMPLETE"


def _provider_normalization_state(provider_id: str, records: list[dict],
                                  limitations: list[str]) -> str:
    if provider_id == "RADIO_LOCAL_RMS" and (
        not records
        or all(record.get("measurement", {}).get("state") == "COVERAGE_ONLY" for record in records)
    ):
        return "INDETERMINATE"
    return _normalization_state(len(records), limitations)


def _provider_specs(request: dict, config: dict) -> dict[str, dict]:
    specs = {
        provider_id: {"domain": domain, "config_key": config_key,
                      "enabled": bool(config["providers"][config_key]["enabled"])}
        for domain, provider_id, config_key in PROVIDER_PLAN
        if domain in request["domains"]
    }
    return specs


def _not_configured_state(provider_id: str, spec: dict) -> dict:
    limitations = [f"{str(spec['config_key']).upper()}_PROVIDER_DISABLED"]
    return {
        "provider_id": provider_id, "domain": spec["domain"], "state": "NOT_CONFIGURED",
        "request_count": 0, "response_artifacts": [], "error_codes": [],
        "limitation_codes": limitations,
    }


def _validate_unavailable_state(value: object, provider_id: str, spec: dict) -> dict:
    if (
        not isinstance(value, dict)
        or set(value) != {
            "provider_id", "domain", "state", "request_count", "response_artifacts",
            "error_codes", "limitation_codes",
        }
        or value.get("provider_id") != provider_id
        or value.get("domain") != spec["domain"]
        or value.get("state") != "UNAVAILABLE"
        or value.get("request_count") != 1
        or value.get("response_artifacts") != []
        or not isinstance(value.get("error_codes"), list)
        or not value["error_codes"]
        or any(not isinstance(code, str) or not code for code in value["error_codes"])
        or value.get("limitation_codes") != ["PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE"]
    ):
        raise MultiwavelengthValidationError("provider without a response is not a bounded unavailable state")
    return value


def _domain_time_summaries(records: list[dict], requested_domains: list[str]) -> dict[str, dict]:
    summaries: dict[str, dict] = {}
    domains = {str(record.get("domain")) for record in records} | set(requested_domains)
    for domain in sorted(domains):
        subset = [record for record in records if record.get("domain") == domain]
        available = [record for record in subset if record.get("availability", {}).get("available_at_query") is True]
        timed = [record for record in available if finite(record.get("observation", {}).get("mid_mjd")) is not None]
        deltas = [float(record["observation"]["delta_t_mid_seconds"]) for record in timed
                  if finite(record.get("observation", {}).get("delta_t_mid_seconds")) is not None]
        before = [value for value in deltas if value < 0]
        after = [value for value in deltas if value > 0]
        releases = [float(record["availability"]["release_mjd"]) for record in available
                    if finite(record.get("availability", {}).get("release_mjd")) is not None]
        retrieval_delays = [
            float(record["availability"]["retrieval_mjd"] - record["availability"]["provider_query_started_mjd"]) * 86400.0
            for record in available
            if finite(record.get("availability", {}).get("retrieval_mjd")) is not None
            and finite(record.get("availability", {}).get("provider_query_started_mjd")) is not None
        ]
        summaries[domain] = {
            "record_count": len(subset),
            "available_record_count": len(available),
            "time_known_record_count": len(timed),
            "within_requested_window_count": sum(
                record.get("observation", {}).get("temporal_compatibility") == "WITHIN_REQUESTED_WINDOW"
                for record in available
            ),
            "static_context_record_count": sum(
                record.get("observation", {}).get("temporal_compatibility") == "STATIC_CONTEXT_ONLY"
                for record in available
            ),
            "nearest_observation_delta_seconds": min(deltas, key=abs) if deltas else None,
            "latest_before_trigger_delta_seconds": max(before) if before else None,
            "earliest_after_trigger_delta_seconds": min(after) if after else None,
            "oldest_observation_mjd": min((float(record["observation"]["mid_mjd"]) for record in timed), default=None),
            "newest_observation_mjd": max((float(record["observation"]["mid_mjd"]) for record in timed), default=None),
            "release_time_known_count": len(releases),
            "latest_release_mjd": max(releases) if releases else None,
            "provider_round_trip_seconds_min": min(retrieval_delays) if retrieval_delays else None,
            "provider_round_trip_seconds_max": max(retrieval_delays) if retrieval_delays else None,
        }
    return summaries


def _summarize(records: list[dict], providers: list[dict], requested_domains: list[str]) -> dict:
    domain_counts: dict[str, dict[str, int]] = {
        domain: {"records": 0, "detections": 0, "upper_limits": 0, "coverage_only": 0}
        for domain in requested_domains
    }
    for record in records:
        domain = record["domain"]
        state = record.get("measurement", {}).get("state") if isinstance(record.get("measurement"), dict) else "UNKNOWN"
        domain_counts.setdefault(domain, {"records": 0, "detections": 0, "upper_limits": 0, "coverage_only": 0})
        domain_counts[domain]["records"] += 1
        if state == "DETECTION":
            domain_counts[domain]["detections"] += 1
        elif state == "UPPER_LIMIT":
            domain_counts[domain]["upper_limits"] += 1
        elif state == "COVERAGE_ONLY":
            domain_counts[domain]["coverage_only"] += 1
    return {
        "provider_states": {item["provider_id"]: item["state"] for item in providers},
        "domain_counts": domain_counts,
        "domain_time_summaries": _domain_time_summaries(records, requested_domains),
        "representative_record_ids": representative_records(records),
        "limitation_codes": sorted({code for item in providers for code in item.get("limitation_codes", [])}),
    }


def _build_investigation(*, packet: dict, binding: dict, binding_sha256: str, target: dict,
                         request: dict, config: dict, staging: Path,
                         cancelled: Callable[[], bool]) -> dict:
    started = utc_now()
    configuration_path = staging / "configuration.json"
    write_json(configuration_path, config)
    transport_config = config["transport"]
    transport = HttpTransport(
        timeout_seconds=float(transport_config["request_timeout_seconds"]),
        maximum_bytes=int(transport_config["maximum_response_bytes"]),
        retry_liveness_seconds=float(transport_config["retry_liveness_seconds"]),
        retry_initial_seconds=float(transport_config["retry_initial_milliseconds"]) / 1000.0,
        retry_maximum_seconds=float(transport_config["retry_maximum_milliseconds"]) / 1000.0,
    )
    requested_providers: list[tuple[str, str]] = []
    disabled_providers: list[tuple[str, str, str]] = []
    for domain, provider_id, config_key in PROVIDER_PLAN:
        if domain not in request["domains"]:
            continue
        if config["providers"][config_key]["enabled"]:
            requested_providers.append((provider_id, domain))
        else:
            disabled_providers.append((provider_id, domain, config_key))

    response_entries: list[dict] = []
    provider_states: list[dict] = [
        {
            "provider_id": provider_id, "domain": domain, "state": "NOT_CONFIGURED",
            "request_count": 0, "response_artifacts": [], "error_codes": [],
            "limitation_codes": [f"{config_key.upper()}_PROVIDER_DISABLED"],
        }
        for provider_id, domain, config_key in disabled_providers
    ]
    records: list[dict] = []
    with ThreadPoolExecutor(max_workers=max(1, len(requested_providers))) as pool:
        futures = {
            pool.submit(_acquire_provider, provider_id, target=target, config=config, transport=transport, cancelled=cancelled): (provider_id, domain)
            for provider_id, domain in requested_providers
        }
        for future in as_completed(futures):
            provider_id, domain = futures[future]
            try:
                responses = future.result()
                entries = [_write_response(staging, response) for response in responses]
                response_entries.extend(entries)
                bodies = {entry["body_file"]: response.body for entry, response in zip(entries, responses, strict=True)}
                try:
                    normalized, provider_limitations = _normalize_provider_responses(
                        provider_id, entries, bodies, target=target, request=request, config=config,
                    )
                    records.extend(normalized)
                    state = _provider_normalization_state(provider_id, normalized, provider_limitations)
                    provider_states.append({
                        "provider_id": provider_id, "domain": domain, "state": state,
                        "request_count": len(entries),
                        "response_artifacts": sorted(entry["body_file"] for entry in entries),
                        "error_codes": [], "limitation_codes": provider_limitations,
                    })
                except Exception as exc:
                    provider_states.append({
                        "provider_id": provider_id, "domain": domain, "state": "INDETERMINATE",
                        "request_count": len(entries),
                        "response_artifacts": sorted(entry["body_file"] for entry in entries),
                        "error_codes": [f"NORMALIZATION_{type(exc).__name__.upper()}"],
                        "limitation_codes": ["RAW_PROVIDER_RESPONSE_SAVED_BUT_NORMALIZATION_FAILED"],
                    })
            except InterruptedError:
                raise
            except Exception as exc:
                provider_states.append(_provider_failure(provider_id, domain, exc))

    records = _canonical_records(records)
    records.sort(key=lambda item: (
        item["domain"], item["facility"], item["observation"].get("mid_mjd") is None,
        item["observation"].get("mid_mjd") or 0.0, item["record_id"],
    ))
    provider_states.sort(key=lambda item: item["provider_id"])
    registry = {
        "schema_version": REGISTRY_VERSION,
        "responses": sorted(response_entries, key=lambda item: (item["provider_id"], item["request_id"])),
        "provider_states": provider_states,
    }
    write_json(staging / "provider_registry.json", registry)
    investigation = {
        "schema_version": SCHEMA_VERSION,
        "normalizer_version": NORMALIZER_VERSION,
        "packet_id": packet["packet_id"],
        "decision_attempt_id": binding["decision_attempt_id"],
        "decision_binding_sha256": binding_sha256,
        "configuration_sha256": sha256_file(configuration_path),
        "request": request,
        "target": target,
        "knowledge_boundary": {
            "mode": "LIVE_CURRENT",
            "base_packet_cutoff_jd": target["trigger_jd"],
            "decision_attempt_created_at_utc": binding["created_at_utc"],
            "tool_query_started_at_utc": started,
            "tool_query_completed_at_utc": utc_now(),
            "rule": "BASE_PACKET_OBSERVATION_RELEASE_QUERY_AND_RETRIEVAL_TIMES_ARE_DISTINCT",
        },
        "providers": provider_states,
        "records": records,
        "summary": _summarize(records, provider_states, request["domains"]),
    }
    _schema_validate(investigation)
    write_json(staging / "investigation.json", investigation)
    return investigation


def _write_sha256sums(staging: Path) -> None:
    lines = []
    for path in sorted(staging.rglob("*")):
        if path.is_file() and path.name != "SHA256SUMS":
            lines.append(f"{sha256_file(path)}  {path.relative_to(staging).as_posix()}")
    (staging / "SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _verify_sha256sums(staging: Path) -> None:
    try:
        lines = (staging / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        raise MultiwavelengthValidationError("multiwavelength SHA256SUMS is missing") from exc
    expected_paths: set[str] = set()
    for line in lines:
        if len(line) < 67 or line[64:66] != "  ":
            raise MultiwavelengthValidationError("multiwavelength SHA256SUMS is malformed")
        digest, relative = line[:64], _safe_relative(line[66:])
        if relative in expected_paths or not all(ch in "0123456789abcdef" for ch in digest):
            raise MultiwavelengthValidationError("multiwavelength SHA256SUMS is invalid")
        expected_paths.add(relative)
        path = staging.joinpath(*PurePosixPath(relative).parts)
        if not path.is_file() or sha256_file(path) != digest:
            raise MultiwavelengthValidationError("multiwavelength artifact hash mismatch")
    actual = {
        path.relative_to(staging).as_posix() for path in staging.rglob("*")
        if path.is_file() and path.name != "SHA256SUMS"
    }
    if actual != expected_paths:
        raise MultiwavelengthValidationError("multiwavelength artifact file set mismatch")


def _existing_regular_artifact(path: Path) -> bool:
    try:
        status = path.lstat()
    except FileNotFoundError:
        return False
    if path.is_symlink() or not path.is_file():
        raise MultiwavelengthValidationError("multiwavelength artifact path is not a regular file")
    if status.st_size <= 0:
        raise MultiwavelengthValidationError("multiwavelength artifact is empty")
    return True


def _fsync_file(path: Path) -> None:
    # Windows requires a writable descriptor for FlushFileBuffers/os.fsync.
    with path.open("rb+") as handle:
        os.fsync(handle.fileno())


def _fsync_directory(path: Path) -> None:
    if os.name == "nt":
        return
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    descriptor = os.open(path, flags)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _zip_directory(staging: Path, destination: Path) -> None:
    """Publish an immutable deterministic ZIP without replacing an existing artifact."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{destination.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp")
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for source in sorted(path for path in staging.rglob("*") if path.is_file()):
                relative = source.relative_to(staging).as_posix()
                info = zipfile.ZipInfo(relative, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                archive.writestr(info, source.read_bytes())
        _fsync_file(temporary)
        # A hard-link is an atomic no-replace publication on the same volume.
        # It prevents a concurrent or recovered computation from rewriting
        # previously committed scientific evidence.
        try:
            os.link(temporary, destination)
            _fsync_directory(destination.parent)
        except FileExistsError as exc:
            raise MultiwavelengthValidationError("multiwavelength artifact immutable conflict") from exc
        except OSError as exc:
            raise MultiwavelengthValidationError("multiwavelength immutable publication failed") from exc
    finally:
        temporary.unlink(missing_ok=True)


def build_multiwavelength_investigation(packet_path: Path, decision_binding_path: Path, output_dir: Path,
                                        *, domains: list[str],
                                        window_before_days: float, window_after_days: float,
                                        cancelled: Callable[[], bool] = lambda: False) -> dict:
    config = _config()
    request = validate_request(domains, window_before_days, window_after_days)
    binding, binding_sha256 = _parse_binding(decision_binding_path)
    _assert_binding_files(binding)
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="astragents-multiwave-packet-") as packet_temp, tempfile.TemporaryDirectory(prefix="astragents-multiwave-artifact-") as artifact_temp:
        packet_root = Path(packet_temp)
        staging = Path(artifact_temp)
        packet, association_index, packet_sha256 = _load_packet(packet_path, packet_root)
        target = _target(packet, association_index, binding, packet_sha256)
        artifact_file = f"multiwavelength-investigation-{packet['packet_id']}-{binding['decision_attempt_id']}-{sha256_bytes(canonical_json(request))[:12]}.zip"
        destination = output_dir / artifact_file
        if _existing_regular_artifact(destination):
            # Recovery is provider-free.  The existing artifact must pass the
            # independent replay verifier and must describe the same canonical
            # computation request before it can be reused.
            verified = verify_multiwavelength_investigation(destination, packet_path, decision_binding_path)
            if canonical_json(verified["model_payload"]["request"]) != canonical_json(request):
                raise MultiwavelengthValidationError("existing multiwavelength artifact request mismatch")
            return {
                "schema_version": BUILD_RESULT_VERSION,
                "decision_attempt_id": binding["decision_attempt_id"],
                "base_packet_id": binding["packet_id"],
                "artifact_file": artifact_file,
                "artifact_sha256": verified["artifact_sha256"],
                "record_count": verified["record_count"],
                "provider_states": verified["provider_states"],
                "model_payload": verified["model_payload"],
            }
        investigation = _build_investigation(
            packet=packet, binding=binding, binding_sha256=binding_sha256,
            target=target, request=request, config=config, staging=staging, cancelled=cancelled,
        )
        _write_sha256sums(staging)
        _zip_directory(staging, destination)
    return {
        "schema_version": BUILD_RESULT_VERSION,
        "decision_attempt_id": binding["decision_attempt_id"],
        "base_packet_id": binding["packet_id"],
        "artifact_file": artifact_file,
        "artifact_sha256": sha256_file(destination),
        "record_count": len(investigation["records"]),
        "provider_states": investigation["summary"]["provider_states"],
        "model_payload": build_model_payload(investigation),
    }


def _replay(staging: Path, *, packet: dict, binding: dict, binding_sha256: str,
            target: dict, trusted_config: dict) -> dict:
    try:
        investigation = json.loads((staging / "investigation.json").read_text(encoding="utf-8"))
        registry = json.loads((staging / "provider_registry.json").read_text(encoding="utf-8"))
        embedded_config = _validate_config_value(
            json.loads((staging / "configuration.json").read_text(encoding="utf-8"))
        )
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MultiwavelengthValidationError("multiwavelength artifact is unreadable") from exc
    if canonical_json(embedded_config) != canonical_json(trusted_config):
        raise MultiwavelengthValidationError("embedded multiwavelength policy differs from the installed policy")
    config = trusted_config
    _schema_validate(investigation)
    if (
        investigation.get("packet_id") != packet.get("packet_id")
        or investigation.get("decision_attempt_id") != binding.get("decision_attempt_id")
        or investigation.get("decision_binding_sha256") != binding_sha256
        or investigation.get("configuration_sha256") != sha256_file(staging / "configuration.json")
        or investigation.get("target") != target
        or not isinstance(registry, dict)
        or registry.get("schema_version") != REGISTRY_VERSION
        or canonical_json(registry.get("provider_states")) != canonical_json(investigation.get("providers"))
    ):
        raise MultiwavelengthValidationError("multiwavelength artifact binding is invalid")
    request = validate_request(
        investigation["request"]["domains"],
        investigation["request"]["window_before_days"], investigation["request"]["window_after_days"],
    )
    knowledge = investigation.get("knowledge_boundary")
    if not isinstance(knowledge, dict):
        raise MultiwavelengthValidationError("multiwavelength knowledge boundary is invalid")
    try:
        binding_created = iso_to_mjd(str(binding["created_at_utc"]))
        tool_started = iso_to_mjd(str(knowledge["tool_query_started_at_utc"]))
        tool_completed = iso_to_mjd(str(knowledge["tool_query_completed_at_utc"]))
    except (KeyError, ValueError, OverflowError, OSError) as exc:
        raise MultiwavelengthValidationError("multiwavelength knowledge-boundary timestamp is invalid") from exc
    if (
        knowledge.get("mode") != "LIVE_CURRENT"
        or knowledge.get("decision_attempt_created_at_utc") != binding["created_at_utc"]
        or knowledge.get("rule") != "BASE_PACKET_OBSERVATION_RELEASE_QUERY_AND_RETRIEVAL_TIMES_ARE_DISTINCT"
        or not isinstance(knowledge.get("base_packet_cutoff_jd"), (int, float))
        or isinstance(knowledge.get("base_packet_cutoff_jd"), bool)
        or abs(float(knowledge["base_packet_cutoff_jd"]) - float(target["trigger_jd"])) > 1e-9
        or not binding_created <= tool_started <= tool_completed
    ):
        raise MultiwavelengthValidationError("multiwavelength knowledge boundary is invalid")
    records: list[dict] = []
    provider_states = registry.get("provider_states")
    if not isinstance(provider_states, list):
        raise MultiwavelengthValidationError("multiwavelength provider registry is invalid")
    response_entries = registry.get("responses")
    if not isinstance(response_entries, list):
        raise MultiwavelengthValidationError("multiwavelength provider response registry is invalid")
    declared_states: dict[str, dict] = {}
    for raw_state in provider_states:
        if not isinstance(raw_state, dict) or not isinstance(raw_state.get("provider_id"), str):
            raise MultiwavelengthValidationError("multiwavelength provider state is invalid")
        provider_id = raw_state["provider_id"]
        if provider_id in declared_states:
            raise MultiwavelengthValidationError("multiwavelength provider state is duplicated")
        declared_states[provider_id] = raw_state
    specs = _provider_specs(request, config)
    if set(declared_states) != set(specs):
        raise MultiwavelengthValidationError("multiwavelength provider state set differs from the request")
    derived_states: dict[str, dict] = {}
    grouped_entries: dict[str, list[object]] = {}
    for raw_entry in response_entries:
        if not isinstance(raw_entry, dict) or not isinstance(raw_entry.get("provider_id"), str):
            raise MultiwavelengthValidationError("multiwavelength provider response registry is invalid")
        grouped_entries.setdefault(raw_entry["provider_id"], []).append(raw_entry)
    for provider_id, raw_provider_entries in grouped_entries.items():
        spec = specs.get(provider_id)
        if spec is None or not spec["enabled"]:
            raise MultiwavelengthValidationError("provider response is outside the requested enabled policy")
        if provider_id == "RADIO_LOCAL_RMS":
            entries = _validate_radio_response_entries(
                staging, raw_provider_entries, config, target, tool_started,
            )
        else:
            if len(raw_provider_entries) != 1:
                raise MultiwavelengthValidationError("multiwavelength provider response is duplicated")
            entries = [_validate_response_registry_entry(
                staging, raw_provider_entries[0], config, target,
                tool_started_mjd=tool_started,
            )]
        bodies: dict[str, bytes] = {}
        for entry in entries:
            try:
                response_started = iso_to_mjd(str(entry["started_at_utc"]))
                response_completed = iso_to_mjd(str(entry["completed_at_utc"]))
            except (ValueError, OverflowError, OSError) as exc:
                raise MultiwavelengthValidationError("provider response timestamp is invalid") from exc
            if not tool_started <= response_started <= response_completed <= tool_completed:
                raise MultiwavelengthValidationError("provider response falls outside the tool knowledge boundary")
            relative = _safe_relative(str(entry["body_file"]))
            bodies[entry["body_file"]] = staging.joinpath(*PurePosixPath(relative).parts).read_bytes()
        try:
            normalized, limitations = _normalize_provider_responses(
                provider_id, entries, bodies, target=target, request=request, config=config,
            )
            records.extend(normalized)
            derived_states[provider_id] = {
                "provider_id": provider_id, "domain": spec["domain"],
                "state": _provider_normalization_state(provider_id, normalized, limitations),
                "request_count": len(entries),
                "response_artifacts": sorted(entry["body_file"] for entry in entries),
                "error_codes": [], "limitation_codes": limitations,
            }
        except Exception as exc:
            derived_states[provider_id] = {
                "provider_id": provider_id, "domain": spec["domain"], "state": "INDETERMINATE",
                "request_count": len(entries),
                "response_artifacts": sorted(entry["body_file"] for entry in entries),
                "error_codes": [f"NORMALIZATION_{type(exc).__name__.upper()}"],
                "limitation_codes": ["RAW_PROVIDER_RESPONSE_SAVED_BUT_NORMALIZATION_FAILED"],
            }
    for provider_id, spec in specs.items():
        if provider_id in derived_states:
            continue
        if not spec["enabled"]:
            derived_states[provider_id] = _not_configured_state(provider_id, spec)
        else:
            derived_states[provider_id] = _validate_unavailable_state(
                declared_states[provider_id], provider_id, spec,
            )
    expected_states = [derived_states[key] for key in sorted(derived_states)]
    declared_ordered = [declared_states[key] for key in sorted(declared_states)]
    if canonical_json(expected_states) != canonical_json(declared_ordered):
        raise MultiwavelengthValidationError("multiwavelength provider states do not replay")
    records = _canonical_records(records)
    records.sort(key=lambda item: (
        item["domain"], item["facility"], item["observation"].get("mid_mjd") is None,
        item["observation"].get("mid_mjd") or 0.0, item["record_id"],
    ))
    if canonical_json(records) != canonical_json(investigation["records"]):
        raise MultiwavelengthValidationError("multiwavelength normalized records do not replay")
    replay_summary = _summarize(records, expected_states, request["domains"])
    # Provider-level limitations are included by _summarize; compare the semantically
    # decisive fields separately to avoid counting an existing aggregate twice.
    for key in (
        "provider_states", "domain_counts", "domain_time_summaries",
        "representative_record_ids", "limitation_codes",
    ):
        if canonical_json(replay_summary[key]) != canonical_json(investigation["summary"][key]):
            raise MultiwavelengthValidationError("multiwavelength summary does not replay")
    return investigation


def verify_multiwavelength_investigation(artifact_path: Path, packet_path: Path, decision_binding_path: Path) -> dict:
    config = _config()
    binding, binding_sha256 = _parse_binding(decision_binding_path)
    _assert_binding_files(binding)
    with tempfile.TemporaryDirectory(prefix="astragents-multiwave-verify-") as artifact_temp, tempfile.TemporaryDirectory(prefix="astragents-multiwave-packet-") as packet_temp:
        staging = Path(artifact_temp)
        _extract_zip_safe(
            artifact_path, staging,
            max_entries=int(config["artifact"]["maximum_entries"]),
            max_bytes=int(config["artifact"]["maximum_uncompressed_bytes"]),
        )
        _verify_sha256sums(staging)
        packet, association_index, packet_sha256 = _load_packet(packet_path, Path(packet_temp))
        target = _target(packet, association_index, binding, packet_sha256)
        investigation = _replay(
            staging, packet=packet, binding=binding, binding_sha256=binding_sha256,
            target=target, trusted_config=config,
        )
    return {
        "schema_version": VERIFY_RESULT_VERSION,
        "verifier_version": VERIFIER_VERSION,
        "status": "PASS",
        "decision_attempt_id": binding["decision_attempt_id"],
        "base_packet_id": binding["packet_id"],
        "artifact_sha256": sha256_file(artifact_path),
        "record_count": len(investigation["records"]),
        "provider_states": investigation["summary"]["provider_states"],
        "model_payload": build_model_payload(investigation),
    }
