from __future__ import annotations

import csv
import io
import json
import math
import warnings
from datetime import datetime, timezone
from typing import Any, Iterable

import numpy as np
from astropy.io import fits
from astropy.wcs import FITSFixedWarning, WCS
from astropy.wcs.utils import proj_plane_pixel_scales

NORMALIZER_VERSION = "multiwavelength-normalizer-v3"
SCHEMA_VERSION = "multiwavelength-investigation-v3"
MODEL_PAYLOAD_VERSION = "multiwavelength-model-payload-v1"

DOMAINS = {"X_RAY", "INFRARED", "ULTRAVIOLET", "RADIO"}

def finite(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def text(value: Any) -> str | None:
    if value is None:
        return None
    result = str(value).strip()
    return result if result and result.lower() not in {"null", "none", "nan", "--"} else None


def boolean(value: Any) -> bool | None:
    if value is True or value is False:
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if value == 1:
            return True
        if value == 0:
            return False
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "t", "yes", "y", "1"}:
            return True
        if normalized in {"false", "f", "no", "n", "0"}:
            return False
    return None


def iso_to_mjd(value: str) -> float:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamp must include UTC offset")
    seconds = parsed.astimezone(timezone.utc).timestamp()
    return seconds / 86400.0 + 40587.0


def mjd_to_iso(value: float) -> str:
    seconds = (float(value) - 40587.0) * 86400.0
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def mjd_value(value: Any) -> float | None:
    numeric = finite(value)
    if numeric is not None:
        return numeric
    if isinstance(value, str):
        candidate = value.strip()
        if candidate:
            try:
                return iso_to_mjd(candidate.replace(" ", "T", 1) if "T" not in candidate else candidate)
            except (ValueError, OverflowError, OSError):
                return None
    return None


