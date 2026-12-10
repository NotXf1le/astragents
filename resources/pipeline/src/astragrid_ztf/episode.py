from __future__ import annotations

import math
from statistics import median
from typing import Any, Iterable

from .identifiers import canonical_candid


EPISODE_SUMMARY_VERSION = "live-episode-model-comparison-v4"


def _finite(value: Any) -> float | None:
    if isinstance(value, bool) or value is None or value == "":
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None



def _row_jd(row: dict[str, Any]) -> float | None:
    for field in ("time", "jd"):
        value = _finite(row.get(field))
        if value is not None:
            return value
    return None

def _truth(value: Any) -> bool | None:
    if value is True or value == 1:
        return True
    if value is False or value == 0:
        return False
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "t", "1", "+", "positive"}:
            return True
        if normalized in {"false", "f", "0", "-", "negative"}:
            return False
    return None


def _sample(row: dict[str, Any]) -> dict[str, Any] | None:
    candid = canonical_candid(row.get("candid"), allow_missing=True)
    jd = _finite(row.get("jd", row.get("time")))
    band = str(row.get("band") or "").strip()
    magnitude = _finite(row.get("magpsf"))
    magnitude_uncertainty = _finite(row.get("sigmapsf"))
    flux = _finite(row.get("psfFlux"))
    flux_uncertainty = _finite(row.get("psfFluxErr"))
    if (
        candid is None or jd is None or not band
        or magnitude is None or magnitude_uncertainty is None or magnitude_uncertainty <= 0
        or _truth(row.get("isdiffpos")) is not True
        or _truth(row.get("valid_alert_positive_detection")) is not True
    ):
        return None
    if flux_uncertainty is not None and flux_uncertainty <= 0:
        flux_uncertainty = None
    return {
        "candid": candid,
        "jd": jd,
        "band": band,
        "magpsf": magnitude,
        "sigmapsf": magnitude_uncertainty,
        "psfFlux": flux,
        "psfFluxErr": flux_uncertainty,
    }


def _nominal_contrast(current: dict[str, Any], previous: dict[str, Any]) -> dict[str, Any]:
    delta_mag = float(current["magpsf"]) - float(previous["magpsf"])
    delta_mag_uncertainty = math.hypot(float(current["sigmapsf"]), float(previous["sigmapsf"]))
    result: dict[str, Any] = {
        "delta_mag": delta_mag,
        "delta_mag_uncertainty": delta_mag_uncertainty,
        "nominal_delta_mag_z": delta_mag / delta_mag_uncertainty if delta_mag_uncertainty > 0 else None,
        "uncertainty_scope": "REPORTED_RANDOM_ERRORS_ONLY",
    }
    values = tuple(_finite(row.get(key)) for row, key in (
        (current, "psfFlux"), (previous, "psfFlux"),
        (current, "psfFluxErr"), (previous, "psfFluxErr"),
    ))
    if all(value is not None for value in values):
        current_flux, previous_flux, current_error, previous_error = (float(value) for value in values)
        delta_flux = current_flux - previous_flux
        uncertainty = math.hypot(current_error, previous_error)
        result.update({
            "delta_flux": delta_flux,
            "delta_flux_uncertainty": uncertainty,
            "nominal_delta_flux_z": delta_flux / uncertainty if uncertainty > 0 else None,
            "uncertainty_scope_flux": "REPORTED_PIPELINE_ERRORS_ONLY",
        })
    else:
        result.update({
            "delta_flux": None,
            "delta_flux_uncertainty": None,
            "nominal_delta_flux_z": None,
            "uncertainty_scope_flux": "REPORTED_PIPELINE_ERRORS_ONLY",
        })
    return result


def _solve_linear_system(matrix: list[list[float]], vector: list[float]) -> list[float] | None:
    n = len(vector)
    augmented = [matrix[row][:] + [vector[row]] for row in range(n)]
    for column in range(n):
        pivot = max(range(column, n), key=lambda row: abs(augmented[row][column]))
        if abs(augmented[pivot][column]) < 1e-15:
            return None
        augmented[column], augmented[pivot] = augmented[pivot], augmented[column]
        scale = augmented[column][column]
        augmented[column] = [value / scale for value in augmented[column]]
        for row in range(n):
            if row == column:
                continue
            factor = augmented[row][column]
            augmented[row] = [
                value - factor * pivot_value
                for value, pivot_value in zip(augmented[row], augmented[column], strict=True)
            ]
    return [augmented[row][-1] for row in range(n)]


