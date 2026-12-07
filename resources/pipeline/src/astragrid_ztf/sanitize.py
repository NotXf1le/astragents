from __future__ import annotations

from typing import Any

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


def photometry_row(point: Any) -> dict:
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
    return row


def reduced_crossmatches() -> dict:
    return {
        "available": False,
        "reason_code": "CURRENT_CROSS_MATCHES_EXCLUDED_NOT_AS_OF_TRIGGER",
    }
