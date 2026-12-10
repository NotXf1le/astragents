from __future__ import annotations

import json
import math
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlsplit

import httpx

from ...util import canonical_json, sha256_bytes
from ...resources import resource_path


SSO_REPORT_SCHEMA_VERSION = "sso-matcher-report-v1"
CURRENT_MATCHER_VERSION = "sso-multiepoch-spherical-residual-v4-independent-confirmation"
CURRENT_QUERY_STRATEGY_VERSION = "sso-trigger-first-evidence-stability-v2"
CURRENT_PARSER_VERSION = "skybot-votable-strict-v4"
CURRENT_NORMALIZED_RESPONSE_VERSION = "skybot-normalized-response-v2"
_PINNED_ORIGIN = "https://ssp.imcce.fr"
_PINNED_CONE_PATH = "/webservices/skybot/api/conesearch.php"
_PINNED_STATUS_PATH = "/webservices/skybot/api/status.php"


def _contract() -> dict:
    path = resource_path("config", "sso_provider_contract.json")
    value = json.loads(path.read_text(encoding="utf-8"))
    expected_cone_params = {
        "-mime": "votable", "-output": "basic", "-observer": "I41",
        "-filter": "0", "-objFilter": "111", "-refsys": "EQJ2000", "-from": "Astragents",
    }
    expected_status_params = {"-mime": "json", "-project": "sbot2", "-from": "Astragents"}
    expected_fields = {
        "num": None, "name": None, "ra": "h:m:s", "de": "d:m:s", "class": None,
        "magv": None, "errpos": "arcsec", "angdist": "arcsec",
        "dracosdec": "arcsec/h", "ddec": "arcsec/h", "dgeo": "AU", "dhelio": "AU",
        "_raj2000": "deg", "_decj2000": "deg", "externallink": None,
    }
    fields = value.get("votable_basic_fields")
    field_units = {
        item.get("id"): item.get("unit")
        for item in fields if isinstance(item, dict)
    } if isinstance(fields, list) else {}
    field_datatypes = {
        item.get("id"): item.get("datatypes")
        for item in fields if isinstance(item, dict)
    } if isinstance(fields, list) else {}
    expected_datatypes = {
        **{key: ["char", "unicodeChar"] for key in ("name", "ra", "de", "class", "externallink")},
        "num": ["char", "unicodeChar", "int", "long"],
        **{key: ["float", "double"] for key in (
            "magv", "errpos", "angdist", "dracosdec", "ddec", "dgeo", "dhelio", "_raj2000", "_decj2000",
        )},
    }
    sources = value.get("sources")
    fixtures = value.get("sanitized_fixtures")
    if (
        value.get("schema_version") != "sso-provider-contract-v3"
        or value.get("provider") != "IMCCE_SKYBOT"
        or value.get("provider_contract_version") != "skybot-http-contract-2026-07-21-empty-v2"
        or value.get("origin") != _PINNED_ORIGIN
        or value.get("cone", {}).get("path") != _PINNED_CONE_PATH
        or value.get("cone", {}).get("method") != "GET"
        or value.get("cone", {}).get("params") != expected_cone_params
        or value.get("cone", {}).get("http_204") != "complete_empty_result"
        or value.get("cone", {}).get("http_200_empty_votable") != {
            "signature_version": "skybot-http-200-empty-votable-v2",
            "evidence_kind": "captured_official_provider_artifact",
            "captured_at_utc": "2026-07-21T11:47:34.229659Z",
            "raw_response_sha256": "a1fab084437f42418668136e75fd93f0dfe1d98366b7824c96f03a5dc05203d4",
            "outer_query_status": "OK",
            "resource_name": "Skybot.ConeSearch",
            "result_query_status": "ERROR",
            "message_prefix": "No solar system object was found in the requested FOV: RA(deg,hms) DEC(deg,dms): ",
            "table_id": "SkybotConeSearch_results",
            "table_name": "SkybotConeSearch",
            "declared_rows": 0,
            "field_count": 0,
            "actual_rows": 0,
            "request_binding_version": "skybot-empty-request-binding-v1",
            "request_target_info_id": "reqTarget",
            "request_target_info_name": "-c",
            "request_epoch_info_id": "reqEpoch",
            "request_epoch_info_name": "Epoch",
            "message_coordinate_max_ulps": 4,
            "message_epoch_fraction_digits": 2,
        }
        or value.get("cone", {}).get("epoch_jd_min") != 2411320.0
        or value.get("cone", {}).get("epoch_jd_max") != 2473540.0
        or value.get("status", {}).get("path") != _PINNED_STATUS_PATH
        or value.get("status", {}).get("method") != "GET"
        or value.get("status", {}).get("params") != expected_status_params
        or value.get("status", {}).get("content_type") != "application/json"
        or value.get("status", {}).get("envelope") != "one_element_array"
        or value.get("status", {}).get("required_fields") != {
            "Status": "string", "Date_start": "julian_day_number", "Date_end": "julian_day_number",
            "obj_aster": "nonnegative_integer", "obj_planet": "nonnegative_integer",
            "obj_satel": "nonnegative_integer", "obj_comet": "nonnegative_integer",
            "Last_update": "iso_datetime",
        }
        or value.get("status", {}).get("allowed_states") != [
            "ok", "update in progress", "check in progress", "unavailable",
        ]
        or value.get("observer", {}).get("code") != "I41"
        or value.get("ztf_time") != {
            "time_scale": "UTC", "jd_field": "candidate.jd", "jd_semantics": "exposure_start",
            "exposure_field": "candidate.exptime", "midpoint_formula": "jd + exptime / 2 / 86400",
            "source_version": "ztf-candidate-4.02-plus-irsa-utc-v1",
        }
        or field_units != expected_fields or field_datatypes != expected_datatypes
        or len(fields or []) != len(expected_fields)
        or not isinstance(sources, list) or len(sources) != 6
        or any(
            not isinstance(item, dict)
            or not isinstance(item.get("url"), str) or not item["url"].startswith("https://")
            or not isinstance(item.get("source_sha256"), str)
            or not len(item["source_sha256"]) == 64
            or any(character not in "0123456789abcdef" for character in item["source_sha256"])
            for item in sources or []
        )
        or not isinstance(fixtures, list) or len(fixtures) != 3
        or any(
            not isinstance(item, dict) or set(item) != {"path", "sha256"}
            or not isinstance(item["path"], str) or not item["path"].startswith("examples/skybot_")
            or not isinstance(item["sha256"], str) or len(item["sha256"]) != 64
            for item in fixtures or []
        )
        or value.get("coordinate_crosschecks") != {
            "display_coordinate_max_residual_arcsec": 15.5,
            "provider_distance_max_residual_arcsec": 1.0,
        }
        or value.get("value_normalization") != {
            "unnumbered_object_number_sentinels": ["", "-"],
            "dash_sentinel_evidence_kind": "captured_official_provider_artifacts",
            "dash_sentinel_raw_response_sha256": [
                "c7ea1d29ed3c9e02272fa175c11e8de852bf6aed1ebbfc1a01e6951d5dbdff74",
                "ab90950c8ac92e4a75954314e2edb5cab46d1588627fcc1f9f315a6b21c0762c",
                "2cd87f8f04087acf87e189ed1a08b5dc3b2d0a4c783c402cac25ee9cc6d2a200",
                "52ac93617f1bff79f34a2497d2acb492f4d4f2d27268765da1d5d15242cf6d29",
                "3a255263cb0a551870c4f7895fa13e7854171ed72b88e7c26d4f5106a9c6c89b",
                "e03dd021d934fb665e78e83938cefc275a3b90a61b269a236917a5cae9e48e88",
            ],
        }
        or value.get("miriade") != {"implemented": False, "semantics_must_not_be_mixed": True}
    ):
        raise RuntimeError("SSO provider contract is invalid")
    return value


