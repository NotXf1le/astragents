from __future__ import annotations

import math
from typing import Any, Iterable

import numpy as np

from .ztf_context import normalize_sso_context


DETECTION_RULE_VERSION = "ztf-alert-positive-v1"
MOTION_MODEL_VERSION = "astrometric-h0-h1-v1"
LIVE_MOTION_MODEL_VERSION = "astrometric-h0-h1-live-v4"
MOTION_ELIGIBILITY_RULE_VERSION = "ztf-valid-alert-astrometry-v1"
POSITION_UNCERTAINTY_POLICY_VERSION = "ztf-position-covariance-v3"
ALERT_POSITION_COVARIANCE_VERSION = "ztf-alert-derived-position-covariance-v1"
ZTF_PIXEL_SCALE_ARCSEC_PER_PX = 1.01
ZTF_ASTROMETRIC_FRAME_FLOOR_ARCSEC = 0.085
GAUSSIAN_FWHM_TO_SIGMA = 2.3548200450309493
POSITION_UNCERTAINTY_ORIGINS = {
    "MEASURED",
    "DERIVED",
    "CONFIG_DEFAULT",
    "UNKNOWN",
}
EMBEDDED_CONTEXT_FIELD_MAP = {
    "ranr": "reference_source_ra_deg",
    "decnr": "reference_source_dec_deg",
    "distnr": "reference_source_distance_px",
    "magnr": "reference_source_magnitude",
    "sigmagnr": "reference_source_magnitude_uncertainty",
    "chinr": "reference_source_chi",
    "sharpnr": "reference_source_sharpness",
    "distpsnr1": "nearest_ps1_source_distance_arcsec",
    "sgscore1": "nearest_ps1_source_star_galaxy_score",
    "sgmag1": "nearest_ps1_source_g_mag",
    "srmag1": "nearest_ps1_source_r_mag",
    "simag1": "nearest_ps1_source_i_mag",
    "szmag1": "nearest_ps1_source_z_mag",
    "distpsnr2": "second_ps1_source_distance_arcsec",
    "sgscore2": "second_ps1_source_star_galaxy_score",
    "sgmag2": "second_ps1_source_g_mag",
    "srmag2": "second_ps1_source_r_mag",
    "simag2": "second_ps1_source_i_mag",
    "szmag2": "second_ps1_source_z_mag",
    "distpsnr3": "third_ps1_source_distance_arcsec",
    "sgscore3": "third_ps1_source_star_galaxy_score",
    "sgmag3": "third_ps1_source_g_mag",
    "srmag3": "third_ps1_source_r_mag",
    "simag3": "third_ps1_source_i_mag",
    "szmag3": "third_ps1_source_z_mag",
    "neargaia": "nearest_gaia_dr1_source_distance_arcsec",
    "maggaia": "nearest_gaia_dr1_source_g_mag",
    "neargaiabright": "nearest_bright_gaia_source_distance_arcsec",
    "maggaiabright": "nearest_bright_gaia_source_g_mag",
}


def value(obj: Any, name: str, default=None):
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def enum_value(raw: Any):
    """Return the wire value for Enum-like provider fields."""
    return getattr(raw, "value", raw)