def _invert_matrix(matrix: list[list[float]]) -> list[list[float]] | None:
    size = len(matrix)
    columns: list[list[float]] = []
    for index in range(size):
        basis = [1.0 if row == index else 0.0 for row in range(size)]
        solution = _solve_linear_system(matrix, basis)
        if solution is None:
            return None
        columns.append(solution)
    return [[columns[column][row] for column in range(size)] for row in range(size)]


def _weighted_fit(
    xs: list[float], ys: list[float], sigmas: list[float], design: list[list[float]],
    *, model: str, parameter_count: int, extra: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    weights = [1.0 / sigma**2 for sigma in sigmas]
    columns = len(design[0])
    normal = [[0.0 for _ in range(columns)] for _ in range(columns)]
    rhs = [0.0 for _ in range(columns)]
    for row, y, weight in zip(design, ys, weights, strict=True):
        for i in range(columns):
            rhs[i] += weight * row[i] * y
            for j in range(columns):
                normal[i][j] += weight * row[i] * row[j]
    parameters = _solve_linear_system(normal, rhs)
    if parameters is None:
        return None
    covariance = _invert_matrix(normal)
    parameter_standard_errors = [
        math.sqrt(value) if value >= 0 else None
        for value in (covariance[index][index] for index in range(columns))
    ] if covariance is not None else [None for _ in range(columns)]
    predictions = [sum(coef * term for coef, term in zip(parameters, row, strict=True)) for row in design]
    chi_square = sum(((y - prediction) / sigma) ** 2 for y, prediction, sigma in zip(ys, predictions, sigmas, strict=True))
    log_likelihood = -0.5 * sum(
        ((y - prediction) / sigma) ** 2 + math.log(2.0 * math.pi * sigma**2)
        for y, prediction, sigma in zip(ys, predictions, sigmas, strict=True)
    )
    n = len(ys)
    dof = n - parameter_count
    return {
        "model": model,
        "parameter_count": parameter_count,
        "parameters": parameters,
        "parameter_standard_errors": parameter_standard_errors,
        "parameter_uncertainty_scope": "CONDITIONAL_ON_MODEL_FORM_AND_REPORTED_PIPELINE_ERRORS",
        "chi_square": chi_square,
        "degrees_of_freedom": dof,
        "reduced_chi_square": chi_square / dof if dof > 0 else None,
        "log_likelihood": log_likelihood,
        "bic": parameter_count * math.log(n) - 2.0 * log_likelihood,
        "residual_rms_flux": math.sqrt(sum((y - prediction) ** 2 for y, prediction in zip(ys, predictions, strict=True)) / n),
        **(extra or {}),
    }


def _temporal_model_comparison(samples: list[dict[str, Any]]) -> dict[str, Any]:
    usable = [
        row for row in sorted(samples, key=lambda item: (float(item["jd"]), str(item["candid"])))
        if _finite(row.get("psfFlux")) is not None and (_finite(row.get("psfFluxErr")) or 0) > 0
    ]
    if len(usable) < 2:
        return {
            "state": "INSUFFICIENT_SIGNED_FLUX_POINTS",
            "point_count": len(usable),
            "models": [],
            "selection_policy": "NO_AUTOMATIC_MODEL_SELECTION",
            "limitation_codes": ["PARAMETER_ERRORS_CONDITIONED_ON_REPORTED_PIPELINE_UNCERTAINTIES"],
        }
    origin = float(usable[-1]["jd"])
    xs = [float(row["jd"]) - origin for row in usable]
    ys = [float(row["psfFlux"]) for row in usable]
    sigmas = [float(row["psfFluxErr"]) for row in usable]
    models: list[dict[str, Any]] = []
    constant = _weighted_fit(xs, ys, sigmas, [[1.0] for _ in xs], model="CONSTANT", parameter_count=1)
    if constant:
        constant["parameter_names"] = ["flux"]
        models.append(constant)
    if len(usable) >= 3 and max(xs) > min(xs):
        linear = _weighted_fit(xs, ys, sigmas, [[1.0, x] for x in xs], model="LINEAR", parameter_count=2)
        if linear:
            linear["parameter_names"] = ["flux_at_trigger_epoch", "slope_flux_per_day"]
            models.append(linear)
    break_candidates: list[dict[str, Any]] = []
    if len(usable) >= 5:
        unique_xs = sorted(set(xs))
        for left, right in zip(unique_xs[1:-2], unique_xs[2:-1], strict=False):
            break_x = (left + right) / 2.0
            design = [[1.0, x, max(0.0, x - break_x)] for x in xs]
            fitted = _weighted_fit(
                xs, ys, sigmas, design,
                model="CONTINUOUS_ONE_BREAK",
                parameter_count=4,
                extra={"break_jd": origin + break_x, "break_offset_days_from_trigger": break_x},
            )
            if fitted:
                fitted["parameter_names"] = ["flux_at_trigger_epoch", "pre_break_slope", "slope_change"]
                break_candidates.append(fitted)
        if break_candidates:
            best = min(break_candidates, key=lambda item: float(item["bic"]))
            best["evaluated_break_candidate_count"] = len(break_candidates)
            best["break_jd_uncertainty"] = None
            best["breakpoint_uncertainty_scope"] = "NOT_ESTIMATED; GRID_SELECTED_BREAK_LOCATION"
            models.append(best)
    return {
        "state": "AVAILABLE",
        "point_count": len(usable),
        "first_jd": float(usable[0]["jd"]),
        "last_jd": float(usable[-1]["jd"]),
        "baseline_days": float(usable[-1]["jd"]) - float(usable[0]["jd"]),
        "input_scope": "ALL_QUALITY_SAME_BAND_SIGNED_FLUX_POINTS_THROUGH_TRIGGER",
        "uncertainty_scope": "REPORTED_PIPELINE_ERRORS_ONLY",
        "models": models,
        "selection_policy": "NO_AUTOMATIC_MODEL_SELECTION; LOWER_BIC_IS_DESCRIPTIVE_ONLY",
        "limitation_codes": [
            "PARAMETER_ERRORS_CONDITIONED_ON_REPORTED_PIPELINE_UNCERTAINTIES",
            *(["BREAKPOINT_LOCATION_UNCERTAINTY_NOT_ESTIMATED"]
              if any(model["model"] == "CONTINUOUS_ONE_BREAK" for model in models) else []),
        ],
    }


def _nearest_cross_band_color(samples: list[dict[str, Any]], trigger: dict[str, Any]) -> dict[str, Any]:
    trigger_jd = float(trigger["jd"])
    candidates = [row for row in samples if str(row["band"]) != str(trigger["band"]) and float(row["jd"]) <= trigger_jd]
    if not candidates:
        return {"state": "UNAVAILABLE", "reason_code": "NO_PRETRIGGER_CROSS_BAND_QUALITY_DETECTION"}
    other = min(candidates, key=lambda row: (trigger_jd - float(row["jd"]), str(row["band"]), str(row["candid"])))
    return {
        "state": "AVAILABLE_WITH_TIME_OFFSET",
        "color_label": f"{trigger['band']}-{other['band']}",
        "color_mag": float(trigger["magpsf"]) - float(other["magpsf"]),
        "color_uncertainty": math.hypot(float(trigger["sigmapsf"]), float(other["sigmapsf"])),
        "comparison_candid": str(other["candid"]),
        "comparison_jd": float(other["jd"]),
        "time_offset_days": trigger_jd - float(other["jd"]),
        "interpretation_scope": "OBSERVED_NON_SIMULTANEOUS_COLOR_WITHOUT_EXTINCTION_OR_K_CORRECTION",
    }


def _last_upper_limit(rows: Iterable[dict[str, Any]], *, band: str, trigger_jd: float) -> dict[str, Any] | None:
    values = [
        (jd, limit)
        for row in rows
        if (jd := _row_jd(row)) is not None
        and jd < trigger_jd and str(row.get("band") or "").strip() == band
        and (limit := _finite(row.get("diffmaglim"))) is not None
    ]
    if not values:
        return None
    jd, limit = max(values)
    return {"jd": jd, "diffmaglim": limit, "days_before_trigger": trigger_jd - jd, "interpretation": "OBSERVATIONAL_LIMIT_NOT_A_DETECTION"}


def _forced_context(rows: Iterable[dict[str, Any]], *, band: str, trigger_jd: float) -> dict[str, Any]:
    selected: list[dict[str, Any]] = []
    signs: list[bool] = []
    signed_flux_count = 0
    for row in rows:
        jd = _row_jd(row)
        if jd is None or jd > trigger_jd or str(row.get("band") or "").strip() != band:
            continue
        selected.append(row)
        flux = _finite(row.get("psfFlux"))
        if flux is not None:
            signed_flux_count += 1
            signs.append(flux >= 0)
        else:
            sign = _truth(row.get("isdiffpos"))
            if sign is not None:
                signs.append(sign)
    native_pairs = [row for row in selected if _finite(row.get("forcediffimflux_dn")) is not None and (_finite(row.get("forcediffimfluxunc_dn")) or 0) > 0]
    reference_fields = ("field", "ccdid", "qid", "rfid")
    complete_reference = [row for row in selected if all(row.get(field) not in (None, "") for field in reference_fields)]
    partial_reference = [row for row in selected if any(row.get(field) not in (None, "") for field in reference_fields)]
    reference_groups = {tuple(str(row.get(field)) for field in reference_fields) for row in complete_reference}
    quality_fields = ("procstatus", "infobitssci")
    complete_quality = [row for row in selected if all(row.get(field) not in (None, "") for field in quality_fields)]
    reference_state = "COMPLETE" if selected and len(complete_reference) == len(selected) else "PARTIAL" if partial_reference else "UNAVAILABLE"
    quality_metadata_state = "PRESENT_UNAPPLIED" if selected and len(complete_quality) == len(selected) else "PARTIAL_UNAPPLIED" if complete_quality else "UNAVAILABLE"
    return {
        "same_band_measurement_count": len(selected),
        "positive_difference_count": sum(signs) if signs else None,
        "negative_difference_count": sum(not value for value in signs) if signs else None,
        "signed_flux_measurement_count": signed_flux_count,
        **({"native_dn_flux_pair_count": len(native_pairs)} if native_pairs else {}),
        "sign_state": "DERIVED_FROM_SIGNED_FLUX_OR_EXPLICIT_SIGN" if signs else "UNAVAILABLE",
        "reference_group_state": reference_state,
        "reference_group_count": len(reference_groups) if reference_groups else None,
        "quality_metadata_state": quality_metadata_state,
        "quality_state": "LIMITED_NO_VALIDATED_REFERENCE_AND_QUALITY_POLICY",
        "scientific_use": "CONTEXT_ONLY_UNTIL_REFERENCE_AND_QUALITY_QUALIFIED",
    }


def build_episode_summary(
    detection_rows: list[dict[str, Any]],
    nondetection_rows: list[dict[str, Any]],
    forced_rows: list[dict[str, Any]],
    *,
    trigger_candid: str,
    trigger_jd: float,
) -> dict[str, Any]:
    """Build verified descriptive facts and nested model comparisons without assigning a physical class."""
    trigger_candid = canonical_candid(trigger_candid) or ""
    requested_trigger_jd = _finite(trigger_jd)
    if requested_trigger_jd is None or requested_trigger_jd <= 0:
        raise ValueError("TRIGGER_JD_INVALID")
    samples = [sample for row in detection_rows if (sample := _sample(row)) is not None]
    trigger = next((row for row in samples if row["candid"] == trigger_candid), None)
    if trigger is None:
        return {
            "schema_version": "3.0",
            "algorithm_version": EPISODE_SUMMARY_VERSION,
            "status": "LIMITED",
            "classification_scope": "DESCRIPTIVE_FACTS_NOT_PHYSICAL_CLASSIFICATION",
            "calibration_state": "UNCALIBRATED_MODEL_COMPARISON",
            "trigger": {"candid": trigger_candid, "jd": trigger_jd},
            "summary_state": "INSUFFICIENT",
            "limitations": ["TRIGGER_VALID_POSITIVE_SAMPLE_UNAVAILABLE"],
        }
    if abs(float(trigger["jd"]) - requested_trigger_jd) > 1e-8:
        raise ValueError("TRIGGER_JD_MISMATCH")

    band = str(trigger["band"])
    same_band = sorted(
        (row for row in samples if row["band"] == band and float(row["jd"]) <= float(trigger["jd"])),
        key=lambda row: (float(row["jd"]), str(row["candid"])),
    )
    history = [row for row in same_band if row["candid"] != trigger_candid and float(row["jd"]) < float(trigger["jd"])]
    previous = history[-1] if history else None
    current_vs_previous = _nominal_contrast(trigger, previous) if previous else None
    magnitudes = [float(row["magpsf"]) for row in history]
    median_mag = median(magnitudes) if magnitudes else None
    fluxes = [float(row["psfFlux"]) for row in history if _finite(row.get("psfFlux")) is not None]
    median_flux = median(fluxes) if fluxes else None
    model_comparison = _temporal_model_comparison(same_band)
    last_limit = _last_upper_limit(nondetection_rows, band=band, trigger_jd=float(trigger["jd"]))
    if last_limit is None:
        onset_constraint = {"state": "UNBOUNDED", "reason_code": "NO_PRIOR_SAME_BAND_UPPER_LIMIT"}
    else:
        depth_margin = float(last_limit["diffmaglim"]) - float(trigger["magpsf"])
        onset_constraint = {
            "state": "BOUNDED_BY_LAST_SAME_BAND_UPPER_LIMIT" if depth_margin > 0 else "UNBOUNDED_BY_SHALLOW_LIMIT",
            "interval_days": last_limit["days_before_trigger"],
            "limit_minus_trigger_mag": depth_margin,
            "last_upper_limit_jd": last_limit["jd"],
            "constraint_strength": "NOMINALLY_EXCLUDES_TRIGGER_LEVEL" if depth_margin > 0 else "TOO_SHALLOW_TO_EXCLUDE_TRIGGER_LEVEL",
            "interpretation_scope": "ALERT_UPPER_LIMIT_TO_TRIGGER_INTERVAL; REPORTED_LIMIT_AND_TRIGGER_MAGNITUDE_WITHOUT_SHARED_SYSTEMATICS",
        }
    limitations = [
        "CORRELATED_REFERENCE_AND_SYSTEMATIC_ERRORS_NOT_MODELLED",
        "MODEL_COMPARISON_IS_DESCRIPTIVE_NOT_CLASSIFICATION",
        "FORCED_PHOTOMETRY_CONTEXT_NOT_USED_FOR_EPISODE_INFERENCE",
    ]
    if not history:
        limitations.append("NO_PRIOR_SAME_BAND_QUALITY_DETECTION")
    return {
        "schema_version": "3.0",
        "algorithm_version": EPISODE_SUMMARY_VERSION,
        "status": "READY" if history else "LIMITED",
        "classification_scope": "DESCRIPTIVE_FACTS_NOT_PHYSICAL_CLASSIFICATION",
        "calibration_state": "UNCALIBRATED_MODEL_COMPARISON",
        "trigger": {
            "candid": trigger_candid, "jd": float(trigger["jd"]), "band": band,
            "magpsf": float(trigger["magpsf"]), "sigmapsf": float(trigger["sigmapsf"]),
            "psfFlux": _finite(trigger.get("psfFlux")), "psfFluxErr": _finite(trigger.get("psfFluxErr")),
        },
        "summary_state": "MODEL_COMPARISON_AVAILABLE" if model_comparison["state"] == "AVAILABLE" else "SPARSE_OR_UNSIGNED",
        "same_band_history": {
            "quality_detection_count": len(history),
            "distinct_nights": len({int(float(row["jd"]) + 0.5) for row in history}),
            "first_jd": float(history[0]["jd"]) if history else None,
            "last_jd": float(history[-1]["jd"]) if history else None,
            "robust_median_magpsf": median_mag,
            "robust_scatter_mad_mag": 1.4826 * median(abs(value - median_mag) for value in magnitudes) if median_mag is not None and len(magnitudes) >= 2 else None,
            "robust_median_signed_flux": median_flux,
            "robust_scatter_mad_signed_flux": 1.4826 * median(abs(value - median_flux) for value in fluxes) if median_flux is not None and len(fluxes) >= 2 else None,
        },
        "current_vs_previous": {
            **(current_vs_previous or {}),
            "previous_candid": previous["candid"] if previous else None,
            "previous_jd": float(previous["jd"]) if previous else None,
            "days_since_previous": float(trigger["jd"]) - float(previous["jd"]) if previous else None,
        },
        "temporal_model_comparison": model_comparison,
        "last_same_band_upper_limit": last_limit,
        "onset_constraint": onset_constraint,
        "nearest_pretrigger_cross_band_color": _nearest_cross_band_color(samples, trigger),
        "forced_photometry_context": _forced_context(forced_rows, band=band, trigger_jd=float(trigger["jd"])),
        "limitations": sorted(set(limitations)),
    }