def _config() -> dict:
    path = resource_path("config", "sso_matcher.json")
    value = json.loads(path.read_text(encoding="utf-8"))
    contract = _contract()
    if (
        value.get("schema_version") != "sso-matcher-policy-v2"
        or value.get("activation_state") != "scientist_tool_only"
        or value.get("observer_code") != "I41"
        or value.get("provider_contract_version") != contract["provider_contract_version"]
        or value.get("adapter_version") != "skybot-fixed-host-v2"
        or value.get("parser_version") != CURRENT_PARSER_VERSION
        or value.get("matcher_version") != CURRENT_MATCHER_VERSION
        or value.get("coordinate_mapping_version") != "ztf-j2000-to-skybot-eqj2000-v1"
        or value.get("uncertainty_policy_version") != "sso-matcher-uncertainty-v1-uncalibrated"
        or value.get("threshold_policy_version") != "sso-matcher-thresholds-v2-uncalibrated"
        or value.get("calibration_state") != "UNCALIBRATED"
    ):
        raise RuntimeError("SSO matcher policy is invalid")
    bounds = value.get("bounds")
    expected_bounds = {
        "timeout_seconds", "retry_liveness_seconds", "retry_initial_backoff_milliseconds",
        "retry_max_backoff_milliseconds",
        "minimum_request_interval_milliseconds", "max_response_bytes",
        "max_status_response_bytes", "max_fields", "max_rows_per_cone",
        "max_string_characters", "max_query_radius_arcsec",
        "max_candidates_total", "max_artifact_bytes", "max_artifact_entries",
    }
    if (
        not isinstance(bounds, dict) or set(bounds) != expected_bounds
        or any(isinstance(item, bool) or not isinstance(item, (int, float)) or not math.isfinite(float(item)) for item in bounds.values())
        or float(bounds["timeout_seconds"]) <= 0
        or float(bounds["retry_liveness_seconds"]) <= 0
        or any(float(bounds[key]) < 0 for key in (
            "retry_initial_backoff_milliseconds", "retry_max_backoff_milliseconds",
            "minimum_request_interval_milliseconds",
        ))
        or float(bounds["retry_max_backoff_milliseconds"]) < float(bounds["retry_initial_backoff_milliseconds"])
        or any(
            not isinstance(bounds[key], int) or bounds[key] <= 0
            for key in expected_bounds - {
                "timeout_seconds", "retry_liveness_seconds",
                "retry_initial_backoff_milliseconds", "retry_max_backoff_milliseconds",
                "minimum_request_interval_milliseconds", "max_query_radius_arcsec",
            }
        )
        or float(bounds["max_query_radius_arcsec"]) <= 0
    ):
        raise RuntimeError("SSO matcher bounds are invalid")
    if value.get("search_zone") != {
        "base_compatibility_arcsec": 2.0,
        "default_candidate_uncertainty_arcsec": 0.5,
        "maximum_eligible_provider_uncertainty_arcsec": 120.0,
        "time_uncertainty_seconds": 0.0,
        "maximum_rate_arcsec_per_hour": 36000.0,
    } or value.get("query_strategy") != {
        "version": CURRENT_QUERY_STRATEGY_VERSION,
        "provider_status_mode": "suppressed_positive_only",
    }:
        raise RuntimeError("SSO uncalibrated matcher thresholds are invalid")
    cone = contract["cone"]
    return {
        **value,
        "origin": contract["origin"],
        "cone_path": cone["path"],
        "status_path": contract["status"]["path"],
        "query": {
            "mime": cone["params"]["-mime"],
            "output": cone["params"]["-output"],
            "filter": cone["params"]["-filter"],
            "object_filter": cone["params"]["-objFilter"],
            "reference_system": cone["params"]["-refsys"],
            "client_name": cone["params"]["-from"],
        },
        "status_params": contract["status"]["params"],
        "allowed_content_types": cone["allowed_content_types"],
        "epoch_jd_min": cone["epoch_jd_min"],
        "epoch_jd_max": cone["epoch_jd_max"],
    }


def _decimal(value: float, places: int = 12) -> str:
    text = f"{float(value):.{places}f}".rstrip("0").rstrip(".")
    return "0" if text in {"-0", ""} else text


def _finite(value: Any, *, name: str, minimum: float | None = None, maximum: float | None = None) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} is not numeric") from exc
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    if minimum is not None and result < minimum:
        raise ValueError(f"{name} is below its allowed range")
    if maximum is not None and result > maximum:
        raise ValueError(f"{name} is above its allowed range")
    return result


def _search_radius(config: dict) -> float:
    zone = config["search_zone"]
    radius = (
        float(zone["base_compatibility_arcsec"])
        + float(zone["default_candidate_uncertainty_arcsec"])
        + float(zone["maximum_eligible_provider_uncertainty_arcsec"])
        + float(zone["time_uncertainty_seconds"])
        * float(zone["maximum_rate_arcsec_per_hour"])
        / 3600.0
    )
    if radius > float(config["bounds"]["max_query_radius_arcsec"]):
        raise RuntimeError("SSO_QUERY_RADIUS_EXCEEDS_SAFE_BOUND")
    return radius


def build_skybot_request(
    epoch: dict,
    *,
    radius_arcsec: float | None = None,
    provider_contract_version: str | None = None,
) -> dict:
    config = _config()
    if epoch.get("coordinate_frame") != "ztf_j2000":
        raise ValueError("Only the accepted ZTF J2000 coordinate frame can be queried")
    midpoint = _finite(epoch.get("midpoint_jd"), name="observation midpoint")
    if not config["epoch_jd_min"] <= midpoint <= config["epoch_jd_max"]:
        raise ValueError("observation midpoint is outside the documented SkyBoT period")
    ra = _finite(epoch.get("ra_deg"), name="RA", minimum=0.0, maximum=360.0)
    if ra >= 360.0:
        raise ValueError("RA is outside the allowed range")
    dec = _finite(epoch.get("dec_deg"), name="Dec", minimum=-90.0, maximum=90.0)
    radius = _finite(radius_arcsec if radius_arcsec is not None else _search_radius(config), name="query radius", minimum=0.0)
    if radius > float(config["bounds"]["max_query_radius_arcsec"]):
        raise ValueError("query radius exceeds the configured safe bound")
    query = config["query"]
    return {
        "schema_version": "skybot-cone-request-v1",
        "provider": config["provider"],
        "provider_contract_version": provider_contract_version or config["provider_contract_version"],
        "adapter_version": config["adapter_version"],
        "origin": config["origin"],
        "path": config["cone_path"],
        "method": "GET",
        "observer_code": config["observer_code"],
        "measured_coordinate_frame": "ZTF_J2000",
        "provider_coordinate_frame": "EQJ2000",
        "coordinate_mapping_version": config["coordinate_mapping_version"],
        "candid": str(epoch["candid"]),
        "observation_start_jd": epoch.get("jd_start"),
        "exposure_seconds": epoch.get("exposure_seconds"),
        "observation_midpoint_jd": midpoint,
        "time_scale": epoch.get("time_scale", "UTC"),
        "time_scale_source": epoch.get("time_scale_source", _contract()["ztf_time"]["source_version"]),
        "query_time_jd": midpoint,
        "query_center_ra_deg": ra,
        "query_center_dec_deg": dec,
        "query_radius_arcsec": radius,
        "params": {
            "-ep": _decimal(midpoint, 9),
            "-ra": _decimal(ra),
            "-dec": _decimal(dec),
            "-rs": _decimal(radius),
            "-mime": query["mime"],
            "-output": query["output"],
            "-observer": config["observer_code"],
            "-filter": query["filter"],
            "-objFilter": query["object_filter"],
            "-refsys": query["reference_system"],
            "-from": query["client_name"],
        },
    }


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _optional_number(value: str | None, *, name: str, minimum: float | None = None, maximum: float | None = None) -> float | None:
    if value is None or not value.strip():
        return None
    return _finite(value.strip(), name=name, minimum=minimum, maximum=maximum)