def finite_float(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        result = float(raw)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def integer(raw: Any) -> int | None:
    if raw is None or raw == "":
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def positive_difference(raw: Any) -> bool | None:
    if raw is True or raw == 1:
        return True
    if raw is False or raw == 0:
        return False
    if isinstance(raw, str):
        normalized = raw.strip().lower()
        if normalized in {"t", "true", "1", "+", "positive"}:
            return True
        if normalized in {"f", "false", "0", "-", "negative"}:
            return False
    return None


def psf_snr(point: Any) -> float | None:
    for name in ("snr_psf", "snr"):
        result = finite_float(value(point, name))
        if result is not None:
            return abs(result)
    sigmapsf = finite_float(value(point, "sigmapsf"))
    if sigmapsf is not None and sigmapsf > 0:
        return 1.0857362047581296 / sigmapsf
    flux = finite_float(value(point, "psfFlux"))
    flux_error = finite_float(value(point, "psfFluxErr"))
    if flux is not None and flux_error is not None and flux_error > 0:
        return abs(flux / flux_error)
    return None


def derive_alert_position_covariance(candidate: Any) -> dict | None:
    """Derive a conservative tangent-plane covariance from ZTF alert measurements.

    This is a fallback for valid positive alerts when the native PSF/WCS fit is
    unavailable. It uses only measurements produced by the ZTF alert pipeline;
    independently recentered cutouts never enter the calculation.
    """
    profile_widths = [
        width
        for name in ("aimage", "bimage")
        if (width := finite_float(value(candidate, name))) is not None and width > 0
    ]
    if profile_widths:
        width_sigma_px = max(profile_widths)
    else:
        fwhm_px = finite_float(value(candidate, "fwhm"))
        if fwhm_px is None or fwhm_px <= 0:
            return None
        width_sigma_px = fwhm_px / GAUSSIAN_FWHM_TO_SIGMA

    snr = psf_snr(candidate)
    if snr is None or snr <= 0:
        return None

    reduced_chi2 = finite_float(value(candidate, "chipsf"))
    fit_inflation = math.sqrt(max(reduced_chi2, 1.0)) if reduced_chi2 is not None else 1.0
    centroid_sigma_arcsec = (
        width_sigma_px * ZTF_PIXEL_SCALE_ARCSEC_PER_PX / snr * fit_inflation
    )
    position_sigma_arcsec = math.hypot(
        centroid_sigma_arcsec,
        ZTF_ASTROMETRIC_FRAME_FLOOR_ARCSEC,
    )
    if not math.isfinite(position_sigma_arcsec) or position_sigma_arcsec <= 0:
        return None

    variance_arcsec2 = position_sigma_arcsec**2
    return {
        "position_uncertainty_arcsec": position_sigma_arcsec,
        "position_uncertainty_origin": "DERIVED",
        "position_uncertainty_provenance": ALERT_POSITION_COVARIANCE_VERSION,
        "position_sigma_ra_cosdec_arcsec": position_sigma_arcsec,
        "position_sigma_dec_arcsec": position_sigma_arcsec,
        "position_correlation": 0.0,
        "position_covariance_arcsec2": [
            [variance_arcsec2, 0.0],
            [0.0, variance_arcsec2],
        ],
    }


def validate_positive_detection(row: dict, rule: dict | None = None) -> tuple[bool, list[str]]:
    rule = rule or {}
    reasons: list[str] = []
    if integer(row.get("candid")) is None:
        reasons.append("missing_candid")
    if positive_difference(row.get("isdiffpos")) is not True:
        reasons.append("not_positive_subtraction")
    if finite_float(row.get("magpsf")) is None:
        reasons.append("missing_magpsf")
    sigmapsf = finite_float(row.get("sigmapsf"))
    if sigmapsf is None or sigmapsf <= 0:
        reasons.append("invalid_sigmapsf")
    snr = finite_float(row.get("snr_psf"))
    if snr is None or snr < float(rule.get("minimum_snr_psf", 5.0)):
        reasons.append("snr_below_threshold")
    nbad = integer(row.get("nbad"))
    if nbad is None and rule.get("require_nbad", True):
        reasons.append("missing_nbad_quality_metric")
    elif nbad is not None and nbad > int(rule.get("maximum_nbad", 0)):
        reasons.append("bad_pixels_in_center")
    edge = finite_float(row.get("mindtoedge_px"))
    if edge is None and rule.get("require_mindtoedge", True):
        reasons.append("missing_edge_distance_quality_metric")
    elif edge is not None and edge < float(rule.get("minimum_mindtoedge_px", 10.0)):
        reasons.append("too_close_to_image_edge")
    drb = finite_float(row.get("drb"))
    if drb is not None and drb < float(rule.get("minimum_drb_when_available", 0.5)):
        reasons.append("drb_below_threshold")
    masked = finite_float(row.get("masked_fraction_center_5x5"))
    if masked is not None and masked > float(rule.get("maximum_masked_fraction_center_5x5", 0.0)):
        reasons.append("masked_candidate_pixels")
    return not reasons, reasons


def detection_row(
    point: Any,
    *,
    candid: Any = None,
    rule: dict | None = None,
) -> dict:
    jd = finite_float(value(point, "jd"))
    band = enum_value(value(point, "band"))
    row = {
        "time": jd,
        "jd": jd,
        "band": band or {1: "g", 2: "r", 3: "i"}.get(integer(value(point, "fid"))),
        "candid": integer(value(point, "candid", candid)),
        "pid": integer(value(point, "pid")),
        "field": integer(value(point, "field")),
        "rcid": integer(value(point, "rcid")),
        "magpsf": finite_float(value(point, "magpsf")),
        "sigmapsf": finite_float(value(point, "sigmapsf")),
        "diffmaglim": finite_float(value(point, "diffmaglim")),
        "isdiffpos": positive_difference(value(point, "isdiffpos")),
        "psfFlux": finite_float(value(point, "psfFlux")),
        "psfFluxErr": finite_float(value(point, "psfFluxErr")),
        "snr_psf": psf_snr(point),
        "nbad": integer(value(point, "nbad")),
        "nneg": integer(value(point, "nneg")),
        "mindtoedge_px": finite_float(value(point, "mindtoedge")),
        "drb": finite_float(value(point, "drb")),
        "drb_version": value(point, "drbversion") or value(point, "drb_version"),
        "quality_rule_version": DETECTION_RULE_VERSION,
    }
    valid, reasons = validate_positive_detection(row, rule)
    row["valid_alert_positive_detection"] = valid
    row["quality_rejection_reasons"] = ";".join(reasons) if reasons else None
    return row


def image_metrics(data: np.ndarray) -> dict:
    pixels = np.asarray(data, dtype=np.float32)
    mask = ~np.isfinite(pixels)
    height, width = pixels.shape
    center_y = (height - 1) / 2.0
    center_x = (width - 1) / 2.0
    y0 = max(0, int(round(center_y)) - 2)
    y1 = min(height, y0 + 5)
    x0 = max(0, int(round(center_x)) - 2)
    x1 = min(width, x0 + 5)
    finite = pixels[~mask]
    background = float(np.median(finite)) if finite.size else 0.0
    weights = np.where(mask, 0.0, np.abs(pixels - background)).astype(float)
    total = float(weights.sum())
    if total > 0:
        yy, xx = np.indices(pixels.shape, dtype=float)
        centroid_dx = float((weights * xx).sum() / total - center_x)
        centroid_dy = float((weights * yy).sum() / total - center_y)
    else:
        centroid_dx = None
        centroid_dy = None
    positive = float(np.where(mask, 0.0, np.clip(pixels - background, 0, None)).sum())
    negative = float(np.where(mask, 0.0, np.clip(background - pixels, 0, None)).sum())
    denominator = positive + negative
    return {
        "centroid_dx_px": centroid_dx,
        "centroid_dy_px": centroid_dy,
        "centroid_offset_px": (
            float(math.hypot(centroid_dx, centroid_dy))
            if centroid_dx is not None and centroid_dy is not None
            else None
        ),
        "dipole_score": (2.0 * min(positive, negative) / denominator) if denominator > 0 else None,
        "masked_fraction": float(mask.mean()),
        "masked_fraction_stamp": float(mask.mean()),
        "masked_fraction_center_5x5": float(mask[y0:y1, x0:x1].mean()),
        "bad_pixel_count_stamp": int(mask.sum()),
        "bad_pixel_count_center_5x5": int(mask[y0:y1, x0:x1].sum()),
    }


def epoch_metric_row(
    alert: Any,
    *,
    epoch_id: str,
    first_ra_deg: float | None,
    first_dec_deg: float | None,
    render_metrics: dict | None = None,
    position_measurement: dict | None = None,
) -> dict:
    candidate = value(alert, "candidate")
    ra = finite_float(value(candidate, "ra"))
    dec = finite_float(value(candidate, "dec"))
    dra = None
    ddec = None
    if ra is not None and dec is not None and first_ra_deg is not None and first_dec_deg is not None:
        dra = (ra - first_ra_deg) * math.cos(math.radians(first_dec_deg)) * 3600.0
        ddec = (dec - first_dec_deg) * 3600.0
    metrics = render_metrics or {}
    position = position_measurement or {}
    sso_context = normalize_sso_context(
        value(candidate, "ssnamenr"),
        value(candidate, "ssdistnr"),
        value(candidate, "ssmagnr"),
    )
    row = {
        "epoch_id": epoch_id,
        "candid": integer(value(alert, "candid", value(candidate, "candid"))),
        "jd": finite_float(value(candidate, "jd")),
        "band": value(candidate, "band") or {1: "g", 2: "r", 3: "i"}.get(integer(value(candidate, "fid"))),
        "isdiffpos": positive_difference(value(candidate, "isdiffpos")),
        "ra_deg": ra,
        "dec_deg": dec,
        "dra_arcsec": dra,
        "ddec_arcsec": ddec,
        # ZTF alerts have no generic candidate.sigpos. Live prefers a covariance
        # measured from immutable native IRSA products and may otherwise use the
        # versioned alert-measurement fallback; unavailable evidence stays null.
        "position_uncertainty_arcsec": finite_float(position.get("position_uncertainty_arcsec")),
        "position_uncertainty_origin": position.get("position_uncertainty_origin") or "UNKNOWN",
        "position_uncertainty_provenance": position.get("position_uncertainty_provenance"),
        "position_sigma_ra_cosdec_arcsec": finite_float(position.get("position_sigma_ra_cosdec_arcsec")),
        "position_sigma_dec_arcsec": finite_float(position.get("position_sigma_dec_arcsec")),
        "position_correlation": finite_float(position.get("position_correlation")),
        "position_covariance_arcsec2": position.get("position_covariance_arcsec2"),
        "magpsf": finite_float(value(candidate, "magpsf")),
        "sigmapsf": finite_float(value(candidate, "sigmapsf")),
        "snr_psf": psf_snr(candidate),
        "fwhm_px": finite_float(value(candidate, "fwhm")),
        "elong": finite_float(value(candidate, "elong")),
        "chipsf": finite_float(value(candidate, "chipsf")),
        "nneg": integer(value(candidate, "nneg")),
        "nbad": integer(value(candidate, "nbad")),
        "mindtoedge_px": finite_float(value(candidate, "mindtoedge")),
        "drb": finite_float(value(candidate, "drb")),
        "drb_version": value(candidate, "drbversion") or value(candidate, "drb_version"),
        **{
            metric_field: finite_float(value(candidate, candidate_field))
            for candidate_field, metric_field in EMBEDDED_CONTEXT_FIELD_MAP.items()
        },
        "ssdistnr_arcsec": sso_context["distance_arcsec"],
        "ssnamenr": sso_context["designation"],
        "sso_context_state": sso_context["state"],
        "sso_limitation_codes": ";".join(sso_context["limitation_codes"]) or None,
        "centroid_dx_px": metrics.get("centroid_dx_px"),
        "centroid_dy_px": metrics.get("centroid_dy_px"),
        "centroid_offset_px": metrics.get("centroid_offset_px"),
        "psf_fit_chi2": finite_float(value(candidate, "chipsf")),
        "dipole_score": metrics.get("dipole_score"),
        "masked_fraction": metrics.get("masked_fraction"),
        "masked_fraction_center_5x5": metrics.get("masked_fraction_center_5x5"),
        "masked_fraction_stamp": metrics.get("masked_fraction_stamp"),
        "bad_pixel_count_center_5x5": metrics.get("bad_pixel_count_center_5x5"),
        "bad_pixel_count_stamp": metrics.get("bad_pixel_count_stamp"),
    }
    return row


def fit_astrometric_motion(
    rows: Iterable[dict],
    *,
    default_uncertainty_arcsec: float = 0.5,
    minimum_motion_arcsec_per_day: float = 0.3,
    minimum_delta_bic: float = 6.0,
    enforce_epoch_eligibility: bool = False,
    uncertainty_policy_version: str = POSITION_UNCERTAINTY_POLICY_VERSION,
) -> dict:
    usable: list[dict] = []
    default_uncertainty_used = False
    unvalidated_uncertainty_used = False
    invalid_covariance_used = False
    eligible_candids: list[str] = []
    excluded_epochs: list[dict] = []
    astrometric_inputs: list[dict] = []
    for row in rows:
        if enforce_epoch_eligibility:
            reason_codes = []
            candid_raw = row.get("candid")
            candid = str(candid_raw) if candid_raw is not None else None
            if row.get("valid_alert_positive_detection") is not True:
                reason_codes.append("INVALID_ALERT_POSITIVE_DETECTION")
            if candid is None or not candid.isdecimal():
                reason_codes.append("MISSING_CANDID")
            if positive_difference(row.get("isdiffpos")) is not True:
                reason_codes.append("NOT_POSITIVE_SUBTRACTION")
            for field, code in (
                ("jd", "NONFINITE_JD"),
                ("ra_deg", "NONFINITE_RA_DEG"),
                ("dec_deg", "NONFINITE_DEC_DEG"),
            ):
                if finite_float(row.get(field)) is None:
                    reason_codes.append(code)
            if finite_float(row.get("dra_arcsec")) is None or finite_float(row.get("ddec_arcsec")) is None:
                reason_codes.append("NONFINITE_RELATIVE_ASTROMETRY")
            if reason_codes:
                excluded_epochs.append({
                    "epoch_id": str(row.get("epoch_id")),
                    "candid": candid,
                    "reason_codes": reason_codes,
                })
                continue
        jd = finite_float(row.get("jd"))
        dra = finite_float(row.get("dra_arcsec"))
        ddec = finite_float(row.get("ddec_arcsec"))
        if jd is None or dra is None or ddec is None:
            continue
        uncertainty = finite_float(row.get("position_uncertainty_arcsec"))
        uncertainty_origin = str(row.get("position_uncertainty_origin") or "UNKNOWN")
        if uncertainty_origin not in POSITION_UNCERTAINTY_ORIGINS:
            uncertainty_origin = "UNKNOWN"
        uncertainty_provenance = row.get("position_uncertainty_provenance")
        raw_covariance = row.get("position_covariance_arcsec2")
        covariance = None
        if raw_covariance is not None:
            try:
                candidate_covariance = np.asarray(raw_covariance, dtype=float)
                candidate_covariance = (candidate_covariance + candidate_covariance.T) / 2.0
                if (
                    candidate_covariance.shape != (2, 2)
                    or not np.all(np.isfinite(candidate_covariance))
                    or float(np.min(np.linalg.eigvalsh(candidate_covariance))) <= 0
                ):
                    raise ValueError("position covariance is not finite positive definite")
                covariance = candidate_covariance
            except (TypeError, ValueError, np.linalg.LinAlgError):
                invalid_covariance_used = True
        if covariance is not None and uncertainty_origin in {"MEASURED", "DERIVED"}:
            covariance_uncertainty = math.sqrt(float(np.max(np.linalg.eigvalsh(covariance))))
            if uncertainty is None or uncertainty <= 0:
                uncertainty = covariance_uncertainty
            elif not math.isclose(uncertainty, covariance_uncertainty, rel_tol=1e-6, abs_tol=1e-9):
                covariance = None
                invalid_covariance_used = True
        if uncertainty is None or uncertainty <= 0 or (
            raw_covariance is not None and covariance is None
        ):
            uncertainty = default_uncertainty_arcsec
            uncertainty_origin = "CONFIG_DEFAULT"
            uncertainty_provenance = uncertainty_policy_version
            covariance = np.diag([uncertainty**2, uncertainty**2])
            default_uncertainty_used = True
        elif uncertainty_origin not in {"MEASURED", "DERIVED"}:
            unvalidated_uncertainty_used = True
            covariance = np.diag([uncertainty**2, uncertainty**2])
        elif covariance is None:
            # Backward-compatible support for typed scalar uncertainties. New
            # native ZTF measurements always carry the full 2x2 covariance.
            covariance = np.diag([uncertainty**2, uncertainty**2])
        epoch_id = str(row.get("epoch_id"))
        candid = str(row.get("candid")) if row.get("candid") is not None else None
        usable.append({
            "epoch_id": epoch_id,
            "candid": candid,
            "jd": jd,
            "dra": dra,
            "ddec": ddec,
            "uncertainty": uncertainty,
            "covariance": covariance,
        })
        if candid is not None:
            eligible_candids.append(candid)
        astrometric_inputs.append({
            "epoch_id": epoch_id,
            "candid": candid,
            "position_uncertainty_arcsec": uncertainty,
            "position_uncertainty_origin": uncertainty_origin,
            "position_uncertainty_provenance": uncertainty_provenance,
            "position_covariance_arcsec2": covariance.tolist(),
        })
    base = {
        "schema_version": "1.0",
        "model_version": LIVE_MOTION_MODEL_VERSION if enforce_epoch_eligibility else MOTION_MODEL_VERSION,
        "input_epochs": [item["epoch_id"] for item in usable],
        "input_summary": {
            "epoch_count": len(usable),
            "time_baseline_days": None,
            "default_position_uncertainty_used": default_uncertainty_used,
            "h1_residual_degrees_of_freedom": None,
        },
        "limitations": [
            "FEWER_THAN_THREE_ASTROMETRIC_EPOCHS"
            if len(usable) < 3
            else None,
            "DEFAULT_POSITION_UNCERTAINTY_USED"
            if default_uncertainty_used
            else None,
            "UNVALIDATED_POSITION_UNCERTAINTY_ORIGIN"
            if unvalidated_uncertainty_used
            else None,
            "INVALID_POSITION_COVARIANCE_FALLBACK_USED"
            if invalid_covariance_used
            else None,
        ],
        "classification": "unresolved",
        "parameters": {
            "reference_jd": None,
            "mu_ra_arcsec_per_day": None,
            "mu_dec_arcsec_per_day": None,
            "speed_arcsec_per_day": None,
            "mu_ra_uncertainty": None,
            "mu_dec_uncertainty": None,
            "speed_uncertainty": None,
        },
        "fit_quality": {
            "h0_chi2": None,
            "h0_dof": None,
            "h0_bic": None,
            "h1_chi2": None,
            "h1_dof": None,
            "h1_bic": None,
            "delta_bic_h0_minus_h1": None,
        },
        "reason": "fewer_than_two_astrometric_epochs",
    }
    if enforce_epoch_eligibility:
        base.update({
            "eligibility_rule_version": MOTION_ELIGIBILITY_RULE_VERSION,
            "uncertainty_policy_version": uncertainty_policy_version,
            "reliability": "LIMITED",
            "astrometric_inputs": astrometric_inputs,
        })
        base["input_summary"].update({
            "eligible_candids": eligible_candids,
            "excluded_candids": [item["candid"] for item in excluded_epochs if item["candid"] is not None],
            "excluded_epochs": excluded_epochs,
        })
    if len(usable) < 2:
        base["limitations"] = [item for item in base["limitations"] if item]
        return base
    reference_jd = float(usable[0]["jd"])
    times = np.asarray([float(item["jd"]) - reference_jd for item in usable], dtype=float)
    observed = np.asarray(
        [[float(item["dra"]), float(item["ddec"])] for item in usable],
        dtype=float,
    ).reshape(-1)
    weight = np.zeros((2 * len(usable), 2 * len(usable)), dtype=float)
    for index, item in enumerate(usable):
        block = np.linalg.inv(item["covariance"])
        weight[2 * index : 2 * index + 2, 2 * index : 2 * index + 2] = block

    design_h0 = np.zeros((2 * len(usable), 2), dtype=float)
    design_h1 = np.zeros((2 * len(usable), 4), dtype=float)
    for index, time in enumerate(times):
        design_h0[2 * index] = [1.0, 0.0]
        design_h0[2 * index + 1] = [0.0, 1.0]
        design_h1[2 * index] = [1.0, time, 0.0, 0.0]
        design_h1[2 * index + 1] = [0.0, 0.0, 1.0, time]

    def fit_model(design: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
        normal = design.T @ weight @ design
        parameter_covariance = np.linalg.pinv(normal)
        parameters = parameter_covariance @ design.T @ weight @ observed
        residual = observed - design @ parameters
        chi2 = float(residual.T @ weight @ residual)
        return parameters, parameter_covariance, chi2

    _h0_parameters, _h0_covariance, h0_chi2 = fit_model(design_h0)
    h1_parameters, h1_parameter_covariance, h1_chi2 = fit_model(design_h1)
    mu_ra = float(h1_parameters[1])
    mu_dec = float(h1_parameters[3])
    ra_uncertainty = float(math.sqrt(max(h1_parameter_covariance[1, 1], 0.0)))
    dec_uncertainty = float(math.sqrt(max(h1_parameter_covariance[3, 3], 0.0)))
    slope_covariance = float(h1_parameter_covariance[1, 3])
    speed = float(math.hypot(mu_ra, mu_dec))
    if speed > 0:
        speed_variance = (
            mu_ra**2 * h1_parameter_covariance[1, 1]
            + mu_dec**2 * h1_parameter_covariance[3, 3]
            + 2.0 * mu_ra * mu_dec * slope_covariance
        ) / speed**2
        speed_uncertainty = float(math.sqrt(max(float(speed_variance), 0.0)))
    else:
        speed_uncertainty = float(
            math.sqrt(max(float(np.trace(h1_parameter_covariance[np.ix_([1, 3], [1, 3])])), 0.0))
        )
    observations = 2 * len(usable)
    time_baseline_days = float(np.max(times) - np.min(times))
    h1_residual_dof = max(0, observations - 4)
    h0_bic = h0_chi2 + 2 * math.log(observations)
    h1_bic = h1_chi2 + 4 * math.log(observations)
    delta_bic = h0_bic - h1_bic
    significance = speed / speed_uncertainty if speed_uncertainty > 0 else math.inf
    max_offset = float(
        np.max(np.hypot(
            [float(item["dra"]) for item in usable],
            [float(item["ddec"]) for item in usable],
        ))
    )
    if delta_bic >= minimum_delta_bic and speed >= minimum_motion_arcsec_per_day and significance >= 3:
        classification = "moving_supported"
        reason = "linear_motion_preferred"
    elif max_offset <= max(default_uncertainty_arcsec * 3, 1.5) and delta_bic <= minimum_delta_bic:
        classification = "stationary_supported"
        reason = "stationary_model_not_disfavored"
    else:
        classification = "unresolved"
        reason = "motion_model_inconclusive"
    base.update(
        {
            "classification": classification,
            "input_summary": {
                "epoch_count": len(usable),
                "time_baseline_days": time_baseline_days,
                "default_position_uncertainty_used": default_uncertainty_used,
                "h1_residual_degrees_of_freedom": h1_residual_dof,
            },
            "limitations": [
                code
                for code, present in (
                    ("FEWER_THAN_THREE_ASTROMETRIC_EPOCHS", len(usable) < 3),
                    ("INSUFFICIENT_H1_RESIDUAL_DEGREES_OF_FREEDOM", h1_residual_dof <= 0),
                    ("DEFAULT_POSITION_UNCERTAINTY_USED", default_uncertainty_used),
                    ("UNVALIDATED_POSITION_UNCERTAINTY_ORIGIN", unvalidated_uncertainty_used),
                    ("INVALID_POSITION_COVARIANCE_FALLBACK_USED", invalid_covariance_used),
                    ("INADEQUATE_TIME_BASELINE", time_baseline_days <= 0),
                )
                if present
            ],
            "parameters": {
                "reference_jd": reference_jd,
                "mu_ra_arcsec_per_day": mu_ra,
                "mu_dec_arcsec_per_day": mu_dec,
                "speed_arcsec_per_day": speed,
                "mu_ra_uncertainty": ra_uncertainty,
                "mu_dec_uncertainty": dec_uncertainty,
                "speed_uncertainty": speed_uncertainty,
            },
            "fit_quality": {
                "h0_chi2": h0_chi2,
                "h0_dof": max(0, observations - 2),
                "h0_bic": h0_bic,
                "h1_chi2": h1_chi2,
                "h1_dof": h1_residual_dof,
                "h1_bic": h1_bic,
                "delta_bic_h0_minus_h1": delta_bic,
            },
            "reason": reason,
        }
    )
    if enforce_epoch_eligibility:
        base["input_summary"].update({
            "eligible_candids": eligible_candids,
            "excluded_candids": [item["candid"] for item in excluded_epochs if item["candid"] is not None],
            "excluded_epochs": excluded_epochs,
        })
        base["reliability"] = "LIMITED" if base["limitations"] else "VALID"
    return base