def angular_separation_arcsec(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    ra1r, dec1r, ra2r, dec2r = map(math.radians, (ra1, dec1, ra2, dec2))
    cosine = math.sin(dec1r) * math.sin(dec2r) + math.cos(dec1r) * math.cos(dec2r) * math.cos(ra1r - ra2r)
    angle = math.acos(max(-1.0, min(1.0, cosine)))
    return math.degrees(angle) * 3600.0


def chance_probability(radius_arcsec: float, local_density_per_sq_arcsec: float) -> float:
    if radius_arcsec < 0 or local_density_per_sq_arcsec < 0:
        raise ValueError("chance probability inputs must be non-negative")
    return 1.0 - math.exp(-math.pi * radius_arcsec * radius_arcsec * local_density_per_sq_arcsec)


def validate_request(domains: Iterable[str], before_days: float, after_days: float) -> dict:
    ordered = sorted(set(domains))
    if len(ordered) != 1 or any(item not in DOMAINS for item in ordered):
        raise ValueError("one supported multiwavelength domain is required per investigation")
    if any(isinstance(value, bool) or not math.isfinite(float(value)) or float(value) < 0 for value in (before_days, after_days)):
        raise ValueError("multiwavelength windows must be finite and non-negative")
    return {
        "domains": ordered,
        "window_before_days": float(before_days),
        "window_after_days": float(after_days),
    }


def time_state(*, start_mjd: float | None, stop_mjd: float | None, trigger_mjd: float,
               before_days: float, after_days: float, query_mjd: float) -> dict:
    if start_mjd is None and stop_mjd is None:
        return {
            "observation_state": "OBSERVATION_TIME_UNKNOWN",
            "relation_to_trigger": "TIME_UNKNOWN",
            "temporal_compatibility": "TIME_UNKNOWN",
            "mid_mjd": None,
            "delta_t_mid_seconds": None,
        }
    incomplete_interval = (start_mjd is None) != (stop_mjd is None)
    start = start_mjd if start_mjd is not None else stop_mjd
    stop = stop_mjd if stop_mjd is not None else start_mjd
    assert start is not None and stop is not None
    if stop < start:
        start, stop = stop, start
    mid = (start + stop) / 2.0
    # The complete aggregate interval must exist by the query boundary.
    # Otherwise a start-before-query/stop-after-query product leaks future data.
    if stop > query_mjd + 1e-9:
        observation_state = "OBSERVATION_AFTER_QUERY_TIME"
    elif incomplete_interval:
        # A lone endpoint before the query does not prove that the entire
        # aggregate observation ended before the knowledge boundary.
        observation_state = "OBSERVATION_TIME_UNKNOWN"
    else:
        observation_state = "OBSERVED_BY_QUERY_TIME"
    if start <= trigger_mjd <= stop:
        relation = "OVERLAPS_TRIGGER"
    elif stop < trigger_mjd:
        relation = "BEFORE_TRIGGER"
    else:
        relation = "AFTER_TRIGGER"
    lower = trigger_mjd - before_days
    upper = trigger_mjd + after_days
    compatibility = "WITHIN_REQUESTED_WINDOW" if stop >= lower and start <= upper else "OUTSIDE_REQUESTED_WINDOW"
    return {
        "observation_state": observation_state,
        "relation_to_trigger": relation,
        "temporal_compatibility": compatibility,
        "mid_mjd": mid,
        "delta_t_mid_seconds": (mid - trigger_mjd) * 86400.0,
    }


def availability_state(*, release_mjd: float | None, query_mjd: float, observation_state: str,
                       provider_returned: bool = True) -> dict:
    if observation_state == "OBSERVATION_AFTER_QUERY_TIME":
        state = "NOT_YET_OBSERVED_AT_QUERY"
        available = False
    elif release_mjd is not None and release_mjd > query_mjd + 1e-9:
        state = "NOT_YET_RELEASED_AT_QUERY"
        available = False
    elif observation_state == "OBSERVATION_TIME_UNKNOWN" and release_mjd is None:
        state = "NOT_AVAILABLE_AT_DECISION"
        available = False
    elif provider_returned:
        state = "AVAILABLE_AT_KNOWLEDGE_BOUNDARY" if release_mjd is not None else "PROVIDER_RETURNED_EVIDENCE_RELEASE_TIME_UNKNOWN"
        available = True
    else:
        state = "NOT_AVAILABLE_AT_DECISION"
        available = False
    return {
        "state": state,
        "available_at_query": available,
        "release_mjd": release_mjd,
    }


def _csv_rows(raw: bytes, *, maximum_rows: int | None = None) -> list[dict[str, str]]:
    try:
        decoded = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("provider CSV is not UTF-8") from exc
    if "\x00" in decoded:
        raise ValueError("provider CSV contains NUL bytes")
    try:
        reader = csv.reader(io.StringIO(decoded, newline=""), strict=True)
        raw_header = next(reader, None)
        if raw_header is None:
            return []
        header = [item.strip() for item in raw_header]
        if (not header or any(not item for item in header)
                or len(set(header)) != len(header)):
            raise ValueError("provider CSV header is invalid")
        rows: list[dict[str, str]] = []
        for raw_row in reader:
            if not raw_row or all(not item.strip() for item in raw_row):
                continue
            if len(raw_row) > len(header):
                raise ValueError("provider CSV row has excess columns")
            values = [*raw_row, *("" for _ in range(len(header) - len(raw_row)))]
            rows.append(dict(zip(header, values, strict=True)))
            if maximum_rows is not None and len(rows) > maximum_rows:
                raise ValueError("provider CSV exceeds the declared row bound")
        return rows
    except csv.Error as exc:
        raise ValueError("provider CSV is malformed") from exc


def _record_id(parts: Iterable[Any]) -> str:
    import hashlib
    raw = "\0".join("" if item is None else str(item) for item in parts).encode("utf-8")
    return "mwrec_" + hashlib.sha256(raw).hexdigest()[:24]


def _base_record(*, domain: str, facility: str, instrument: str, band: str | None,
                 observation_id: str | None, start_mjd: float | None, stop_mjd: float | None,
                 trigger_mjd: float, request: dict, query_mjd: float, query_started_at_utc: str, retrieved_at_utc: str,
                 release_mjd: float | None, provider_id: str, catalog: str,
                 raw_artifact_id: str, raw_sha256: str) -> dict:
    timing = time_state(
        start_mjd=start_mjd, stop_mjd=stop_mjd, trigger_mjd=trigger_mjd,
        before_days=request["window_before_days"], after_days=request["window_after_days"],
        query_mjd=query_mjd,
    )
    availability = availability_state(
        release_mjd=release_mjd, query_mjd=query_mjd,
        observation_state=timing["observation_state"],
    )
    retrieval_mjd = iso_to_mjd(retrieved_at_utc)
    if retrieval_mjd + 1e-9 < query_mjd:
        raise ValueError("provider retrieval time precedes query start")
    mid = timing["mid_mjd"]
    limitations: list[str] = []
    latest_observation_time = stop_mjd if stop_mjd is not None else start_mjd
    if (release_mjd is not None and latest_observation_time is not None
            and release_mjd + 1e-9 < latest_observation_time):
        availability = {
            **availability,
            "state": "NOT_AVAILABLE_AT_DECISION",
            "available_at_query": False,
        }
        limitations.append("RELEASE_TIME_PRECEDES_OBSERVATION_TIME")
    return {
        "record_id": _record_id((provider_id, catalog, observation_id, band, start_mjd, stop_mjd)),
        "domain": domain,
        "facility": facility,
        "instrument": instrument,
        "band": band,
        "observation": {
            "observation_id": observation_id,
            "start_mjd": start_mjd,
            "stop_mjd": stop_mjd,
            "mid_mjd": mid,
            "delta_t_mid_seconds": timing["delta_t_mid_seconds"],
            "relation_to_trigger": timing["relation_to_trigger"],
            "temporal_compatibility": timing["temporal_compatibility"],
            "observation_state": timing["observation_state"],
        },
        "availability": {
            **availability,
            "provider_query_started_at_utc": query_started_at_utc,
            "provider_query_started_mjd": query_mjd,
            "retrieved_at_utc": retrieved_at_utc,
            "retrieval_mjd": retrieval_mjd,
            "retrieval_delta_t_trigger_seconds": (retrieval_mjd - trigger_mjd) * 86400.0,
            "release_delay_from_observation_seconds": (
                (release_mjd - mid) * 86400.0 if release_mjd is not None and mid is not None else None
            ),
            "release_delta_t_trigger_seconds": (
                (release_mjd - trigger_mjd) * 86400.0 if release_mjd is not None else None
            ),
        },
        "measurement": None,
        "exposure_seconds": None,
        "association": {
            "state": "NOT_EVALUATED",
            "angular_separation_arcsec": None,
            "search_radius_arcsec": None,
            "chance_probability": {
                "state": "NOT_ESTIMATED",
                "value": None,
                "method": None,
                "scope": "SPATIAL_CHANCE_ONLY_NOT_PHYSICAL_ASSOCIATION_POSTERIOR",
            },
            "source_position_uncertainty": {
                "state": "NOT_AVAILABLE",
                "sigma_ra_arcsec": None,
                "sigma_dec_arcsec": None,
                "ra_dec_correlation": None,
            },
        },
        "quality_flags": [],
        "limitations": limitations,
        "provenance": {
            "provider_id": provider_id,
            "service_or_catalog": catalog,
            "raw_artifact_id": raw_artifact_id,
            "raw_sha256": raw_sha256,
            "normalizer_version": NORMALIZER_VERSION,
            "verification_scope": "RAW_RESPONSE_HASH_AND_DETERMINISTIC_NORMALIZATION_REPLAY",
        },
    }


def normalize_swift_lsxps(raw: bytes, *, target_ra: float, target_dec: float, trigger_mjd: float,
                          request: dict, query_started_at_utc: str, retrieved_at_utc: str,
                          raw_artifact_id: str, raw_sha256: str) -> tuple[list[dict], list[str]]:
    query_mjd = iso_to_mjd(query_started_at_utc)
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("LSXPS response must be an object")
    if "ERROR" in value:
        raise ValueError("LSXPS provider returned an error")
    if "OK" not in value:
        raise ValueError("LSXPS provider response does not confirm successful processing")
    if "TIMEOUT" in value:
        return [], ["LSXPS_UPPER_LIMIT_JOB_TIMED_OUT"]
    rows = value.get("ULData") or []
    columns = value.get("Columns")
    if isinstance(rows, dict):
        rows = list(rows.values())
    if rows and isinstance(rows, list) and rows and isinstance(rows[0], list) and isinstance(columns, list):
        rows = [dict(zip(columns, row, strict=False)) for row in rows]
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError("LSXPS ULData is invalid")
    nearby_sources: list[dict[str, Any]] = []
    det_data = value.get("DetData") or []
    if isinstance(det_data, dict):
        det_data = list(det_data.values())
    if isinstance(det_data, list):
        for item in det_data:
            if not isinstance(item, dict):
                continue
            distance = finite(item.get("Distance"))
            source_name = text(item.get("SourceName"))
            if distance is not None and distance >= 0:
                nearby_sources.append({"distance_arcsec": distance, "source_name": source_name})
        nearby_sources.sort(key=lambda item: (item["distance_arcsec"], item.get("source_name") or ""))

    records: list[dict] = []
    for index, row in enumerate(rows):
        start = finite(row.get("StartTime"))
        stop = finite(row.get("StopTime"))
        observation_id = text(row.get("ObsID")) or f"lsxps-row-{index + 1}"
        base = _base_record(
            domain="X_RAY", facility="SWIFT", instrument="XRT", band="0.3-10 keV",
            observation_id=observation_id, start_mjd=start, stop_mjd=stop,
            trigger_mjd=trigger_mjd, request=request, query_mjd=query_mjd,
            query_started_at_utc=query_started_at_utc, retrieved_at_utc=retrieved_at_utc, release_mjd=None, provider_id="SWIFT_LSXPS",
            catalog="LSXPS getSXPSUL", raw_artifact_id=raw_artifact_id, raw_sha256=raw_sha256,
        )
        detected = boolean(row.get("Total_IsDetected")) is True or boolean(row.get("Total_IsRetrospectiveDetection")) is True
        rate = finite(row.get("Total_Rate"))
        upper = finite(row.get("Total_UpperLimit"))
        if detected and rate is not None:
            base["measurement"] = {
                "state": "DETECTION", "native_quantity": "COUNT_RATE", "value": rate,
                "unit": "count/s", "uncertainty_lower": finite(row.get("Total_RateNeg")),
                "uncertainty_upper": finite(row.get("Total_RatePos")), "confidence_level": None,
                "confidence_sigma": None, "provider_reported": True,
            }
        elif upper is not None:
            base["measurement"] = {
                "state": "UPPER_LIMIT", "native_quantity": "COUNT_RATE", "value": upper,
                "unit": "count/s", "uncertainty_lower": None, "uncertainty_upper": None,
                "confidence_level": None, "confidence_sigma": 3.0, "provider_reported": True,
            }
            base["limitations"].extend([
                "UPPER_LIMIT_PROVIDER_REPORTED_REPLAY_VERIFIED_NOT_INDEPENDENTLY_REDUCED",
                "UPPER_LIMIT_CONFIDENCE_REPORTED_AS_GAUSSIAN_SIGMA_NOT_ASSIGNED_A_PROBABILITY",
            ])
        else:
            base["measurement"] = {
                "state": "COVERAGE_ONLY", "native_quantity": None, "value": None,
                "unit": None, "uncertainty_lower": None, "uncertainty_upper": None,
                "confidence_level": None, "confidence_sigma": None, "provider_reported": False,
            }
            base["limitations"].append("NO_PROVIDER_REPORTED_DETECTION_OR_UPPER_LIMIT")
        base["exposure_seconds"] = finite(row.get("SourceExposure"))
        if nearby_sources:
            nearest = nearby_sources[0]
            base["association"] = {
                "state": "AMBIGUOUS_ASSOCIATION" if len(nearby_sources) > 1 else "POSITIONALLY_COMPATIBLE",
                "angular_separation_arcsec": nearest["distance_arcsec"],
                "search_radius_arcsec": None,
                "candidate_count": len(nearby_sources),
                "nearest_source_name": nearest.get("source_name"),
                "chance_probability": {
                    "state": "NOT_ESTIMATED",
                    "value": None,
                    "method": None,
                    "scope": "SPATIAL_CHANCE_ONLY_NOT_PHYSICAL_ASSOCIATION_POSTERIOR",
                },
                "source_position_uncertainty": {
                    "state": "NOT_AVAILABLE",
                    "sigma_ra_arcsec": None,
                    "sigma_dec_arcsec": None,
                    "ra_dec_correlation": None,
                },
            }
            base["limitations"].append("LSXPS_NEARBY_CATALOG_SOURCE_IS_POSITIONAL_CONTEXT_ONLY")
        if boolean(row.get("Total_PileupWarning")) is True:
            base["quality_flags"].append("PILEUP_WARNING")
        base["limitations"].extend([
            "ENERGY_FLUX_NOT_DERIVED_WITHOUT_AN_EXPLICIT_SPECTRAL_MODEL",
            "RELEASE_TIME_NOT_RETURNED_BY_LSXPS_API",
            "PHYSICAL_ASSOCIATION_NOT_ESTABLISHED",
        ])
        records.append(base)
    return records, []


def normalize_allwise(raw: bytes, *, target_ra: float, target_dec: float, trigger_mjd: float,
                      request: dict, query_started_at_utc: str, retrieved_at_utc: str,
                      raw_artifact_id: str, raw_sha256: str, search_radius_arcsec: float,
                      match_radius_arcsec: float, max_records: int, release_mjd: float) -> tuple[list[dict], list[str]]:
    query_mjd = iso_to_mjd(query_started_at_utc)
    rows = _csv_rows(raw, maximum_rows=max_records)
    overflow = len(rows) >= max_records
    valid_positions: list[tuple[dict, float]] = []
    for row in rows:
        ra, dec = finite(row.get("ra")), finite(row.get("dec"))
        if ra is None or dec is None:
            continue
        separation = angular_separation_arcsec(target_ra, target_dec, ra, dec)
        provider_distance = finite(row.get("target_distance_arcsec"))
        if provider_distance is not None and abs(provider_distance - separation) > 0.01:
            raise ValueError("AllWISE provider distance disagrees with deterministic geometry")
        valid_positions.append((row, separation))
    matches = sorted((item for item in valid_positions if item[1] <= match_radius_arcsec), key=lambda item: item[1])
    annulus_area = math.pi * max(0.0, search_radius_arcsec * search_radius_arcsec - match_radius_arcsec * match_radius_arcsec)
    records: list[dict] = []
    for row, separation in matches:
        designation = text(row.get("designation"))
        quality = text(row.get("ph_qual")) or ""
        for band_index, band in enumerate(("W1", "W2", "W3", "W4")):
            magnitude = finite(row.get(f"w{band_index + 1}mpro"))
            if magnitude is None:
                continue
            sigma = finite(row.get(f"w{band_index + 1}sigmpro"))
            start = finite(row.get(f"w{band_index + 1}mjdmin"))
            stop = finite(row.get(f"w{band_index + 1}mjdmax"))
            if start is None and stop is None:
                mean = finite(row.get(f"w{band_index + 1}mjdmean"))
                start = stop = mean
            base = _base_record(
                domain="INFRARED", facility="WISE", instrument="WISE", band=band,
                observation_id=f"{designation or 'allwise'}:{band}", start_mjd=start, stop_mjd=stop,
                trigger_mjd=trigger_mjd, request=request, query_mjd=query_mjd,
                query_started_at_utc=query_started_at_utc, retrieved_at_utc=retrieved_at_utc, release_mjd=release_mjd,
                provider_id="IRSA_ALLWISE", catalog="allwise_p3as_psd",
                raw_artifact_id=raw_artifact_id, raw_sha256=raw_sha256,
            )
            # AllWISE is a mission coadd.  Its contributing epoch range is
            # useful archival context but must never be treated as a
            # contemporaneous single-epoch measurement.
            base["observation"]["temporal_compatibility"] = "STATIC_CONTEXT_ONLY"
            q = (quality[band_index] if band_index < len(quality) else "").upper()
            is_detection = q in {"A", "B", "C", "Z"}
            chance_eligible_detection = q in {"A", "B", "C"}
            is_upper = q == "U"
            if is_detection:
                measurement_state = "DETECTION"
            elif is_upper:
                measurement_state = "UPPER_LIMIT"
            else:
                measurement_state = "COVERAGE_ONLY"
            base["measurement"] = {
                "state": measurement_state,
                "native_quantity": "VEGA_MAGNITUDE" if measurement_state != "COVERAGE_ONLY" else None,
                "value": magnitude if measurement_state != "COVERAGE_ONLY" else None,
                "unit": "mag(Vega)" if measurement_state != "COVERAGE_ONLY" else None,
                "uncertainty_lower": sigma if is_detection else None,
                "uncertainty_upper": sigma if is_detection else None,
                "confidence_level": 0.95 if q == "U" else None,
                "confidence_sigma": None, "provider_reported": measurement_state != "COVERAGE_ONLY",
            }
            if q:
                base["quality_flags"].append(f"ALLWISE_PH_QUAL_{q}")
            if is_detection and sigma is None:
                base["limitations"].append("DETECTION_UNCERTAINTY_NOT_REPORTED")
            if measurement_state == "COVERAGE_ONLY":
                base["limitations"].append("ALLWISE_PHOTOMETRIC_QUALITY_NOT_USABLE_AS_A_MEASUREMENT")

            # A chance-coincidence estimate for a measured candidate should use
            # the local density of sources at least as bright in the same band,
            # not the density of every catalog row.  Upper limits and invalid
            # photometry do not define a candidate brightness and therefore do
            # not receive a fabricated estimate.
            band_number = band_index + 1
            background = []
            if chance_eligible_detection:
                for background_row, background_separation in valid_positions:
                    if not match_radius_arcsec < background_separation <= search_radius_arcsec:
                        continue
                    background_quality = (text(background_row.get("ph_qual")) or "")
                    background_q = (
                        background_quality[band_index].upper()
                        if band_index < len(background_quality) else ""
                    )
                    background_magnitude = finite(background_row.get(f"w{band_number}mpro"))
                    if background_q in {"A", "B", "C"} and background_magnitude is not None and background_magnitude <= magnitude:
                        background.append((background_row, background_separation))
            density = len(background) / annulus_area if annulus_area > 0 and background else None
            if not chance_eligible_detection or density is None:
                chance = {
                    "state": "NOT_ESTIMATED",
                    "value": None,
                    "method": None,
                    "scope": "SPATIAL_CHANCE_ONLY_NOT_PHYSICAL_ASSOCIATION_POSTERIOR",
                    "local_density_sources": len(background),
                    "local_density_inner_radius_arcsec": match_radius_arcsec,
                    "local_density_outer_radius_arcsec": search_radius_arcsec,
                    "magnitude_limit_vega": magnitude if chance_eligible_detection else None,
                }
                if chance_eligible_detection:
                    base["limitations"].append("MAGNITUDE_LIMITED_LOCAL_BACKGROUND_SURFACE_DENSITY_UNAVAILABLE")
                else:
                    base["limitations"].append("CHANCE_PROBABILITY_NOT_ESTIMATED_WITHOUT_A_VALID_DETECTION_BRIGHTNESS")
            else:
                chance = {
                    "state": "LOWER_BOUND" if overflow else "ESTIMATED",
                    "value": chance_probability(separation, density),
                    "method": "POISSON_LOCAL_ANNULUS_MAGNITUDE_LIMITED_SURFACE_DENSITY",
                    "scope": "SPATIAL_CHANCE_ONLY_NOT_PHYSICAL_ASSOCIATION_POSTERIOR",
                    "local_density_sources": len(background),
                    "local_density_inner_radius_arcsec": match_radius_arcsec,
                    "local_density_outer_radius_arcsec": search_radius_arcsec,
                    "magnitude_limit_vega": magnitude,
                }
            if density is not None:
                base["limitations"].append("CHANCE_ESTIMATE_ASSUMES_LOCAL_POISSON_SPATIAL_UNIFORMITY")
            sigma_ra = finite(row.get("sigra"))
            sigma_dec = finite(row.get("sigdec"))
            correlation = finite(row.get("sigradec"))
            if sigma_ra is not None and sigma_ra < 0:
                sigma_ra = None
            if sigma_dec is not None and sigma_dec < 0:
                sigma_dec = None
            if correlation is not None and not -1.0 <= correlation <= 1.0:
                correlation = None
            uncertainty_state = (
                "CATALOG_REPORTED" if sigma_ra is not None and sigma_dec is not None
                else "PARTIAL" if sigma_ra is not None or sigma_dec is not None
                else "NOT_AVAILABLE"
            )
            base["association"] = {
                "state": "AMBIGUOUS_ASSOCIATION" if len(matches) > 1 else "POSITIONALLY_COMPATIBLE",
                "angular_separation_arcsec": separation,
                "search_radius_arcsec": match_radius_arcsec,
                "chance_probability": chance,
                "source_position_uncertainty": {
                    "state": uncertainty_state,
                    "sigma_ra_arcsec": sigma_ra,
                    "sigma_dec_arcsec": sigma_dec,
                    "ra_dec_correlation": correlation,
                },
            }
            base["limitations"].extend([
                "ARCHIVAL_COADD_NOT_A_CONTEMPORANEOUS_MEASUREMENT",
                "PHYSICAL_ASSOCIATION_NOT_ESTABLISHED",
                "PROPER_MOTION_NOT_PROPAGATED_TO_TRIGGER_EPOCH",
                "TARGET_POSITIONAL_UNCERTAINTY_NOT_INCLUDED_IN_CHANCE_RADIUS",
            ])
            contamination = text(row.get("cc_flags")) or ""
            contamination_flag = contamination[band_index].upper() if band_index < len(contamination) else ""
            if contamination_flag and contamination_flag != "0":
                base["quality_flags"].append(f"ALLWISE_CC_FLAG_{contamination_flag}")
                base["limitations"].append("ALLWISE_PHOTOMETRY_MAY_BE_AFFECTED_BY_IMAGE_ARTIFACTS")
            extended = finite(row.get("ext_flg"))
            if extended is not None and extended > 0:
                base["quality_flags"].append("ALLWISE_EXTENDED_SOURCE_FLAG")
                base["limitations"].append("ALLWISE_PROFILE_FIT_PHOTOMETRY_MAY_BE_BIASED_FOR_EXTENDED_SOURCES")
            variability = text(row.get("var_flg")) or ""
            variability_flag = variability[band_index] if band_index < len(variability) else ""
            if variability_flag.isdigit():
                base["quality_flags"].append(f"ALLWISE_VAR_FLAG_{variability_flag}")
            if q == "U":
                base["limitations"].extend([
                    "UPPER_LIMIT_NOT_RECOMPUTED_FROM_IMAGE_DATA",
                    "MAGNITUDE_UPPER_LIMIT_USES_PROVIDER_NATIVE_BRIGHTNESS_SEMANTICS_NOT_A_FLUX_LIMIT",
                ])
            elif q == "Z":
                base["limitations"].extend([
                    "ALLWISE_Z_QUALITY_PROFILE_FIT_FLUX_RETAINED_WITHOUT_A_RELIABLE_UNCERTAINTY",
                    "ALLWISE_Z_QUALITY_NOT_USED_FOR_MAGNITUDE_LIMITED_CHANCE_DENSITY",
                ])
            if overflow:
                base["limitations"].append("LOCAL_DENSITY_AND_CHANCE_PROBABILITY_ARE_LOWER_BOUNDS_DUE_TO_PROVIDER_ROW_BOUND")
            records.append(base)
    limitations = ["ALLWISE_LOCAL_DENSITY_QUERY_REACHED_ROW_BOUND"] if overflow else []
    return records, limitations


def normalize_mast_galex(raw: bytes, *, trigger_mjd: float, request: dict,
                         query_started_at_utc: str, retrieved_at_utc: str,
                         raw_artifact_id: str, raw_sha256: str,
                         fallback_release_mjd: float | None = None) -> tuple[list[dict], list[str]]:
    query_mjd = iso_to_mjd(query_started_at_utc)
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("MAST response is invalid")
    if value.get("status") == "EXECUTING":
        return [], ["MAST_QUERY_NOT_COMPLETE"]
    if value.get("status") != "COMPLETE":
        raise ValueError("MAST response is invalid")
    rows = value.get("data") or []
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError("MAST data is invalid")
    records: list[dict] = []
    for index, row in enumerate(rows):
        collection = (text(row.get("obs_collection")) or "").upper()
        if collection != "GALEX":
            continue
        start = finite(row.get("t_min"))
        stop = finite(row.get("t_max"))
        release = mjd_value(row.get("dataRelease"))
        if release is None:
            release = mjd_value(row.get("data_release"))
        if release is None:
            release = fallback_release_mjd
        base = _base_record(
            domain="ULTRAVIOLET", facility="GALEX", instrument=text(row.get("instrument_name")) or "GALEX",
            band=text(row.get("filters")), observation_id=text(row.get("obs_id")) or text(row.get("obsid")) or f"galex-row-{index+1}",
            start_mjd=start, stop_mjd=stop, trigger_mjd=trigger_mjd, request=request, query_mjd=query_mjd,
            query_started_at_utc=query_started_at_utc, retrieved_at_utc=retrieved_at_utc, release_mjd=release,
            provider_id="MAST_CAOM", catalog="Mast.Caom.Cone",
            raw_artifact_id=raw_artifact_id, raw_sha256=raw_sha256,
        )
        base["measurement"] = {
            "state": "COVERAGE_ONLY", "native_quantity": None, "value": None, "unit": None,
            "uncertainty_lower": None, "uncertainty_upper": None, "confidence_level": None,
            "confidence_sigma": None, "provider_reported": False,
        }
        base["exposure_seconds"] = finite(row.get("t_exptime"))
        base["limitations"].extend([
            "COVERAGE_METADATA_ONLY",
            "MAST_CONE_RESULT_NOT_PIXEL_LEVEL_COVERAGE_VERIFIED",
            "NO_SOURCE_MEASUREMENT_OR_UPPER_LIMIT",
            "PHYSICAL_ASSOCIATION_NOT_ESTABLISHED",
        ])
        rights_value = text(row.get("dataRights")) or text(row.get("data_rights"))
        rights = rights_value.upper() if rights_value is not None else None
        if rights is None:
            base["availability"]["state"] = "NOT_AVAILABLE_AT_DECISION"
            base["availability"]["available_at_query"] = False
            base["limitations"].append("DATA_RIGHTS_UNKNOWN_NOT_USABLE")
        elif rights not in {"PUBLIC", "PUBLICLY_AVAILABLE"}:
            base["availability"]["state"] = "NOT_AVAILABLE_AT_DECISION"
            base["availability"]["available_at_query"] = False
            base["limitations"].append("PROPRIETARY_OBSERVATION_NOT_USABLE")
        records.append(base)
    paging = value.get("paging")
    limitations = []
    if isinstance(paging, dict) and finite(paging.get("pagesFiltered")) and finite(paging.get("page")):
        if float(paging["page"]) < float(paging["pagesFiltered"]):
            limitations.append("MAST_RESULT_PAGING_INCOMPLETE")
    return records, limitations


def _radio_coverage_record(*, observation: dict, trigger_mjd: float, request: dict,
                           entry: dict, limitations: list[str],
                           measurement: dict | None = None) -> dict:
    base = _base_record(
        domain="RADIO", facility="VLA", instrument="VLASS", band="2-4 GHz",
        observation_id=observation["observation_id"],
        start_mjd=observation["start_mjd"], stop_mjd=observation["stop_mjd"],
        trigger_mjd=trigger_mjd, request=request,
        query_mjd=iso_to_mjd(entry["started_at_utc"]),
        query_started_at_utc=entry["started_at_utc"],
        retrieved_at_utc=entry["completed_at_utc"],
        release_mjd=observation["release_mjd"], provider_id="RADIO_LOCAL_RMS",
        catalog="CADC_SIA2_DATALINK_SODA_VLASS_QUICKLOOK",
        raw_artifact_id=entry["body_file"], raw_sha256=entry["body_sha256"],
    )
    base["measurement"] = measurement or {
        "state": "COVERAGE_ONLY", "native_quantity": None, "value": None, "unit": None,
        "uncertainty_lower": None, "uncertainty_upper": None,
        "confidence_level": None, "confidence_sigma": None, "provider_reported": False,
    }
    base["exposure_seconds"] = finite(observation.get("exposure_seconds"))
    base["limitations"].extend([
        "FORCED_PHOTOMETRY_AT_PACKET_BOUND_OPTICAL_POSITION",
        "RADIO_MEASUREMENT_DOES_NOT_ESTABLISH_ASSOCIATION",
        "VLASS_QUICKLOOK_IMAGE_NOT_SCIENCE_READY_EPOCH_PHOTOMETRY",
        "VLASS_PRODUCT_RELEASE_TIME_NOT_RELIABLY_REPORTED",
        *limitations,
    ])
    return base


def _vlass_forced_photometry(raw: bytes, *, target_ra: float, target_dec: float,
                             config: dict) -> tuple[dict | None, list[str]]:
    radio = config["providers"]["radio"]
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", FITSFixedWarning)
            with fits.open(
                io.BytesIO(raw), memmap=False, do_not_scale_image_data=False,
                checksum=False, ignore_missing_end=False,
            ) as hdul:
                image_hdus = [hdu for hdu in hdul if hdu.data is not None]
                if len(image_hdus) != 1:
                    raise ValueError("VLASS cutout must contain exactly one image")
                header = image_hdus[0].header.copy()
                data = np.asarray(image_hdus[0].data, dtype=np.float64).squeeze()
    except (OSError, ValueError, TypeError) as exc:
        raise ValueError("VLASS cutout FITS is invalid") from exc
    if data.ndim != 2 or min(data.shape) < 32 or max(data.shape) > 4096:
        raise ValueError("VLASS cutout image dimensions are invalid")
    finite_mask = np.isfinite(data)
    finite_fraction = float(np.count_nonzero(finite_mask) / data.size)
    if finite_fraction < float(radio["minimum_finite_pixel_fraction"]):
        return None, ["VLASS_CUTOUT_FINITE_PIXEL_COVERAGE_INSUFFICIENT"]
    if str(header.get("BUNIT", "")).strip().lower().replace(" ", "") not in {
        "jy/beam", "jybeam-1",
    }:
        raise ValueError("VLASS cutout unit is not Jy/beam")
    beam_major = finite(header.get("BMAJ"))
    beam_minor = finite(header.get("BMIN"))
    beam_angle = finite(header.get("BPA"))
    if (beam_major is None or beam_minor is None or beam_angle is None
            or beam_major <= 0 or beam_minor <= 0 or beam_minor > beam_major):
        raise ValueError("VLASS synthesized beam is invalid")
    beam_major_arcsec = beam_major * 3600.0
    beam_minor_arcsec = beam_minor * 3600.0
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", FITSFixedWarning)
            wcs = WCS(header).celestial
        scales = np.asarray(proj_plane_pixel_scales(wcs), dtype=np.float64) * 3600.0
        x_pixel, y_pixel = wcs.world_to_pixel_values(target_ra, target_dec)
        x_pixel = float(np.asarray(x_pixel).reshape(-1)[0])
        y_pixel = float(np.asarray(y_pixel).reshape(-1)[0])
    except Exception as exc:
        raise ValueError("VLASS cutout WCS is invalid") from exc
    if (
        scales.shape != (2,) or not np.all(np.isfinite(scales)) or np.any(scales <= 0)
        or not math.isfinite(x_pixel) or not math.isfinite(y_pixel)
        or x_pixel < 0 or y_pixel < 0 or x_pixel > data.shape[1] - 1 or y_pixel > data.shape[0] - 1
    ):
        raise ValueError("packet-bound target is outside the VLASS cutout")
    yy, xx = np.indices(data.shape, dtype=np.float64)
    dx = (xx - x_pixel) * float(scales[0])
    dy = (yy - y_pixel) * float(scales[1])
    radius = np.hypot(dx, dy)
    position_angle = math.radians(beam_angle)
    along_major = dx * math.sin(position_angle) + dy * math.cos(position_angle)
    along_minor = dx * math.cos(position_angle) - dy * math.sin(position_angle)
    beam = np.exp(-4.0 * math.log(2.0) * (
        (along_major / beam_major_arcsec) ** 2 + (along_minor / beam_minor_arcsec) ** 2
    ))
    annulus_inner = max(
        float(radio["local_rms_annulus_inner_beams"]) * beam_major_arcsec, 8.0,
    )
    annulus_outer = min(
        float(radio["local_rms_annulus_outer_beams"]) * beam_major_arcsec,
        float(radio["cutout_radius_arcsec"]) * 0.9,
    )
    annulus = data[finite_mask & (radius >= annulus_inner) & (radius <= annulus_outer)]
    if annulus_outer <= annulus_inner or annulus.size < int(radio["minimum_local_rms_pixels"]):
        return None, ["VLASS_LOCAL_RMS_REGION_INSUFFICIENT"]
    clipped = annulus
    for _iteration in range(4):
        median = float(np.median(clipped))
        robust_sigma = float(1.4826 * np.median(np.abs(clipped - median)))
        if not math.isfinite(robust_sigma) or robust_sigma <= 0:
            return None, ["VLASS_LOCAL_RMS_NOT_MEASURABLE"]
        retained = clipped[np.abs(clipped - median) <= 4.0 * robust_sigma]
        if retained.size == clipped.size:
            break
        clipped = retained
    if clipped.size < int(radio["minimum_local_rms_pixels"]):
        return None, ["VLASS_LOCAL_RMS_REGION_INSUFFICIENT"]
    background = float(np.median(clipped))
    local_rms = float(1.4826 * np.median(np.abs(clipped - background)))
    if not math.isfinite(local_rms) or local_rms <= 0:
        return None, ["VLASS_LOCAL_RMS_NOT_MEASURABLE"]
    fit_mask = finite_mask & (radius <= float(radio["forced_fit_radius_beams"]) * beam_major_arcsec)
    if np.count_nonzero(fit_mask) < 12:
        return None, ["VLASS_FORCED_FIT_REGION_INSUFFICIENT"]
    design = np.column_stack([beam[fit_mask], np.ones(np.count_nonzero(fit_mask))])
    try:
        amplitude, fitted_background = np.linalg.lstsq(design, data[fit_mask], rcond=None)[0]
    except np.linalg.LinAlgError:
        return None, ["VLASS_FORCED_FIT_FAILED"]
    amplitude = float(amplitude)
    fitted_background = float(fitted_background)
    residual_rms = float(np.sqrt(np.mean((
        data[fit_mask] - amplitude * beam[fit_mask] - fitted_background
    ) ** 2)))
    comparison_mask = finite_mask & (
        radius >= float(radio["confusion_inner_beams"]) * beam_major_arcsec
    ) & (
        radius <= float(radio["confusion_outer_beams"]) * beam_major_arcsec
    )
    off_target_peak = (
        float(np.max(np.abs(data[comparison_mask] - background)))
        if np.any(comparison_mask) else math.inf
    )
    fatal_limitations: list[str] = []
    quality_limitations: list[str] = []
    if not all(math.isfinite(value) for value in (amplitude, residual_rms, off_target_peak)):
        return None, ["VLASS_FORCED_PHOTOMETRY_NONFINITE"]
    signal_to_noise = amplitude / local_rms
    if residual_rms > float(radio["maximum_fit_residual_rms_ratio"]) * local_rms:
        if (
            signal_to_noise >= float(radio["detection_sigma"])
            and residual_rms <= float(radio["maximum_fit_residual_fraction_of_peak"]) * abs(amplitude)
        ):
            quality_limitations.append("VLASS_DETECTION_DYNAMIC_RANGE_LIMITED")
        else:
            fatal_limitations.append("VLASS_POINT_SOURCE_MODEL_RESIDUALS_EXCEED_LOCAL_NOISE")
    if (
        off_target_peak > float(radio["confusion_sigma_threshold"]) * local_rms
        and off_target_peak > float(radio["confusion_fraction_of_forced_peak"]) * max(abs(amplitude), local_rms)
    ):
        fatal_limitations.append("VLASS_CONFUSION_OR_EXTENDED_EMISSION_NEAR_TARGET")
    if abs(background) > float(radio["maximum_background_rms_ratio"]) * local_rms:
        fatal_limitations.append("VLASS_LOCAL_BACKGROUND_OFFSET_EXCEEDS_NOISE")
    if fatal_limitations:
        return None, fatal_limitations
    if signal_to_noise >= float(radio["detection_sigma"]):
        measurement = {
            "state": "DETECTION", "native_quantity": "FORCED_POINT_SOURCE_PEAK_FLUX_DENSITY",
            "value": amplitude, "unit": "Jy/beam",
            "uncertainty_lower": local_rms, "uncertainty_upper": local_rms,
            "confidence_level": None, "confidence_sigma": None, "provider_reported": False,
        }
    elif signal_to_noise <= -float(radio["detection_sigma"]):
        return None, ["VLASS_SIGNIFICANT_NEGATIVE_FORCED_FLUX"]
    else:
        measurement = {
            "state": "UPPER_LIMIT",
            "native_quantity": "FORCED_POINT_SOURCE_PEAK_FLUX_DENSITY_UPPER_BOUND",
            "value": max(0.0, amplitude) + float(radio["upper_limit_sigma"]) * local_rms,
            "unit": "Jy/beam",
            "uncertainty_lower": None, "uncertainty_upper": None,
            "confidence_level": None, "confidence_sigma": float(radio["upper_limit_sigma"]),
            "provider_reported": False,
        }
    return measurement, quality_limitations


def normalize_vlass(*, observations: list[dict], entries: list[dict], bodies: dict[str, bytes],
                    target_ra: float, target_dec: float, trigger_mjd: float,
                    request: dict, config: dict,
                    discovery_limitations: list[str] | None = None) -> tuple[list[dict], list[str]]:
    from .providers import vlass_epoch_key

    records: list[dict] = []
    provider_limitations: list[str] = list(discovery_limitations or [])
    for observation in observations:
        key = vlass_epoch_key(observation["publisher_id"])
        matches = [entry for entry in entries if entry.get("request_id") == f"vlass_cutout_{key}"]
        if len(matches) != 1:
            provider_limitations.append("VLASS_CUTOUT_MISSING_FOR_DISCOVERED_EPOCH")
            continue
        entry = matches[0]
        try:
            measurement, limitations = _vlass_forced_photometry(
                bodies[entry["body_file"]], target_ra=target_ra, target_dec=target_dec,
                config=config,
            )
        except (KeyError, ValueError):
            measurement, limitations = None, ["VLASS_CUTOUT_NORMALIZATION_FAILED"]
        records.append(_radio_coverage_record(
            observation=observation, trigger_mjd=trigger_mjd, request=request, entry=entry,
            limitations=limitations, measurement=measurement,
        ))
        provider_limitations.extend(limitations)
    if not observations:
        provider_limitations.append("NO_VLASS_COVERAGE_AVAILABLE_AT_QUERY")
    return records, sorted(set(provider_limitations))


def representative_records(records: list[dict]) -> list[str]:
    usable = [record for record in records if record.get("availability", {}).get("available_at_query") is True]
    selected: dict[str, dict] = {}

    def choose(role: str, candidates: list[dict], key) -> None:
        if candidates:
            selected[role] = min(candidates, key=key)

    for domain in sorted({record["domain"] for record in usable}):
        subset = [record for record in usable if record["domain"] == domain]
        if domain == "RADIO":
            for record in sorted(subset, key=lambda item: (
                item["observation"].get("mid_mjd") is None,
                item["observation"].get("mid_mjd") or 0.0,
                item["record_id"],
            )):
                selected[f"RADIO:EPOCH:{record['record_id']}"] = record
            continue
        timed = [record for record in subset if record["observation"]["delta_t_mid_seconds"] is not None]
        choose(f"{domain}:NEAREST_TO_TRIGGER", timed, lambda r: abs(r["observation"]["delta_t_mid_seconds"]))
        before = [r for r in timed if r["observation"]["delta_t_mid_seconds"] < 0]
        after = [r for r in timed if r["observation"]["delta_t_mid_seconds"] > 0]
        choose(f"{domain}:LATEST_BEFORE_TRIGGER", before, lambda r: abs(r["observation"]["delta_t_mid_seconds"]))
        choose(f"{domain}:EARLIEST_AFTER_TRIGGER", after, lambda r: r["observation"]["delta_t_mid_seconds"])
        within = [r for r in subset if r["observation"]["temporal_compatibility"] == "WITHIN_REQUESTED_WINDOW"]
        detections = [r for r in within if r.get("measurement", {}).get("state") == "DETECTION"]
        upper = [r for r in within if r.get("measurement", {}).get("state") == "UPPER_LIMIT"]
        choose(f"{domain}:DETECTION_WITHIN_WINDOW", detections, lambda r: abs(r["observation"]["delta_t_mid_seconds"] or 0))
        # Upper-limit values are not comparable across instruments, bands or
        # native units.  The representative record is therefore the limit
        # closest to the optical trigger, not the numerically smallest value.
        # The complete immutable result retains every provider-reported limit.
        choose(
            f"{domain}:UPPER_LIMIT_NEAREST_TO_TRIGGER_WITHIN_WINDOW",
            upper,
            lambda r: abs(r["observation"]["delta_t_mid_seconds"] or 0),
        )
        coverage = [r for r in within if r.get("measurement", {}).get("state") == "COVERAGE_ONLY"]
        choose(f"{domain}:COVERAGE_WITHIN_WINDOW", coverage, lambda r: -(r.get("exposure_seconds") or 0))
        static = [r for r in subset if r["observation"]["temporal_compatibility"] == "STATIC_CONTEXT_ONLY"]
        choose(
            f"{domain}:STATIC_CONTEXT",
            static,
            lambda r: (
                abs(r["observation"]["delta_t_mid_seconds"])
                if r["observation"]["delta_t_mid_seconds"] is not None else math.inf
            ),
        )
    ids: list[str] = []
    for role in sorted(selected):
        record = selected[role]
        if record["record_id"] not in ids:
            ids.append(record["record_id"])
    return ids


def build_model_payload(investigation: dict) -> dict:
    representative_ids = set(investigation["summary"]["representative_record_ids"])
    visible_records = [
        record for record in investigation["records"]
        if record["record_id"] in representative_ids
    ]
    domain_counts = dict(investigation["summary"]["domain_counts"])
    domain_time_summaries = dict(investigation["summary"]["domain_time_summaries"])
    return {
        "schema_version": MODEL_PAYLOAD_VERSION,
        "packet_id": investigation["packet_id"],
        "decision_attempt_id": investigation["decision_attempt_id"],
        "request": investigation["request"],
        "target": investigation["target"],
        "knowledge_boundary": investigation["knowledge_boundary"],
        "provider_states": investigation["summary"]["provider_states"],
        "domain_counts": domain_counts,
        "domain_time_summaries": domain_time_summaries,
        "representative_records": visible_records,
        "full_record_count": len(investigation["records"]),
        "scientific_contract": {
            "absence_of_catalog_row_is_not_an_upper_limit": True,
            "temporal_compatibility_is_not_physical_association": True,
            "chance_probability_scope": "SPATIAL_CHANCE_ONLY_NOT_PHYSICAL_ASSOCIATION_POSTERIOR",
            "provider_failure_is_neutral": True,
            "future_or_unreleased_data_are_not_scientific_evidence": True,
        },
        "limitation_codes": investigation["summary"]["limitation_codes"],
    }