def _sexagesimal(value: str, *, hours: bool) -> float:
    parts = value.strip().replace(":", " ").split()
    if len(parts) != 3:
        raise ValueError("SkyBoT displayed coordinate is malformed")
    sign = -1.0 if parts[0].startswith("-") else 1.0
    try:
        first = abs(float(parts[0]))
        minute = float(parts[1])
        second = float(parts[2])
    except ValueError as exc:
        raise ValueError("SkyBoT displayed coordinate is malformed") from exc
    if not all(math.isfinite(item) for item in (first, minute, second)) or not 0 <= minute < 60 or not 0 <= second < 60:
        raise ValueError("SkyBoT displayed coordinate is out of range")
    if hours:
        if sign < 0 or first >= 24:
            raise ValueError("SkyBoT displayed RA is out of range")
        return (first + minute / 60.0 + second / 3600.0) * 15.0
    if first > 90 or (first == 90 and (minute or second)):
        raise ValueError("SkyBoT displayed Dec is out of range")
    return sign * (first + minute / 60.0 + second / 3600.0)


def _reject_xml_declarations(payload: bytes) -> None:
    decoded: list[str] = []
    for encoding in ("utf-8-sig", "utf-16", "utf-16-le", "utf-16-be"):
        try:
            decoded.append(payload.decode(encoding))
        except (UnicodeDecodeError, UnicodeError):
            continue
    compact_ascii = payload.replace(b"\x00", b"").decode("ascii", errors="ignore")
    decoded.append(compact_ascii)
    if any("<!DOCTYPE" in text.upper() or "<!ENTITY" in text.upper() for text in decoded):
        raise ValueError("DTD and entity declarations are forbidden")


_EMPTY_MESSAGE_PATTERN = re.compile(
    r"^No solar system object was found in the requested FOV: "
    r"RA\(deg,hms\) DEC\(deg,dms\): "
    r"(?P<ra>(?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?) "
    r"\((?P<display_ra>[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?)\) "
    r"(?P<dec>[+-]?(?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?) "
    r"\((?P<display_dec>[+-][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?)\) "
    r"EPOCH: (?P<epoch>(?P<year>[0-9]{4})-(?P<month>[0-9]{2})-(?P<day>[0-9]{2}) "
    r"(?P<hour>[0-9]{2}):(?P<minute>[0-9]{2}):(?P<second>[0-9]{2})\.(?P<fraction>[0-9]+))$"
)
_EMPTY_REQUEST_TARGET_PATTERN = re.compile(
    r"^(?P<ra>(?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?)"
    r"(?P<dec>[+-](?:0|[1-9][0-9]{0,2})(?:\.[0-9]+)?),"
    r"rs=(?P<radius>(?:0|[1-9][0-9]*)(?:\.[0-9]+)?)$"
)
_JULIAN_DAY_AT_UNIX_EPOCH = Decimal("2440587.5")
_SECONDS_PER_DAY = Decimal("86400")


def _direct_query_statuses(parent: ET.Element) -> list[ET.Element]:
    return [
        item for item in list(parent)
        if _local_name(item.tag) == "INFO"
        and str(item.attrib.get("name") or "").strip().upper() == "QUERY_STATUS"
    ]


def _direct_request_info(parent: ET.Element, *, info_id: str, name: str) -> ET.Element:
    matches = [
        item for item in list(parent)
        if _local_name(item.tag) == "INFO"
        and (item.attrib.get("ID") == info_id or item.attrib.get("name") == name)
    ]
    if len(matches) != 1 or matches[0].attrib.get("ID") != info_id or matches[0].attrib.get("name") != name:
        raise ValueError("SkyBoT complete-empty request binding metadata drifted")
    return matches[0]


def _decimal_echo(value: object, *, name: str) -> Decimal:
    try:
        parsed = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"SkyBoT complete-empty {name} is invalid") from exc
    if not parsed.is_finite():
        raise ValueError(f"SkyBoT complete-empty {name} is invalid")
    return parsed


def _same_float_echo(first: Decimal, second: Decimal, *, max_ulps: int) -> bool:
    first_float = float(first)
    second_float = float(second)
    if not math.isfinite(first_float) or not math.isfinite(second_float):
        return False
    tolerance = max(math.ulp(first_float), math.ulp(second_float)) * max_ulps
    return abs(first_float - second_float) <= tolerance


def _empty_message_epoch_seconds(
    match: re.Match[str], *, expected_fraction_digits: int | None = None,
) -> tuple[Decimal, Decimal]:
    second = int(match.group("second"))
    fraction_text = match.group("fraction")
    if (
        expected_fraction_digits is not None
        and len(fraction_text) != expected_fraction_digits
    ) or second > 60 or (second == 60 and set(fraction_text) != {"0"}):
        raise ValueError("SkyBoT complete-empty epoch is malformed")
    try:
        base = datetime(
            int(match.group("year")), int(match.group("month")), int(match.group("day")),
            int(match.group("hour")), int(match.group("minute")), min(second, 59),
            tzinfo=timezone.utc,
        )
    except ValueError as exc:
        raise ValueError("SkyBoT complete-empty epoch is malformed") from exc
    whole_seconds = Decimal(str((base - datetime(1970, 1, 1, tzinfo=timezone.utc)).total_seconds()))
    leap_second = Decimal(1) if second == 60 else Decimal(0)
    fraction = Decimal(f"0.{fraction_text}")
    half_resolution = Decimal("0.5") * (Decimal(10) ** -len(fraction_text))
    return whole_seconds + leap_second + fraction, half_resolution


def _verify_complete_empty_request_binding(
    *, root: ET.Element, request: dict | None, message_match: re.Match[str], signature: dict,
) -> None:
    if request is None:
        raise ValueError("SkyBoT complete-empty request binding is unavailable")
    params = request.get("params")
    if not isinstance(params, dict):
        raise ValueError("SkyBoT complete-empty request binding is invalid")
    try:
        expected_ra = _decimal_echo(params["-ra"], name="request RA")
        expected_dec = _decimal_echo(params["-dec"], name="request Dec")
        expected_radius = _decimal_echo(params["-rs"], name="request radius")
        expected_epoch = _decimal_echo(params["-ep"], name="request epoch")
    except KeyError as exc:
        raise ValueError("SkyBoT complete-empty request binding is incomplete") from exc

    target_info = _direct_request_info(
        root,
        info_id=signature["request_target_info_id"],
        name=signature["request_target_info_name"],
    )
    target_value = str(target_info.attrib.get("value") or "").strip()
    target_match = _EMPTY_REQUEST_TARGET_PATTERN.fullmatch(target_value)
    if target_match is None:
        raise ValueError("SkyBoT complete-empty request target is malformed")
    response_ra = _decimal_echo(target_match.group("ra"), name="response RA")
    response_dec = _decimal_echo(target_match.group("dec"), name="response Dec")
    response_radius = _decimal_echo(target_match.group("radius"), name="response radius")
    message_ra = _decimal_echo(message_match.group("ra"), name="message RA")
    message_dec = _decimal_echo(message_match.group("dec"), name="message Dec")
    max_ulps = int(signature["message_coordinate_max_ulps"])
    if (
        not _same_float_echo(response_ra, expected_ra, max_ulps=max_ulps)
        or not _same_float_echo(response_dec, expected_dec, max_ulps=max_ulps)
        or not _same_float_echo(response_radius, expected_radius, max_ulps=max_ulps)
        or not _same_float_echo(
            message_ra,
            expected_ra,
            max_ulps=max_ulps,
        )
        or not _same_float_echo(
            message_dec,
            expected_dec,
            max_ulps=max_ulps,
        )
    ):
        raise ValueError("SkyBoT complete-empty request target does not match the issued query")

    epoch_info = _direct_request_info(
        root,
        info_id=signature["request_epoch_info_id"],
        name=signature["request_epoch_info_name"],
    )
    response_epoch = _decimal_echo(epoch_info.attrib.get("value"), name="response epoch")
    if response_epoch != expected_epoch:
        raise ValueError("SkyBoT complete-empty request epoch does not match the issued query")
    message_seconds, half_resolution = _empty_message_epoch_seconds(
        message_match,
        expected_fraction_digits=int(signature["message_epoch_fraction_digits"]),
    )
    response_epoch_seconds = (response_epoch - _JULIAN_DAY_AT_UNIX_EPOCH) * _SECONDS_PER_DAY
    if abs(message_seconds - response_epoch_seconds) > half_resolution:
        raise ValueError("SkyBoT complete-empty message epoch does not match the issued query")


