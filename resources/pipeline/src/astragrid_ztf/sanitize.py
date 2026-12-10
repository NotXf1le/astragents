from __future__ import annotations

from typing import Any
import math

from .ztf_context import normalize_sso_context

PUBLIC_CANDIDATE_FIELDS = [
    "jd",
    "fid",
    "band",
    "magpsf",
    "sigmapsf",
    "diffmaglim",
    "isdiffpos",
    "fwhm",
    "elong",
    "nneg",
    "nbad",
    "scorr",
    "snr_psf",
    "snr_ap",
    "distnr",
    "magnr",
    "distpsnr1",
    "sgscore1",
    "ssdistnr",
    "ssnamenr",
    "drb",
    "rb",
    "ra",
    "dec",
]

LIVE_ADDITIONAL_CANDIDATE_FIELDS = [
    "exptime",
    "aimage",
    "bimage",
    "chipsf",
    "ranr",
    "decnr",
    "sigmagnr",
    "chinr",
    "sharpnr",
    "sgmag1",
    "srmag1",
    "simag1",
    "szmag1",
    "sgmag2",
    "srmag2",
    "simag2",
    "szmag2",
    "sgscore2",
    "distpsnr2",
    "sgmag3",
    "srmag3",
    "simag3",
    "szmag3",
    "sgscore3",
    "distpsnr3",
    "neargaia",
    "maggaia",
    "neargaiabright",
    "maggaiabright",
    "ssmagnr",
]

LIVE_SANITIZED_CANDIDATE_FIELDS = set(
    PUBLIC_CANDIDATE_FIELDS + LIVE_ADDITIONAL_CANDIDATE_FIELDS
)


def attr(value: Any, name: str, default=None):
    if isinstance(value, dict):
        return value.get(name, default)
    return getattr(value, name, default)


def enum_value(value: Any):
    return getattr(value, "value", value)


def candidate_public(
    candidate: Any,
    *,
    include_broker_scores: bool,
) -> dict:
    fields = PUBLIC_CANDIDATE_FIELDS + LIVE_ADDITIONAL_CANDIDATE_FIELDS
    data = {
        name: enum_value(attr(candidate, name))
        for name in fields
    }

    sso = normalize_sso_context(
        data.get("ssnamenr"),
        data.get("ssdistnr"),
        data.get("ssmagnr"),
    )
    data["ssnamenr"] = sso["designation"]
    data["ssdistnr"] = sso["distance_arcsec"]
    data["ssmagnr"] = sso["magnitude"]
    data["sso_context"] = {
        "schema_version": sso["schema_version"],
        "state": sso["state"],
        "limitation_codes": sso["limitation_codes"],
        "provenance": sso["provenance"],
    }

    if not include_broker_scores:
        data.pop("drb", None)
        data.pop("rb", None)

    return {key: value for key, value in data.items() if value is not None}


FORCED_PHOTOMETRY_CONTEXT_FIELDS = (
    "field", "ccdid", "qid", "pid", "rfid", "programid",
    "procstatus", "infobitssci", "sciinpseeing", "scisigpix",
    "zpdiff", "zpmaginpsci",
)


HISTORY_NORMALIZATION_VERSION = "ztf-native-history-v1"
LEGACY_HISTORY_NORMALIZATION = "legacy-history-v0"
NATIVE_HISTORY_FIELDS = (
    "fid", "rcid", "forcediffimflux_dn", "forcediffimfluxunc_dn",
    "magzpsci", "magzpsciunc", "magzpscirms",
)


def _native_history_number(value: Any) -> float | int | None:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


def _native_history_integer(value: Any) -> int | None:
    number = _native_history_number(value)
    return int(number) if number is not None and number == int(number) and abs(number) <= 2**53 - 1 else None


def _normalize_history_band(band: Any, fid: int | None):
    mapped = {1: "g", 2: "r", 3: "i"}.get(fid)
    if band is None or isinstance(band, str) and band.strip().lower() in {"", "null", "none", "nan"}:
        return mapped
    normalized = band.strip().lower() if isinstance(band, str) else None
    if normalized in {"g", "r", "i"}:
        return None if mapped is not None and normalized != mapped else normalized
    return band if mapped is None else None


def photometry_row(point: Any, *, source: str = "history", history_normalization: str = HISTORY_NORMALIZATION_VERSION) -> dict:
    jd = float(attr(point, "jd"))
    row = {
        "time": jd,
        "band": enum_value(attr(point, "band")),
        "magpsf": attr(point, "magpsf"),
        "sigmapsf": attr(point, "sigmapsf"),
        "diffmaglim": attr(point, "diffmaglim"),
        "isdiffpos": attr(point, "isdiffpos"),
        "psfFlux": attr(point, "psfFlux"),
        "psfFluxErr": attr(point, "psfFluxErr"),
        "snr": attr(point, "snr"),
    }
    row.update(
        {
            name: enum_value(attr(point, name))
            for name in FORCED_PHOTOMETRY_CONTEXT_FIELDS
        }
    )
    if history_normalization == LEGACY_HISTORY_NORMALIZATION:
        return row
    if history_normalization != HISTORY_NORMALIZATION_VERSION:
        raise ValueError("HISTORY_NORMALIZATION_INVALID")
    fid = _native_history_integer(attr(point, "fid"))
    rcid = _native_history_integer(attr(point, "rcid"))
    row["fid"] = fid if fid is not None and 1 <= fid <= 3 else None
    row["rcid"] = rcid if rcid is not None and 0 <= rcid <= 63 else None
    row["band"] = _normalize_history_band(row["band"], row["fid"])
    # Native fp_hists flux is in detector DN, not the unspecified legacy flux.
    row["forcediffimflux_dn"] = _native_history_number(attr(point, "forcediffimflux")) if source == "forced" else None
    uncertainty = _native_history_number(attr(point, "forcediffimfluxunc")) if source == "forced" else None
    row["forcediffimfluxunc_dn"] = uncertainty if uncertainty is not None and uncertainty > 0 else None
    for name in ("magzpsci", "magzpsciunc", "magzpscirms"):
        row[name] = _native_history_number(attr(point, name))
    return row


def reduced_crossmatches() -> dict:
    return {
        "available": False,
        "reason_code": "CURRENT_CROSS_MATCHES_EXCLUDED_NOT_AS_OF_TRIGGER",
    }