def _parse_complete_empty_votable(
    *,
    root: ET.Element,
    resource: ET.Element,
    table: ET.Element,
    tabledata: ET.Element,
    outer_status: ET.Element,
    result_status: ET.Element,
    config: dict,
    request: dict | None,
    require_request_binding: bool,
) -> dict:
    signature = _contract()["cone"]["http_200_empty_votable"]
    if (
        str(outer_status.attrib.get("value") or "").strip().upper() != signature["outer_query_status"]
        or str(result_status.attrib.get("value") or "").strip().upper() != signature["result_query_status"]
        or resource.attrib.get("name") != signature["resource_name"]
        or table.attrib.get("ID") != signature["table_id"]
        or table.attrib.get("name") != signature["table_name"]
        or table.attrib.get("nrows") != str(signature["declared_rows"])
    ):
        raise ValueError("SkyBoT complete-empty status or table signature drifted")
    message = "".join(result_status.itertext()).strip()
    if len(message) > int(config["bounds"]["max_string_characters"]):
        raise ValueError("SkyBoT complete-empty message exceeds the string limit")
    match = _EMPTY_MESSAGE_PATTERN.fullmatch(message)
    if match is None or not message.startswith(signature["message_prefix"]):
        raise ValueError("SkyBoT complete-empty message signature drifted")
    ra = _finite(match.group("ra"), name="empty-result RA", minimum=0.0, maximum=360.0)
    if ra >= 360.0:
        raise ValueError("SkyBoT complete-empty RA is outside the allowed range")
    dec = _finite(match.group("dec"), name="empty-result Dec", minimum=-90.0, maximum=90.0)
    display_ra = _sexagesimal(match.group("display_ra"), hours=True)
    display_dec = _sexagesimal(match.group("display_dec"), hours=False)
    _, _, coordinate_residual = _angular_residual(display_ra, display_dec, ra, dec)
    if coordinate_residual > float(_contract()["coordinate_crosschecks"]["display_coordinate_max_residual_arcsec"]):
        raise ValueError("SkyBoT complete-empty displayed coordinates are inconsistent")
    _empty_message_epoch_seconds(
        match,
        expected_fraction_digits=(
            int(signature["message_epoch_fraction_digits"])
            if require_request_binding
            else None
        ),
    )
    if require_request_binding:
        _verify_complete_empty_request_binding(
            root=root,
            request=request,
            message_match=match,
            signature=signature,
        )
    fields = [item for item in list(table) if _local_name(item.tag) == "FIELD"]
    rows = [item for item in list(tabledata) if _local_name(item.tag) == "TR"]
    all_rows = [item for item in root.iter() if _local_name(item.tag) == "TR"]
    populated_cells = [item for item in root.iter() if _local_name(item.tag) == "TD"]
    if (
        len(fields) != signature["field_count"]
        or len(rows) != signature["actual_rows"]
        or all_rows
        or populated_cells
        or list(tabledata)
    ):
        raise ValueError("SkyBoT complete-empty response contains candidate fields or rows")
    return {
        "schema_version": CURRENT_NORMALIZED_RESPONSE_VERSION,
        "parse_state": "EMPTY_VOTABLE",
        "empty_signature_version": (
            signature["signature_version"]
            if require_request_binding
            else "skybot-http-200-empty-votable-v1"
        ),
        "response_completeness": "complete",
        "row_count": 0,
        "candidates": [],
    }


def parse_skybot_votable(
    payload: bytes,
    *,
    config: dict | None = None,
    parser_version: str | None = None,
    request: dict | None = None,
) -> dict:
    config = config or _config()
    parser_version = parser_version or str(config["parser_version"])
    if parser_version != CURRENT_PARSER_VERSION:
        raise ValueError("SkyBoT parser version is unsupported")
    bounds = config["bounds"]
    if len(payload) > int(bounds["max_response_bytes"]):
        raise ValueError("SkyBoT response exceeds the byte limit")
    _reject_xml_declarations(payload)
    try:
        root = ET.fromstring(payload)
    except ET.ParseError as exc:
        raise ValueError("SkyBoT response is malformed XML") from exc
    if _local_name(root.tag) != "VOTABLE" or root.attrib.get("version") not in {"1.3", "1.4", "1.5"}:
        raise ValueError("SkyBoT VOTable version is unsupported")
    resources = [item for item in list(root) if _local_name(item.tag) == "RESOURCE"]
    if len(resources) != 1:
        raise ValueError("SkyBoT VOTable must contain exactly one RESOURCE")
    tables = [item for item in list(resources[0]) if _local_name(item.tag) == "TABLE"]
    if len(tables) != 1:
        raise ValueError("SkyBoT VOTable must contain exactly one result TABLE")
    data_nodes = [item for item in list(tables[0]) if _local_name(item.tag) == "DATA"]
    tabledata_nodes = [item for item in list(data_nodes[0]) if _local_name(item.tag) == "TABLEDATA"] if len(data_nodes) == 1 else []
    if len(data_nodes) != 1 or len(tabledata_nodes) != 1:
        raise ValueError("SkyBoT VOTable result must contain exactly one TABLEDATA")
    all_status_elements = [
        item for item in root.iter()
        if _local_name(item.tag) == "INFO"
        and str(item.attrib.get("name") or "").strip().upper() == "QUERY_STATUS"
    ]
    outer_statuses = _direct_query_statuses(root)
    result_statuses = _direct_query_statuses(resources[0])
    if (
        not all_status_elements
        or len(outer_statuses) > 1
        or len(result_statuses) > 1
        or len(all_status_elements) != len(outer_statuses) + len(result_statuses)
    ):
        raise ValueError("SkyBoT query statuses are missing, duplicated, or misplaced")
    values = [str(item.attrib.get("value") or "").strip().upper() for item in all_status_elements]
    if "ERROR" in values:
        if (
            len(outer_statuses) == 1
            and len(result_statuses) == 1
            and values == [
                str(outer_statuses[0].attrib.get("value") or "").strip().upper(),
                str(result_statuses[0].attrib.get("value") or "").strip().upper(),
            ]
        ):
            return _parse_complete_empty_votable(
                root=root,
                resource=resources[0],
                table=tables[0],
                tabledata=tabledata_nodes[0],
                outer_status=outer_statuses[0],
                result_status=result_statuses[0],
                config=config,
                request=request,
                require_request_binding=parser_version == CURRENT_PARSER_VERSION,
            )
        raise ValueError("SkyBoT query status is an unrecognized error")
    if any(status not in {"OK", "OVERFLOW"} for status in values):
        raise ValueError("SkyBoT query status is an unrecognized error")
    if len(values) == 2 and values[0] != values[1]:
        raise ValueError("SkyBoT query statuses conflict")
    response_completeness = "partial" if "OVERFLOW" in values else "complete"
    normalized_schema_version = CURRENT_NORMALIZED_RESPONSE_VERSION
    fields = [item for item in list(tables[0]) if _local_name(item.tag) == "FIELD"]
    if not fields or len(fields) > int(bounds["max_fields"]):
        raise ValueError("SkyBoT field count is outside the allowed bound")
    field_meta: list[dict[str, str]] = []
    by_id: dict[str, dict[str, str]] = {}
    for item in fields:
        field_id = str(item.attrib.get("ID") or item.attrib.get("name") or "").strip()
        if not field_id or len(field_id) > int(bounds["max_string_characters"]):
            raise ValueError("SkyBoT FIELD has an invalid identifier")
        key = field_id.lower()
        if key in by_id:
            raise ValueError("SkyBoT FIELD identifiers are duplicated")
        meta = {str(k): str(v) for k, v in item.attrib.items()}
        field_meta.append(meta)
        by_id[key] = meta
    matrix = {item["id"]: item for item in _contract()["votable_basic_fields"]}
    required = set(matrix)
    if not required.issubset(by_id):
        raise ValueError("SkyBoT basic VOTable schema drifted")
    for key, expected in matrix.items():
        unit = expected["unit"]
        if unit is not None and by_id[key].get("unit") != unit:
            raise ValueError(f"SkyBoT {key} unit is invalid")
        if by_id[key].get("datatype") not in expected["datatypes"]:
            raise ValueError(f"SkyBoT {key} datatype is invalid")
    rows = [item for item in list(tabledata_nodes[0]) if _local_name(item.tag) == "TR"]
    declared_rows = tables[0].attrib.get("nrows")
    if declared_rows is not None:
        if not declared_rows.isdecimal() or int(declared_rows) != len(rows):
            raise ValueError("SkyBoT declared and actual row counts differ")
    if len(rows) > int(bounds["max_rows_per_cone"]):
        raise ValueError("SkyBoT row limit exceeded")
    candidates = []
    field_keys = [str(meta.get("ID") or meta.get("name")).lower() for meta in field_meta]
    for row_index, row in enumerate(rows):
        cells = [item.text or "" for item in row if _local_name(item.tag) == "TD"]
        if len(cells) != len(fields):
            raise ValueError(f"SkyBoT row {row_index + 1} has the wrong field count")
        if any(len(cell) > int(bounds["max_string_characters"]) for cell in cells):
            raise ValueError("SkyBoT string limit exceeded")
        record = dict(zip(field_keys, cells))
        ra = _finite(record["_raj2000"], name="predicted RA", minimum=0.0, maximum=360.0)
        if ra >= 360.0:
            raise ValueError("predicted RA is outside the allowed range")
        dec = _finite(record["_decj2000"], name="predicted Dec", minimum=-90.0, maximum=90.0)
        display_ra = _sexagesimal(record["ra"], hours=True)
        display_dec = _sexagesimal(record["de"], hours=False)
        _, _, display_residual = _angular_residual(display_ra, display_dec, ra, dec)
        if display_residual > float(_contract()["coordinate_crosschecks"]["display_coordinate_max_residual_arcsec"]):
            raise ValueError("SkyBoT hidden and displayed coordinates are inconsistent")
        raw_number = record["num"].strip()
        number = (
            None
            if raw_number == ""
            or (
                parser_version == CURRENT_PARSER_VERSION
                and raw_number in _contract()["value_normalization"]["unnumbered_object_number_sentinels"]
            )
            else raw_number
        )
        if raw_number == "-" and by_id["num"].get("datatype") not in {"char", "unicodeChar"}:
            raise ValueError("SkyBoT unnumbered identity sentinel has an invalid datatype")
        if number is not None and (not number.isdecimal() or (len(number) > 1 and number.startswith("0"))):
            raise ValueError("SkyBoT numbered identity is invalid")
        designation = record["name"].strip()
        if not designation:
            raise ValueError("SkyBoT designation is empty")
        canonical = f"mpc_number:{number}" if number is not None else None
        limitations = [] if canonical else ["UNRESOLVED_UNNUMBERED_IDENTITY"]
        external_reference = record.get("externallink", "").strip() or None
        if external_reference:
            reference_parts = urlsplit(external_reference)
            if reference_parts.scheme != "https" or reference_parts.hostname != "ssp.imcce.fr" or reference_parts.port is not None:
                external_reference = None
                limitations.append("UNTRUSTED_EXTERNAL_REFERENCE_EXCLUDED")
        candidates.append({
            "canonical_identity": canonical,
            "identity_kind": "MPC_NUMBER" if canonical else "UNRESOLVED_DESIGNATION",
            "number": number,
            "designation": designation,
            "aliases": [designation],
            "provider_external_reference": external_reference,
            "object_class": record["class"].strip() or None,
            "predicted_ra_deg": ra,
            "predicted_dec_deg": dec,
            "display_ra_deg": display_ra,
            "display_dec_deg": display_dec,
            "display_coordinate_residual_arcsec": display_residual,
            "provider_uncertainty_arcsec": _optional_number(record["errpos"], name="provider uncertainty", minimum=0.0),
            "provider_reported_distance_arcsec": _optional_number(record["angdist"], name="provider distance", minimum=0.0),
            "predicted_dra_cosdec_arcsec_per_hour": _optional_number(record["dracosdec"], name="RA motion"),
            "predicted_ddec_arcsec_per_hour": _optional_number(record["ddec"], name="Dec motion"),
            "predicted_magnitude_v": _optional_number(record["magv"], name="V magnitude"),
            "observer_distance_au": _optional_number(record["dgeo"], name="observer distance", minimum=0.0),
            "heliocentric_distance_au": _optional_number(record["dhelio"], name="heliocentric distance", minimum=0.0),
            "limitation_codes": limitations,
        })
    return {
        "schema_version": normalized_schema_version,
        "parse_state": "PARSED",
        "response_completeness": response_completeness,
        "row_count": len(candidates),
        "trusted_field_ids": sorted(required),
        "unknown_field_count": len(set(field_keys) - required),
        "candidates": candidates,
    }


def _angular_residual(measured_ra: float, measured_dec: float, predicted_ra: float, predicted_dec: float) -> tuple[float, float, float]:
    delta_ra = (predicted_ra - measured_ra + 180.0) % 360.0 - 180.0
    mean_dec = math.radians((measured_dec + predicted_dec) / 2.0)
    dra = delta_ra * math.cos(mean_dec) * 3600.0
    ddec = (predicted_dec - measured_dec) * 3600.0
    first_dec = math.radians(measured_dec)
    second_dec = math.radians(predicted_dec)
    delta_ra_rad = math.radians(delta_ra)
    cosine = (
        math.sin(first_dec) * math.sin(second_dec)
        + math.cos(first_dec) * math.cos(second_dec) * math.cos(delta_ra_rad)
    )
    radial = math.degrees(math.acos(max(-1.0, min(1.0, cosine)))) * 3600.0
    return dra, ddec, radial


def match_sso_candidates(
    epochs: list[dict],
    searches: list[dict],
    *,
    provider_state_fence: str = "compatible",
    config: dict | None = None,
) -> dict:
    config = config or _config()
    epoch_candids = [str(epoch["candid"]) for epoch in epochs]
    searches_by_candid: dict[str, list[dict]] = {}
    for search in searches:
        searches_by_candid.setdefault(str(search.get("candid")), []).append(search)
    identities: dict[str, dict] = {}
    unresolved_rows = 0
    for search in searches:
        for candidate in search.get("candidates", []):
            key = candidate.get("canonical_identity")
            if not key:
                unresolved_rows += 1
                continue
            identity = identities.setdefault(key, {
                "canonical_identity": key,
                "number": candidate.get("number"),
                "designations": set(),
                "classes": set(),
                "rows_by_candid": {},
            })
            identity["designations"].add(str(candidate.get("designation")))
            if candidate.get("object_class"):
                identity["classes"].add(str(candidate["object_class"]))
            candid = str(search["candid"])
            identity["rows_by_candid"].setdefault(candid, []).append(candidate)

    # A strong known-object association requires the trigger plus at least one
    # independent packet epoch. This is an evidence contract, not a tunable
    # query-count budget: if no independent epoch exists the result remains
    # explicitly indeterminate.
    required_epoch_count = 2
    base = float(config["search_zone"]["base_compatibility_arcsec"])
    default_uncertainty = float(config["search_zone"]["default_candidate_uncertainty_arcsec"])
    maximum_provider_uncertainty = float(config["search_zone"]["maximum_eligible_provider_uncertainty_arcsec"])
    time_uncertainty = float(config["search_zone"]["time_uncertainty_seconds"])
    evaluated = []
    compatible = []
    conflicted = []
    usable_midpoints = [float(item["midpoint_jd"]) for item in epochs if item.get("midpoint_jd") is not None]
    for key in sorted(identities):
        identity = identities[key]
        epoch_results = []
        residuals = []
        compatible_count = 0
        returned_count = 0
        definitive_absence_count = 0
        duplicate_epoch = False
        exact_duplicate_rows = 0
        conflicting_duplicate_rows = 0
        for epoch in epochs:
            candid = str(epoch["candid"])
            candidates = identity["rows_by_candid"].get(candid, [])
            candid_searches = searches_by_candid.get(candid, [])
            query_state = candid_searches[0].get("query_state") if len(candid_searches) == 1 else None
            unique_candidates = {
                sha256_bytes(canonical_json(candidate)): candidate
                for candidate in candidates
            }
            exact_duplicate_rows += max(0, len(candidates) - len(unique_candidates))
            row = next(iter(unique_candidates.values())) if len(unique_candidates) == 1 else None
            limitations: list[str] = []
            if len(unique_candidates) > 1:
                duplicate_epoch = True
                conflicting_duplicate_rows += len(unique_candidates)
                limitations.append("CONFLICTING_DUPLICATE_IDENTITY_IN_EPOCH_CONE")
            elif len(candidates) > 1:
                limitations.append("EXACT_DUPLICATE_IDENTITY_ROWS_COLLAPSED")
            measured_uncertainty = epoch.get("position_uncertainty_arcsec")
            uncertainty_origin = epoch.get("position_uncertainty_origin") or "UNKNOWN"
            if measured_uncertainty is None:
                measured_uncertainty = default_uncertainty
                uncertainty_origin = "CONFIG_DEFAULT"
                limitations.append("DEFAULT_POSITION_UNCERTAINTY_USED")
            provider_uncertainty = row.get("provider_uncertainty_arcsec") if row else None
            rate = None
            if row:
                ra_rate = row.get("predicted_dra_cosdec_arcsec_per_hour")
                dec_rate = row.get("predicted_ddec_arcsec_per_hour")
                if ra_rate is not None and dec_rate is not None:
                    rate = math.hypot(float(ra_rate), float(dec_rate))
            allowance = base + float(measured_uncertainty)
            if provider_uncertainty is None:
                limitations.append("PROVIDER_POSITION_UNCERTAINTY_UNAVAILABLE")
            elif float(provider_uncertainty) > maximum_provider_uncertainty:
                limitations.append("PROVIDER_POSITION_UNCERTAINTY_EXCEEDS_POLICY")
            else:
                allowance += float(provider_uncertainty)
            if rate is not None:
                allowance += time_uncertainty * rate / 3600.0
            if row:
                returned_count += 1
                dra, ddec, radial = _angular_residual(
                    float(epoch["ra_deg"]), float(epoch["dec_deg"]),
                    float(row["predicted_ra_deg"]), float(row["predicted_dec_deg"]),
                )
                residuals.append(radial)
                epoch_compatible = (
                    "PROVIDER_POSITION_UNCERTAINTY_EXCEEDS_POLICY" not in limitations
                    and radial <= allowance
                )
                if epoch_compatible:
                    compatible_count += 1
            else:
                dra = ddec = radial = None
                epoch_compatible = None
                if query_state == "COMPLETE":
                    definitive_absence_count += 1
            epoch_results.append({
                "candid": candid,
                "observation_midpoint_jd": epoch.get("midpoint_jd"),
                "measured_ra_deg": epoch.get("ra_deg"),
                "measured_dec_deg": epoch.get("dec_deg"),
                "predicted_ra_deg": row.get("predicted_ra_deg") if row else None,
                "predicted_dec_deg": row.get("predicted_dec_deg") if row else None,
                "prediction_source": "skybot_cone" if row else "not_available",
                "returned_in_epoch_cone": bool(row),
                "dra_cosdec_arcsec": dra,
                "ddec_arcsec": ddec,
                "radial_residual_arcsec": radial,
                "measurement_uncertainty_arcsec": measured_uncertainty,
                "measurement_uncertainty_origin": uncertainty_origin,
                "provider_uncertainty_arcsec": provider_uncertainty,
                "timing_uncertainty_seconds": time_uncertainty,
                "predicted_rate_arcsec_per_hour": rate,
                "combined_allowance_arcsec": allowance,
                "epoch_compatible": epoch_compatible,
                "normalized_row_count": len(candidates),
                "unique_normalized_row_count": len(unique_candidates),
                "normalized_row_sha256": sorted(unique_candidates),
                "limitation_codes": sorted(set(limitations)),
            })
        sufficient_scope = len(set(epoch_candids)) >= required_epoch_count
        identity_compatible = (
            not duplicate_epoch
            and sufficient_scope
            and returned_count == len(epochs)
            and compatible_count == len(epochs)
            and definitive_absence_count == 0
        )
        if identity_compatible:
            compatible.append(key)
        elif returned_count > 0 and (
            compatible_count < returned_count or definitive_absence_count > 0
        ):
            conflicted.append(key)
        evaluated.append({
            "canonical_identity": key,
            "number": identity["number"],
            "designations": sorted(identity["designations"]),
            "object_classes": sorted(identity["classes"]),
            "returned_epoch_count": returned_count,
            "compatible_epoch_count": compatible_count,
            "policy_sufficient_epoch_count": required_epoch_count,
            "effective_observation_count": len(residuals),
            "exact_duplicate_rows_collapsed": exact_duplicate_rows,
            "conflicting_duplicate_rows": conflicting_duplicate_rows,
            "rms_residual_arcsec": math.sqrt(sum(value * value for value in residuals) / len(residuals)) if residuals else None,
            "maximum_residual_arcsec": max(residuals, default=None),
            "time_baseline_days": (
                max(usable_midpoints) - min(usable_midpoints)
                if len(usable_midpoints) >= 2 else 0.0
            ),
            "compatible": identity_compatible,
            "epochs": epoch_results,
        })

    complete_queries = (
        bool(epochs)
        and len(set(epoch_candids)) == len(epoch_candids)
        and set(searches_by_candid) == set(epoch_candids)
        and all(
            len(searches_by_candid[candid]) == 1
            and searches_by_candid[candid][0].get("query_state") == "COMPLETE"
            for candid in epoch_candids
        )
    )
    if len(compatible) == 1:
        diagnostic = "COMPATIBLE"
        selected = compatible[0]
    elif len(compatible) > 1:
        diagnostic = "AMBIGUOUS"
        selected = None
    elif conflicted:
        diagnostic = "CONFLICTED"
        selected = None
    elif not identities:
        diagnostic = "NO_ELIGIBLE_MATCH" if epochs else "NONE"
        selected = None
    else:
        diagnostic = "NONE"
        selected = None
    conflicting_duplicates = any(item["conflicting_duplicate_rows"] for item in evaluated)
    sufficient_scope = len(set(epoch_candids)) >= required_epoch_count
    if diagnostic == "COMPATIBLE" and complete_queries and sufficient_scope and not conflicting_duplicates:
        conclusion = "COMPATIBLE"
    elif diagnostic == "AMBIGUOUS" and complete_queries and sufficient_scope and not conflicting_duplicates:
        conclusion = "AMBIGUOUS"
    elif (
        diagnostic == "CONFLICTED"
        and complete_queries
        and sufficient_scope
        and not conflicting_duplicates
        and provider_state_fence in {"compatible", "contract_guaranteed"}
    ):
        conclusion = "CONFLICTED"
    elif (
        diagnostic == "NO_ELIGIBLE_MATCH"
        and complete_queries
        and sufficient_scope
        and unresolved_rows == 0
        and not conflicting_duplicates
        and provider_state_fence in {"compatible", "contract_guaranteed"}
    ):
        conclusion = "NO_ELIGIBLE_MATCH"
    else:
        conclusion = "INDETERMINATE"
    limitations = ["UNCALIBRATED_MATCHER"]
    if unresolved_rows:
        limitations.append("UNRESOLVED_UNNUMBERED_IDENTITIES_PRESENT")
    if not sufficient_scope:
        limitations.append("NO_INDEPENDENT_CONFIRMATION_EPOCH")
    if conflicting_duplicates:
        limitations.append("CONFLICTING_DUPLICATE_IDENTITY_ROWS")
    if not complete_queries:
        limitations.append("INCOMPLETE_EPOCH_QUERY_SCOPE")
    if provider_state_fence not in {"compatible", "contract_guaranteed"}:
        limitations.append(f"PROVIDER_STATE_FENCE_{provider_state_fence.upper()}")
    recurrence_counts = {
        "one_epoch": sum(item["returned_epoch_count"] == 1 for item in evaluated),
        "two_epochs": sum(item["returned_epoch_count"] == 2 for item in evaluated),
        "policy_sufficient_epochs": sum(item["returned_epoch_count"] >= required_epoch_count for item in evaluated),
    }
    uncertainty_origins: dict[str, int] = {}
    for identity in evaluated:
        for epoch_result in identity["epochs"]:
            origin = str(epoch_result["measurement_uncertainty_origin"])
            uncertainty_origins[origin] = uncertainty_origins.get(origin, 0) + 1
    return {
        "schema_version": SSO_REPORT_SCHEMA_VERSION,
        "provider": config["provider"],
        "provider_adapter_version": config["adapter_version"],
        "provider_contract_version": config["provider_contract_version"],
        "matcher_version": config["matcher_version"],
        "coordinate_mapping_version": config["coordinate_mapping_version"],
        "uncertainty_policy_version": config["uncertainty_policy_version"],
        "threshold_policy_version": config["threshold_policy_version"],
        "calibration_state": "UNCALIBRATED",
        "provider_state_fence": provider_state_fence,
        "search_scope_complete": complete_queries,
        "diagnostic_conclusion": diagnostic,
        "conclusion": conclusion,
        "selected_identity": selected,
        "compatible_identity_count": len(compatible),
        "identities_evaluated": len(evaluated),
        "unresolved_identity_rows": unresolved_rows,
        "identity_recurrence_counts": recurrence_counts,
        "measurement_uncertainty_origin_counts": dict(sorted(uncertainty_origins.items())),
        "identities": evaluated,
        "limitation_codes": sorted(set(limitations)),
    }


def _safe_url(origin: str, path: str) -> str:
    parts = urlsplit(origin)
    if origin != _PINNED_ORIGIN or parts.scheme != "https" or parts.hostname != "ssp.imcce.fr" or parts.port is not None:
        raise RuntimeError("SkyBoT origin is not the pinned HTTPS host")
    if path not in {_PINNED_CONE_PATH, _PINNED_STATUS_PATH}:
        raise RuntimeError("SkyBoT path is not pinned")
    return f"{origin}{path}"


def build_skybot_status_request(*, provider_contract_version: str | None = None) -> dict:
    contract = _contract()
    return {
        "schema_version": "skybot-status-request-v1",
        "provider": contract["provider"],
        "provider_contract_version": provider_contract_version or contract["provider_contract_version"],
        "adapter_version": _config()["adapter_version"],
        "origin": contract["origin"],
        "path": contract["status"]["path"],
        "method": "GET",
        "params": contract["status"]["params"],
    }


def build_skybot_epoch_status_request(epoch_jd: float) -> dict:
    """Epoch-specific diagnostic request; sealed status-request-v1 is unchanged."""
    cone = _contract()["cone"]
    if (
        isinstance(epoch_jd, bool) or not isinstance(epoch_jd, (int, float))
        or not math.isfinite(epoch_jd) or not cone["epoch_jd_min"] <= epoch_jd <= cone["epoch_jd_max"]
    ):
        raise ValueError("SkyBoT status epoch is invalid")
    second = math.floor((epoch_jd - 2440587.5) * 86400)
    epoch = datetime.fromtimestamp(second, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    request = build_skybot_status_request()
    return {
        **request, "schema_version": "skybot-status-epoch-request-v1", "query_epoch_jd": epoch_jd,
        "params": {**request["params"], "-ep": epoch},
    }


def _status_diagnostic_utc_date(value: str) -> tuple[str, float]:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}(?:Z|\+00:00)?", value):
        raise ValueError("SkyBoT epoch status date is invalid")
    canonical = value[:19].replace(" ", "T") + "Z"
    try:
        parsed = datetime.fromisoformat(canonical.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("SkyBoT epoch status date is invalid") from exc
    return canonical, parsed.timestamp() / 86400 + 2440587.5


def parse_skybot_epoch_status(
    payload: bytes, content_type: str, request: dict, *, status_code: int, body_truncated: bool = False,
) -> dict:
    """Observe a reported catalog period, without qualifying any negative search.

    The observed December 2026 format is a bare JSON object with `uptodate`
    and unzoned calendar dates. The newly supported shape is diagnostic only;
    it deliberately cannot act as a compatible provider-state fence.
    """
    if not isinstance(request, dict) or request != build_skybot_epoch_status_request(request.get("query_epoch_jd")):
        raise ValueError("SkyBoT epoch status request binding is invalid")
    if status_code != 200 or body_truncated or not isinstance(payload, bytes) or len(payload) > int(_config()["bounds"]["max_status_response_bytes"]):
        raise ValueError("SkyBoT epoch status response is unavailable")
    if not isinstance(content_type, str) or content_type.lower().split(";", 1)[0].strip() != "application/json":
        raise ValueError("SkyBoT epoch status content type is invalid")
    try:
        value = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("SkyBoT epoch status response is invalid JSON") from exc
    envelope = "one_element_array" if isinstance(value, list) else "object"
    row = value[0] if envelope == "one_element_array" and len(value) == 1 else value
    contract = _contract()
    if not isinstance(row, dict) or set(row) != set(contract["status"]["required_fields"]):
        raise ValueError("SkyBoT epoch status fields drifted")
    state = row["Status"]
    if not isinstance(state, str) or state.lower() not in [*contract["status"]["allowed_states"], "uptodate"]:
        raise ValueError("SkyBoT epoch status state is invalid")

    def jd(value: Any) -> float:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0:
            return value
        return _status_diagnostic_utc_date(value)[1]

    start, end = jd(row["Date_start"]), jd(row["Date_end"])
    last_update, _ = _status_diagnostic_utc_date(row["Last_update"])
    if start > end:
        raise ValueError("SkyBoT epoch status period is reversed")
    count_keys = ("obj_aster", "obj_planet", "obj_satel", "obj_comet")
    if any(
        isinstance(row[key], bool) or not isinstance(row[key], (int, float))
        or not 0 <= row[key] <= 2**53 - 1 or int(row[key]) != row[key]
        for key in count_keys
    ):
        raise ValueError("SkyBoT epoch status object count is invalid")
    epoch_jd = request["query_epoch_jd"]
    return {
        "schema_version": "skybot-status-epoch-normalized-v1", "response_envelope": envelope,
        "reported_state": state.lower(), "query_epoch_jd": epoch_jd, "requested_epoch_utc": request["params"]["-ep"],
        "date_start_jd": start, "date_end_jd": end, "last_update_utc": last_update,
        "object_counts": {key: int(row[key]) for key in count_keys},
        "epoch_covered_by_reported_period": start <= epoch_jd <= end,
        "calendar_time_interpretation": "UTC_ASSUMED_FOR_UNZONED_PROVIDER_DATES",
        "provider_snapshot_guarantee": False, "negative_eligible": False, "raw_response_sha256": sha256_bytes(payload),
    }


def parse_skybot_status(payload: bytes, content_type: str, requested_epochs: list[float]) -> dict:
    config = _config()
    if len(payload) > int(config["bounds"]["max_status_response_bytes"]):
        raise ValueError("SkyBoT status response exceeds the byte limit")
    if not content_type.lower().split(";", 1)[0].strip() == "application/json":
        raise ValueError("SkyBoT status content type is invalid")
    try:
        value = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("SkyBoT status response is invalid JSON") from exc
    if not isinstance(value, list) or len(value) != 1 or not isinstance(value[0], dict):
        raise ValueError("SkyBoT status JSON must be a one-element array")
    row = value[0]
    required = _contract()["status"]["required_fields"]
    if set(row) != set(required):
        raise ValueError("SkyBoT status fields drifted")
    state = row["Status"]
    if not isinstance(state, str) or state.lower() not in _contract()["status"]["allowed_states"]:
        raise ValueError("SkyBoT status state is invalid")
    start = _finite(row["Date_start"], name="status period start")
    end = _finite(row["Date_end"], name="status period end")
    if start > end:
        raise ValueError("SkyBoT status period is reversed")
    for key in ("obj_aster", "obj_planet", "obj_satel", "obj_comet"):
        if isinstance(row[key], bool) or not isinstance(row[key], int) or row[key] < 0:
            raise ValueError("SkyBoT status object count is invalid")
    if (
        not isinstance(row["Last_update"], str)
        or not row["Last_update"]
        or len(row["Last_update"]) > int(config["bounds"]["max_string_characters"])
    ):
        raise ValueError("SkyBoT status last-update value is invalid")
    try:
        datetime.fromisoformat(row["Last_update"].replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("SkyBoT status last-update value is invalid") from exc
    normalized = {
        "schema_version": "skybot-status-normalized-v1",
        "available": state.lower() == "ok",
        "state": state.lower(),
        "date_start_jd": start,
        "date_end_jd": end,
        "last_update": row["Last_update"],
        "object_counts": {key: row[key] for key in ("obj_aster", "obj_planet", "obj_satel", "obj_comet")},
        "requested_epoch_count": len(requested_epochs),
        "all_requested_epochs_covered": all(start <= float(epoch) <= end for epoch in requested_epochs),
    }
    normalized["observed_state_fingerprint"] = sha256_bytes(canonical_json(normalized))
    return normalized


def _http_fetch(request: dict, *, config: dict, transport: httpx.BaseTransport | None = None) -> dict:
    url = _safe_url(request["origin"], request["path"])
    timeout = httpx.Timeout(float(config["bounds"]["timeout_seconds"]))
    maximum_key = "max_status_response_bytes" if request["path"] == _PINNED_STATUS_PATH else "max_response_bytes"
    maximum = int(config["bounds"][maximum_key])
    with httpx.Client(timeout=timeout, follow_redirects=False, transport=transport) as client:
        accept = "application/json" if request["path"] == _PINNED_STATUS_PATH else "application/x-votable+xml, text/xml"
        with client.stream("GET", url, params=request["params"], headers={"Accept": accept}) as response:
            if 300 <= response.status_code < 400:
                raise RuntimeError("SkyBoT redirect rejected")
            body = bytearray()
            for chunk in response.iter_bytes(chunk_size=min(65536, maximum + 1)):
                body.extend(chunk[: maximum + 1 - len(body)])
                if len(body) > maximum:
                    break
            return {
                "status_code": response.status_code,
                "content_type": response.headers.get("content-type", ""),
                "body": bytes(body),
                "body_truncated": len(body) > maximum,
            }


def _http_status(*, config: dict, requested_epochs: list[float] | None = None, transport: httpx.BaseTransport | None = None) -> dict:
    try:
        response = _http_fetch(build_skybot_status_request(), config=config, transport=transport)
        if response["status_code"] != 200 or response["body_truncated"]:
            return {"available": False, "state": "unavailable", "reason": f"HTTP_{response['status_code']}"}
        return parse_skybot_status(
            response["body"], response["content_type"], requested_epochs or [],
        )
    except Exception as exc:
        return {"available": False, "state": "UNAVAILABLE", "reason": type(exc).__name__}


def _fence(before: dict, after: dict) -> str:
    requested = before.get("requested_epoch_count")
    if (
        before.get("available") is not True or after.get("available") is not True
        or before.get("all_requested_epochs_covered") is not True or after.get("all_requested_epochs_covered") is not True
        or isinstance(requested, bool) or not isinstance(requested, int) or not 0 < requested <= 2**53 - 1
        or isinstance(after.get("requested_epoch_count"), bool) or after.get("requested_epoch_count") != requested
    ):
        return "unavailable"
    first = before.get("observed_state_fingerprint")
    second = after.get("observed_state_fingerprint")
    if not first or not second:
        return "unverified"
    return "compatible" if first == second else "changed"


def _content_type_allowed(content_type: str, config: dict) -> bool:
    normalized = content_type.lower().replace(" ", "")
    return any(normalized.startswith(str(item).lower().replace(" ", "")) for item in config["allowed_content_types"])


def _normalize_provider_response(
    *,
    status_code: int | None,
    content_type: str | None,
    raw: bytes,
    body_truncated: bool,
    errors: list[dict],
    config: dict,
    request: dict | None = None,
    parser_version: str | None = None,
) -> tuple[dict, str]:
    parser_version = parser_version or str(config["parser_version"])
    if parser_version != CURRENT_PARSER_VERSION:
        raise ValueError("SkyBoT parser version is unsupported")
    normalized_schema_version = CURRENT_NORMALIZED_RESPONSE_VERSION
    if status_code is None:
        return ({
            "schema_version": normalized_schema_version,
            "parse_state": "UNAVAILABLE",
            "response_completeness": "unknown",
            "row_count": 0,
            "candidates": [],
            "errors": errors,
        }, "UNAVAILABLE")
    if body_truncated or len(raw) > int(config["bounds"]["max_response_bytes"]):
        return ({
            "schema_version": normalized_schema_version,
            "parse_state": "BOUND_EXCEEDED",
            "response_completeness": "partial",
            "row_count": 0,
            "candidates": [],
        }, "INCOMPLETE")
    if status_code == 204:
        return ({
            "schema_version": normalized_schema_version,
            "parse_state": "EMPTY_204",
            "response_completeness": "complete",
            "row_count": 0,
            "candidates": [],
        }, "COMPLETE")
    if status_code != 200:
        return ({
            "schema_version": normalized_schema_version,
            "parse_state": "HTTP_FAILURE",
            "response_completeness": "unknown",
            "row_count": 0,
            "candidates": [],
        }, "UNAVAILABLE")
    if not _content_type_allowed(content_type or "", config):
        return ({
            "schema_version": normalized_schema_version,
            "parse_state": "CONTENT_TYPE_REJECTED",
            "response_completeness": "unknown",
            "row_count": 0,
            "candidates": [],
        }, "UNAVAILABLE")
    try:
        normalized = parse_skybot_votable(
            raw,
            config=config,
            parser_version=parser_version,
            request=request,
        )
        if request is not None:
            for candidate in normalized["candidates"]:
                _, _, computed_distance = _angular_residual(
                    float(request["query_center_ra_deg"]), float(request["query_center_dec_deg"]),
                    float(candidate["predicted_ra_deg"]), float(candidate["predicted_dec_deg"]),
                )
                reported_distance = candidate.get("provider_reported_distance_arcsec")
                residual = abs(computed_distance - float(reported_distance)) if reported_distance is not None else None
                candidate["computed_query_distance_arcsec"] = computed_distance
                candidate["provider_distance_residual_arcsec"] = residual
                if residual is not None and residual > float(
                    _contract()["coordinate_crosschecks"]["provider_distance_max_residual_arcsec"]
                ):
                    raise ValueError("SkyBoT provider angular distance is inconsistent with hidden coordinates")
        return normalized, "COMPLETE" if normalized["response_completeness"] == "complete" else "INCOMPLETE"
    except Exception as exc:
        detail = str(exc).lower()
        parse_state = "SCHEMA_DRIFT" if any(token in detail for token in ("schema", "unit", "datatype", "field")) else "PARSE_FAILED"
        return ({
            "schema_version": normalized_schema_version,
            "parse_state": parse_state,
            "response_completeness": "unknown",
            "row_count": 0,
            "candidates": [],
            "error_type": type(exc).__name__,
        }, "INCOMPLETE")
