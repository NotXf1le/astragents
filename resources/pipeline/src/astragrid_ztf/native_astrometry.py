from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import re
from pathlib import Path
from typing import Any, Callable

import httpx
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS

from .measurements import finite_float, integer, positive_difference, value
from .render import validated_fits_image_shape
from .resources import resource_path


NATIVE_ASTROMETRY_SCHEMA_VERSION = "ztf-native-astrometry-v1"
NATIVE_ASTROMETRY_ALGORITHM_VERSION = "ztf-native-psf-wcs-covariance-v1"
NATIVE_PRODUCT_PROVIDER_VERSION = "irsa-ztf-science-products-v1"
NATIVE_ASTROMETRY_POLICY_VERSION = "ztf-native-astrometry-policy-v1"
NATIVE_POSITION_ORIGIN = "MEASURED"

FetchBytes = Callable[[str, dict[str, str] | None, int, float], bytes]


class NativeProductUnavailable(RuntimeError):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code
        self.detail = detail or code


class NativeMeasurementRejected(RuntimeError):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code
        self.detail = detail or code


def _policy_path() -> Path:
    return resource_path("config", "native_astrometry.json")


def load_native_astrometry_policy(path: Path | None = None) -> dict:
    policy = json.loads((path or _policy_path()).read_text(encoding="utf-8"))
    return validate_native_astrometry_policy(policy)


def validate_native_astrometry_policy(policy: dict) -> dict:
    if not isinstance(policy, dict):
        raise ValueError("Native astrometry policy must be an object")
    if policy.get("schema_version") != NATIVE_ASTROMETRY_POLICY_VERSION:
        raise ValueError("Native astrometry policy version is unsupported")
    if policy.get("algorithm_version") != NATIVE_ASTROMETRY_ALGORITHM_VERSION:
        raise ValueError("Native astrometry algorithm version does not match the implementation")
    if policy.get("provider_version") != NATIVE_PRODUCT_PROVIDER_VERSION:
        raise ValueError("Native astrometry provider version does not match the implementation")
    if policy.get("metadata_endpoint") != "https://irsa.ipac.caltech.edu/ibe/search/ztf/products/sci":
        raise ValueError("Native astrometry metadata endpoint is not the pinned IRSA host")
    if policy.get("product_root") != "https://irsa.ipac.caltech.edu/ibe/data/ztf/products/sci":
        raise ValueError("Native astrometry product root is not the pinned IRSA host")
    if not isinstance(policy.get("enabled"), bool):
        raise ValueError("Native astrometry enabled switch must be boolean")
    for name in (
        "request_timeout_seconds",
        "max_metadata_bytes",
        "max_product_bytes",
        "cutout_size_pixels",
        "fit_half_size_pixels",
        "search_radius_pixels",
        "minimum_fit_snr",
        "maximum_centroid_residual_pixels",
        "minimum_valid_fit_pixels",
        "fatal_mask_bits",
        "minimum_position_uncertainty_arcsec",
        "maximum_position_uncertainty_arcsec",
        "metadata_jd_tolerance_days",
    ):
        if (
            isinstance(policy.get(name), bool)
            or not isinstance(policy.get(name), (int, float))
            or not math.isfinite(float(policy[name]))
        ):
            raise ValueError(f"Native astrometry policy field {name} is invalid")
    if int(policy["cutout_size_pixels"]) < 31 or int(policy["cutout_size_pixels"]) > 255:
        raise ValueError("Native astrometry cutout size is outside the safe range")
    if int(policy["fit_half_size_pixels"]) < 4:
        raise ValueError("Native astrometry fit window is too small")
    if int(policy["fatal_mask_bits"]) < 0:
        raise ValueError("Native astrometry fatal mask is invalid")
    for name in (
        "request_timeout_seconds",
        "max_metadata_bytes",
        "max_product_bytes",
        "search_radius_pixels",
        "minimum_fit_snr",
        "maximum_centroid_residual_pixels",
        "minimum_valid_fit_pixels",
        "minimum_position_uncertainty_arcsec",
        "maximum_position_uncertainty_arcsec",
        "metadata_jd_tolerance_days",
    ):
        if float(policy[name]) <= 0:
            raise ValueError(f"Native astrometry policy field {name} must be positive")
    if int(policy["cutout_size_pixels"]) % 2 != 1:
        raise ValueError("Native astrometry cutout size must be odd")
    if 2 * int(policy["fit_half_size_pixels"]) + 1 > int(policy["cutout_size_pixels"]):
        raise ValueError("Native astrometry fit window exceeds the cutout")
    if float(policy["maximum_centroid_residual_pixels"]) > float(policy["search_radius_pixels"]):
        raise ValueError("Native astrometry residual gate exceeds the search radius")
    if float(policy["minimum_position_uncertainty_arcsec"]) >= float(
        policy["maximum_position_uncertainty_arcsec"]
    ):
        raise ValueError("Native astrometry uncertainty bounds are inverted")
    return policy


def native_astrometry_policy_sha256(policy: dict) -> str:
    serialized = json.dumps(
        policy,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    return _sha256(serialized)


class IrsaHttpFetcher:
    """Bounded byte fetcher for the two fixed public IRSA endpoints."""

    _ALLOWED_PREFIXES = (
        "https://irsa.ipac.caltech.edu/ibe/search/ztf/products/sci",
        "https://irsa.ipac.caltech.edu/ibe/data/ztf/products/sci/",
    )

    def __init__(self) -> None:
        # Do not follow redirects: provider evidence must stay on the pinned
        # IRSA origin rather than silently crossing a trust boundary.
        self._client = httpx.Client(follow_redirects=False)

    def __enter__(self) -> "IrsaHttpFetcher":
        return self

    def __exit__(self, _type, _value, _traceback) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def __call__(
        self,
        url: str,
        params: dict[str, str] | None,
        maximum_bytes: int,
        timeout_seconds: float,
    ) -> bytes:
        if not (
            url == self._ALLOWED_PREFIXES[0]
            or url.startswith(self._ALLOWED_PREFIXES[1])
        ):
            raise NativeProductUnavailable("UNPINNED_NATIVE_PRODUCT_HOST")
        try:
            with self._client.stream(
                "GET",
                url,
                params=params,
                timeout=httpx.Timeout(timeout_seconds),
                headers={"Accept": "application/fits,text/csv,application/octet-stream"},
            ) as response:
                if response.status_code == 404:
                    raise NativeProductUnavailable("NATIVE_PRODUCT_NOT_FOUND")
                response.raise_for_status()
                declared = response.headers.get("content-length")
                if declared is not None and int(declared) > maximum_bytes:
                    raise NativeProductUnavailable("NATIVE_PRODUCT_TOO_LARGE")
                chunks: list[bytes] = []
                size = 0
                for chunk in response.iter_bytes():
                    size += len(chunk)
                    if size > maximum_bytes:
                        raise NativeProductUnavailable("NATIVE_PRODUCT_TOO_LARGE")
                    chunks.append(chunk)
                return b"".join(chunks)
        except NativeProductUnavailable:
            raise
        except (httpx.HTTPError, OSError, ValueError) as exc:
            raise NativeProductUnavailable("NATIVE_PRODUCT_REQUEST_FAILED", type(exc).__name__) from exc


def _sha256(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def _image_hdu(payload: bytes, *, label: str) -> tuple[np.ndarray, fits.Header]:
    try:
        with fits.open(io.BytesIO(payload), memmap=False) as hdul:
            for hdu in hdul:
                declared_shape = validated_fits_image_shape(hdu)
                if declared_shape is None:
                    continue
                data = np.asarray(hdu.data)
                if data.ndim == 2 and data.shape == declared_shape and data.size:
                    return data.copy(), hdu.header.copy()
    except NativeMeasurementRejected:
        raise
    except Exception as exc:
        raise NativeMeasurementRejected("NATIVE_FITS_UNREADABLE", f"{label}:{type(exc).__name__}") from exc
    raise NativeMeasurementRejected("NATIVE_FITS_IMAGE_MISSING", label)


def _bilinear_sample(image: np.ndarray, x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    fx = x - x0
    fy = y - y0
    valid = (
        (x0 >= 0)
        & (y0 >= 0)
        & (x0 + 1 < image.shape[1])
        & (y0 + 1 < image.shape[0])
    )
    sampled = np.zeros(x.shape, dtype=float)
    sampled[valid] = (
        image[y0[valid], x0[valid]] * (1.0 - fx[valid]) * (1.0 - fy[valid])
        + image[y0[valid], x0[valid] + 1] * fx[valid] * (1.0 - fy[valid])
        + image[y0[valid] + 1, x0[valid]] * (1.0 - fx[valid]) * fy[valid]
        + image[y0[valid] + 1, x0[valid] + 1] * fx[valid] * fy[valid]
    )
    return sampled, valid


def _finite_matrix(values: np.ndarray, *, code: str) -> np.ndarray:
    if values.shape != (2, 2) or not np.all(np.isfinite(values)):
        raise NativeMeasurementRejected(code)
    symmetric = (values + values.T) / 2.0
    eigenvalues = np.linalg.eigvalsh(symmetric)
    if np.min(eigenvalues) <= 0:
        raise NativeMeasurementRejected(code)
    return symmetric


def measure_native_position_covariance(
    difference_fits: bytes,
    difference_psf_fits: bytes,
    science_mask_fits: bytes,
    *,
    alert_ra_deg: float,
    alert_dec_deg: float,
    policy: dict | None = None,
) -> dict:
    """Measure tangent-plane position covariance from archived ZTF products.

    The alert RA/Dec remains the astrometric measurement used by the motion
    model. This function estimates its uncertainty from a deterministic fit to
    the native difference pixels and effective PSF, then adds the frame-level
    external astrometric RMS from the FITS header in quadrature.
    """

    policy = policy or load_native_astrometry_policy()
    difference, header = _image_hdu(difference_fits, label="difference")
    psf, _psf_header = _image_hdu(difference_psf_fits, label="difference_psf")
    mask, _mask_header = _image_hdu(science_mask_fits, label="science_mask")
    difference = np.asarray(difference, dtype=float)
    psf = np.asarray(psf, dtype=float)
    mask = np.asarray(mask)
    if difference.shape != mask.shape:
        raise NativeMeasurementRejected("NATIVE_MASK_SHAPE_MISMATCH")
    if not np.issubdtype(mask.dtype, np.integer):
        raise NativeMeasurementRejected("NATIVE_MASK_TYPE_INVALID")
    if psf.shape[0] < 9 or psf.shape[1] < 9 or psf.shape[0] % 2 == 0 or psf.shape[1] % 2 == 0:
        raise NativeMeasurementRejected("NATIVE_PSF_SHAPE_INVALID")
    if not np.all(np.isfinite(psf)):
        raise NativeMeasurementRejected("NATIVE_PSF_NONFINITE")
    psf_sum = float(psf.sum())
    if not math.isfinite(psf_sum) or psf_sum <= 0:
        raise NativeMeasurementRejected("NATIVE_PSF_NORMALIZATION_INVALID")
    psf = psf / psf_sum

    try:
        wcs = WCS(header).celestial
        if not wcs.has_celestial:
            raise ValueError("no celestial WCS")
        expected_x, expected_y = (
            float(item) for item in wcs.world_to_pixel_values(alert_ra_deg, alert_dec_deg)
        )
    except Exception as exc:
        raise NativeMeasurementRejected("NATIVE_WCS_INVALID", type(exc).__name__) from exc
    if not math.isfinite(expected_x) or not math.isfinite(expected_y):
        raise NativeMeasurementRejected("NATIVE_WCS_POSITION_NONFINITE")

    half = int(policy["fit_half_size_pixels"])
    center_x = int(round(expected_x))
    center_y = int(round(expected_y))
    x_min = center_x - half
    x_max = center_x + half + 1
    y_min = center_y - half
    y_max = center_y + half + 1
    if x_min < 0 or y_min < 0 or x_max > difference.shape[1] or y_max > difference.shape[0]:
        raise NativeMeasurementRejected("NATIVE_FIT_WINDOW_OUTSIDE_CUTOUT")

    stamp = difference[y_min:y_max, x_min:x_max]
    mask_stamp = mask[y_min:y_max, x_min:x_max].astype(np.uint32, copy=False)
    fatal = (mask_stamp & int(policy["fatal_mask_bits"])) != 0
    valid_pixels = np.isfinite(stamp) & ~fatal
    if int(valid_pixels.sum()) < int(policy["minimum_valid_fit_pixels"]):
        raise NativeMeasurementRejected("NATIVE_FIT_VALID_PIXELS_INSUFFICIENT")

    yy, xx = np.mgrid[y_min:y_max, x_min:x_max]
    x_scale = max(float(half), 1.0)
    normalized_x = (xx - expected_x) / x_scale
    normalized_y = (yy - expected_y) / x_scale
    psf_center_x = (psf.shape[1] - 1) / 2.0
    psf_center_y = (psf.shape[0] - 1) / 2.0

    def sampled_psf(fit_x: float, fit_y: float) -> tuple[np.ndarray, np.ndarray]:
        return _bilinear_sample(
            psf,
            xx - fit_x + psf_center_x,
            yy - fit_y + psf_center_y,
        )

    def solve(fit_x: float, fit_y: float) -> tuple[float, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        template, template_valid = sampled_psf(fit_x, fit_y)
        usable = valid_pixels & template_valid
        if int(usable.sum()) < int(policy["minimum_valid_fit_pixels"]):
            raise NativeMeasurementRejected("NATIVE_FIT_VALID_PIXELS_INSUFFICIENT")
        design = np.column_stack(
            (
                template[usable],
                np.ones(int(usable.sum())),
                normalized_x[usable],
                normalized_y[usable],
            )
        )
        parameters, _residuals, rank, _singular = np.linalg.lstsq(
            design,
            stamp[usable],
            rcond=None,
        )
        if rank != design.shape[1] or not np.all(np.isfinite(parameters)):
            raise NativeMeasurementRejected("NATIVE_PSF_FIT_SINGULAR")
        residual = stamp[usable] - design @ parameters
        return float(residual @ residual), parameters, template, usable, residual

    best: tuple[float, float, float, np.ndarray] | None = None
    search_radius = float(policy["search_radius_pixels"])
    for step, radius in ((0.25, search_radius), (0.05, 0.30), (0.01, 0.06)):
        base_x = expected_x if best is None else best[1]
        base_y = expected_y if best is None else best[2]
        offsets = np.arange(-radius, radius + step / 2.0, step)
        for dx in offsets:
            for dy in offsets:
                objective, parameters, _template, _usable, _residual = solve(
                    base_x + float(dx),
                    base_y + float(dy),
                )
                candidate = (objective, base_x + float(dx), base_y + float(dy), parameters)
                if best is None or candidate[:3] < best[:3]:
                    best = candidate
    if best is None:
        raise NativeMeasurementRejected("NATIVE_PSF_FIT_FAILED")

    _objective, fit_x, fit_y, _parameters = best
    _objective, parameters, template, usable, residual = solve(fit_x, fit_y)
    amplitude = float(parameters[0])
    if amplitude <= 0:
        raise NativeMeasurementRejected("NATIVE_PSF_AMPLITUDE_SIGN_MISMATCH")
    median_residual = float(np.median(residual))
    residual_sigma = float(1.4826 * np.median(np.abs(residual - median_residual)))
    if not math.isfinite(residual_sigma) or residual_sigma <= 0:
        raise NativeMeasurementRejected("NATIVE_RESIDUAL_NOISE_INVALID")

    derivative_step = 0.01
    psf_x_plus, _ = sampled_psf(fit_x + derivative_step, fit_y)
    psf_x_minus, _ = sampled_psf(fit_x - derivative_step, fit_y)
    psf_y_plus, _ = sampled_psf(fit_x, fit_y + derivative_step)
    psf_y_minus, _ = sampled_psf(fit_x, fit_y - derivative_step)
    derivative_x = amplitude * (psf_x_plus - psf_x_minus) / (2.0 * derivative_step)
    derivative_y = amplitude * (psf_y_plus - psf_y_minus) / (2.0 * derivative_step)
    jacobian = np.column_stack(
        (
            derivative_x[usable],
            derivative_y[usable],
            template[usable],
            np.ones(int(usable.sum())),
            normalized_x[usable],
            normalized_y[usable],
        )
    )
    if np.linalg.matrix_rank(jacobian) != jacobian.shape[1]:
        raise NativeMeasurementRejected("NATIVE_COVARIANCE_FIT_SINGULAR")
    normal = jacobian.T @ jacobian
    parameter_covariance = np.linalg.pinv(normal) * residual_sigma**2
    pixel_covariance = _finite_matrix(
        parameter_covariance[:2, :2],
        code="NATIVE_PIXEL_COVARIANCE_INVALID",
    )
    amplitude_sigma = math.sqrt(max(float(parameter_covariance[2, 2]), 0.0))
    fit_snr = amplitude / amplitude_sigma if amplitude_sigma > 0 else math.inf
    if not math.isfinite(fit_snr) or fit_snr < float(policy["minimum_fit_snr"]):
        raise NativeMeasurementRejected("NATIVE_PSF_FIT_SNR_INSUFFICIENT")

    centroid_residual = float(math.hypot(fit_x - expected_x, fit_y - expected_y))
    if centroid_residual > float(policy["maximum_centroid_residual_pixels"]):
        raise NativeMeasurementRejected("NATIVE_CENTROID_RESIDUAL_TOO_LARGE")

    try:
        fitted_world = wcs.pixel_to_world(fit_x, fit_y)
        x_world = wcs.pixel_to_world(fit_x + 0.001, fit_y)
        y_world = wcs.pixel_to_world(fit_x, fit_y + 0.001)
        x_east, x_north = fitted_world.spherical_offsets_to(x_world)
        y_east, y_north = fitted_world.spherical_offsets_to(y_world)
        pixel_to_sky = np.asarray(
            [
                [x_east.arcsec / 0.001, y_east.arcsec / 0.001],
                [x_north.arcsec / 0.001, y_north.arcsec / 0.001],
            ],
            dtype=float,
        )
    except Exception as exc:
        raise NativeMeasurementRejected("NATIVE_WCS_JACOBIAN_INVALID", type(exc).__name__) from exc
    if not np.all(np.isfinite(pixel_to_sky)):
        raise NativeMeasurementRejected("NATIVE_WCS_JACOBIAN_INVALID")

    astrometric_rms_ra_deg = finite_float(header.get("ASTRRMS1"))
    astrometric_rms_dec_deg = finite_float(header.get("ASTRRMS2"))
    if (
        astrometric_rms_ra_deg is None
        or astrometric_rms_dec_deg is None
        or astrometric_rms_ra_deg <= 0
        or astrometric_rms_dec_deg <= 0
    ):
        raise NativeMeasurementRejected("NATIVE_FRAME_ASTROMETRIC_RMS_MISSING")
    frame_sigma_ra_coordinate_arcsec = astrometric_rms_ra_deg * 3600.0
    frame_sigma_east_arcsec = frame_sigma_ra_coordinate_arcsec * math.cos(
        math.radians(float(fitted_world.dec.deg))
    )
    frame_sigma_north_arcsec = astrometric_rms_dec_deg * 3600.0
    frame_covariance = np.diag(
        [
            frame_sigma_east_arcsec**2,
            frame_sigma_north_arcsec**2,
        ]
    )
    sky_covariance = _finite_matrix(
        pixel_to_sky @ pixel_covariance @ pixel_to_sky.T + frame_covariance,
        code="NATIVE_SKY_COVARIANCE_INVALID",
    )
    sigma_ra = math.sqrt(float(sky_covariance[0, 0]))
    sigma_dec = math.sqrt(float(sky_covariance[1, 1]))
    correlation = float(sky_covariance[0, 1] / (sigma_ra * sigma_dec))
    scalar_uncertainty = math.sqrt(float(np.max(np.linalg.eigvalsh(sky_covariance))))
    if not (
        float(policy["minimum_position_uncertainty_arcsec"])
        <= scalar_uncertainty
        <= float(policy["maximum_position_uncertainty_arcsec"])
    ):
        raise NativeMeasurementRejected("NATIVE_POSITION_UNCERTAINTY_OUT_OF_RANGE")

    degrees_of_freedom = max(0, int(usable.sum()) - jacobian.shape[1])
    chi2 = float(np.sum(np.square(residual / residual_sigma)))
    return {
        "status": "AVAILABLE",
        "limitation_codes": [],
        "measurement": {
            "position_uncertainty_arcsec": scalar_uncertainty,
            "position_uncertainty_origin": NATIVE_POSITION_ORIGIN,
            "position_uncertainty_provenance": NATIVE_ASTROMETRY_ALGORITHM_VERSION,
            "position_sigma_ra_cosdec_arcsec": sigma_ra,
            "position_sigma_dec_arcsec": sigma_dec,
            "position_correlation": correlation,
            "position_covariance_arcsec2": sky_covariance.tolist(),
        },
        "diagnostics": {
            "fit_x_px": fit_x,
            "fit_y_px": fit_y,
            "expected_x_px": expected_x,
            "expected_y_px": expected_y,
            "centroid_residual_px": centroid_residual,
            "fit_snr": fit_snr,
            "amplitude_dn": amplitude,
            "residual_sigma_dn": residual_sigma,
            "chi2": chi2,
            "degrees_of_freedom": degrees_of_freedom,
            "valid_fit_pixels": int(usable.sum()),
            "fatal_masked_fraction_fit": float(fatal.mean()),
            "pixel_covariance_px2": pixel_covariance.tolist(),
            "pixel_to_sky_jacobian_arcsec_per_px": pixel_to_sky.tolist(),
            "frame_astrometric_rms_ra_coordinate_deg": astrometric_rms_ra_deg,
            "frame_astrometric_rms_dec_coordinate_deg": astrometric_rms_dec_deg,
            "frame_astrometric_sigma_ra_cosdec_arcsec": frame_sigma_east_arcsec,
            "frame_astrometric_sigma_dec_arcsec": frame_sigma_north_arcsec,
            "fitted_ra_deg": float(fitted_world.ra.deg),
            "fitted_dec_deg": float(fitted_world.dec.deg),
        },
    }


def _base_artifact(*, epoch_id: str, candid: str, candidate: Any, policy: dict) -> dict:
    return {
        "schema_version": NATIVE_ASTROMETRY_SCHEMA_VERSION,
        "algorithm_version": NATIVE_ASTROMETRY_ALGORITHM_VERSION,
        "provider_version": NATIVE_PRODUCT_PROVIDER_VERSION,
        "policy_version": NATIVE_ASTROMETRY_POLICY_VERSION,
        "policy_sha256": native_astrometry_policy_sha256(policy),
        "policy": policy,
        "epoch_id": epoch_id,
        "candid": candid,
        "pid": integer(value(candidate, "pid")),
        "field": integer(value(candidate, "field")),
        "rcid": integer(value(candidate, "rcid")),
        "fid": integer(value(candidate, "fid")),
        "jd": finite_float(value(candidate, "jd")),
        "alert_ra_deg": finite_float(value(candidate, "ra")),
        "alert_dec_deg": finite_float(value(candidate, "dec")),
        "status": "UNAVAILABLE",
        "limitation_codes": [],
        "metadata": None,
        "products": [],
        "measurement": None,
        "diagnostics": None,
    }


def _write_artifact(folder: Path, artifact: dict) -> dict:
    destination = folder / "native_astrometry.json"
    destination.write_text(
        json.dumps(artifact, indent=2, sort_keys=True, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return artifact


def _metadata_row(payload: bytes, *, candidate: Any, policy: dict) -> tuple[dict, str]:
    try:
        text = payload.decode("utf-8")
        rows = list(csv.DictReader(io.StringIO(text)))
    except Exception as exc:
        raise NativeProductUnavailable("NATIVE_METADATA_UNREADABLE", type(exc).__name__) from exc
    if not rows:
        raise NativeProductUnavailable("NATIVE_ARCHIVE_METADATA_NOT_AVAILABLE")
    pid = integer(value(candidate, "pid"))
    field = integer(value(candidate, "field"))
    rcid = integer(value(candidate, "rcid"))
    fid = integer(value(candidate, "fid"))
    jd = finite_float(value(candidate, "jd"))
    expected_filter = {1: "zg", 2: "zr", 3: "zi"}.get(fid)
    expected_ccdid = rcid // 4 + 1 if rcid is not None else None
    expected_qid = rcid % 4 + 1 if rcid is not None else None
    matching = []
    for row in rows:
        row_pid = integer(row.get("pid"))
        row_field = integer(row.get("field"))
        row_ccdid = integer(row.get("ccdid"))
        row_qid = integer(row.get("qid"))
        row_jd = finite_float(row.get("obsjd"))
        if (
            row_pid == pid
            and row_field == field
            and row_ccdid == expected_ccdid
            and row_qid == expected_qid
            and row.get("filtercode") == expected_filter
            and row.get("imgtypecode") == "o"
            and row_jd is not None
            and jd is not None
            and abs(row_jd - jd) <= float(policy["metadata_jd_tolerance_days"])
        ):
            matching.append(row)
    if len(matching) != 1:
        raise NativeProductUnavailable(
            "NATIVE_METADATA_IDENTITY_MISMATCH" if rows else "NATIVE_ARCHIVE_METADATA_NOT_AVAILABLE"
        )
    row = matching[0]
    filefracday = str(row.get("filefracday") or "")
    if not re.fullmatch(r"[0-9]{14}", filefracday):
        raise NativeProductUnavailable("NATIVE_METADATA_FILEFRACDAY_INVALID")
    return row, text


def _product_base(row: dict, policy: dict) -> str:
    filefracday = str(row["filefracday"])
    field = integer(row.get("field"))
    ccdid = integer(row.get("ccdid"))
    qid = integer(row.get("qid"))
    filtercode = str(row.get("filtercode") or "")
    imgtypecode = str(row.get("imgtypecode") or "")
    if field is None or ccdid is None or qid is None:
        raise NativeProductUnavailable("NATIVE_METADATA_IDENTITY_MISMATCH")
    if not re.fullmatch(r"z[gri]", filtercode) or imgtypecode != "o":
        raise NativeProductUnavailable("NATIVE_METADATA_PRODUCT_CODE_INVALID")
    filename = (
        f"ztf_{filefracday}_{field:06d}_{filtercode}_"
        f"c{ccdid:02d}_{imgtypecode}_q{qid}_"
    )
    return (
        f"{policy['product_root']}/{filefracday[:4]}/"
        f"{filefracday[4:8]}/{filefracday[8:]}/{filename}"
    )


def acquire_native_astrometry(
    candidate: Any,
    *,
    epoch_id: str,
    candid: str,
    folder: Path,
    eligible: bool,
    fetch: FetchBytes | None,
    policy: dict | None = None,
) -> dict:
    policy = policy or load_native_astrometry_policy()
    artifact = _base_artifact(
        epoch_id=epoch_id,
        candid=candid,
        candidate=candidate,
        policy=policy,
    )
    if not eligible or positive_difference(value(candidate, "isdiffpos")) is not True:
        artifact["status"] = "NOT_APPLICABLE"
        artifact["limitation_codes"] = ["NATIVE_ASTROMETRY_REQUIRES_VALID_POSITIVE_ALERT"]
        return _write_artifact(folder, artifact)
    required = {
        "pid": integer(value(candidate, "pid")),
        "field": integer(value(candidate, "field")),
        "rcid": integer(value(candidate, "rcid")),
        "fid": integer(value(candidate, "fid")),
        "jd": finite_float(value(candidate, "jd")),
        "ra": finite_float(value(candidate, "ra")),
        "dec": finite_float(value(candidate, "dec")),
    }
    if any(item is None for item in required.values()):
        artifact["limitation_codes"] = ["NATIVE_PRODUCT_IDENTITY_FIELDS_UNAVAILABLE"]
        return _write_artifact(folder, artifact)
    if fetch is None or policy.get("enabled") is not True:
        artifact["limitation_codes"] = ["NATIVE_PRODUCT_ACQUISITION_DISABLED"]
        return _write_artifact(folder, artifact)

    timeout = float(policy["request_timeout_seconds"])
    try:
        metadata_params = {
            "WHERE": f"pid={required['pid']}",
            "COLUMNS": "pid,filefracday,field,ccdid,qid,filtercode,imgtypecode,obsjd,seeing",
            "ct": "csv",
        }
        metadata_payload = fetch(
            str(policy["metadata_endpoint"]),
            metadata_params,
            int(policy["max_metadata_bytes"]),
            timeout,
        )
        metadata_path = folder / "native_metadata.csv"
        metadata_path.write_bytes(metadata_payload)
        artifact["metadata"] = {
            "endpoint": policy["metadata_endpoint"],
            "query": metadata_params,
            "response_path": metadata_path.name,
            "response_sha256": _sha256(metadata_payload),
            "response_bytes": len(metadata_payload),
            "matched_row": None,
        }
        row, _metadata_text = _metadata_row(metadata_payload, candidate=candidate, policy=policy)
        artifact["metadata"]["matched_row"] = {key: row.get(key) for key in (
            "pid", "filefracday", "field", "ccdid", "qid", "filtercode",
            "imgtypecode", "obsjd", "seeing",
        )}
        base = _product_base(row, policy)
        cutout_params = {
            "center": f"{required['ra']:.12g},{required['dec']:.12g}",
            "size": f"{int(policy['cutout_size_pixels'])}pix",
            "gzip": "false",
        }
        specifications = (
            ("native_difference.fits", base + "scimrefdiffimg.fits.fz", cutout_params),
            ("native_difference_psf.fits", base + "diffimgpsf.fits", None),
            ("native_science_mask.fits", base + "mskimg.fits", cutout_params),
        )
        payloads: dict[str, bytes] = {}
        product_records = []
        for filename, url, params in specifications:
            payload = fetch(url, params, int(policy["max_product_bytes"]), timeout)
            payloads[filename] = payload
            product_records.append({
                "path": filename,
                "source_url": url,
                "source_query": params,
                "sha256": _sha256(payload),
                "bytes": len(payload),
            })
        artifact["products"] = product_records
        for filename, payload in payloads.items():
            (folder / filename).write_bytes(payload)
        try:
            fit = measure_native_position_covariance(
                payloads["native_difference.fits"],
                payloads["native_difference_psf.fits"],
                payloads["native_science_mask.fits"],
                alert_ra_deg=float(required["ra"]),
                alert_dec_deg=float(required["dec"]),
                policy=policy,
            )
        except NativeMeasurementRejected as exc:
            artifact["status"] = "REJECTED"
            artifact["limitation_codes"] = [exc.code]
            artifact["diagnostics"] = {"rejection_detail": exc.detail}
        else:
            artifact.update(fit)
    except NativeProductUnavailable as exc:
        artifact["status"] = "UNAVAILABLE"
        artifact["limitation_codes"] = [exc.code]
        artifact["diagnostics"] = {"unavailable_detail": exc.detail}
    return _write_artifact(folder, artifact)


def recompute_native_astrometry(epoch_folder: Path, artifact: dict, policy: dict | None = None) -> dict:
    if policy is None:
        artifact_policy = artifact.get("policy")
        if not isinstance(artifact_policy, dict):
            raise NativeMeasurementRejected("NATIVE_ASTROMETRY_POLICY_MISSING")
        try:
            policy = validate_native_astrometry_policy(artifact_policy)
        except (TypeError, ValueError) as exc:
            raise NativeMeasurementRejected("NATIVE_ASTROMETRY_POLICY_INVALID") from exc
    if artifact.get("policy_sha256") != native_astrometry_policy_sha256(policy):
        raise NativeMeasurementRejected("NATIVE_ASTROMETRY_POLICY_HASH_MISMATCH")
    if artifact.get("status") not in {"AVAILABLE", "REJECTED"}:
        return {
            "status": artifact.get("status"),
            "limitation_codes": list(artifact.get("limitation_codes") or []),
            "measurement": None,
            "diagnostics": None,
        }
    if policy.get("enabled") is not True:
        raise NativeMeasurementRejected("NATIVE_ASTROMETRY_POLICY_INVALID")
    if (
        integer(artifact.get("pid")) is None
        or integer(artifact.get("field")) is None
        or integer(artifact.get("rcid")) is None
        or integer(artifact.get("fid")) is None
        or finite_float(artifact.get("jd")) is None
        or finite_float(artifact.get("alert_ra_deg")) is None
        or finite_float(artifact.get("alert_dec_deg")) is None
    ):
        raise NativeMeasurementRejected("NATIVE_ARTIFACT_IDENTITY_MISSING")
    metadata = artifact.get("metadata")
    if not isinstance(metadata, dict) or metadata.get("response_path") != "native_metadata.csv":
        raise NativeMeasurementRejected("NATIVE_METADATA_EVIDENCE_MISSING")
    metadata_path = epoch_folder / "native_metadata.csv"
    if not metadata_path.is_file():
        raise NativeMeasurementRejected("NATIVE_METADATA_EVIDENCE_MISSING")
    metadata_payload = metadata_path.read_bytes()
    if (
        _sha256(metadata_payload) != metadata.get("response_sha256")
        or len(metadata_payload) != metadata.get("response_bytes")
    ):
        raise NativeMeasurementRejected("NATIVE_METADATA_EVIDENCE_HASH_MISMATCH")
    try:
        metadata_row, _metadata_text = _metadata_row(
            metadata_payload,
            candidate=artifact,
            policy=policy,
        )
        expected_matched_row = {key: metadata_row.get(key) for key in (
            "pid", "filefracday", "field", "ccdid", "qid", "filtercode",
            "imgtypecode", "obsjd", "seeing",
        )}
        if metadata.get("matched_row") != expected_matched_row:
            raise NativeMeasurementRejected("NATIVE_METADATA_EVIDENCE_MISMATCH")
        base = _product_base(metadata_row, policy)
    except NativeProductUnavailable as exc:
        raise NativeMeasurementRejected("NATIVE_METADATA_EVIDENCE_MISMATCH", exc.code) from exc
    product_by_path = {
        str(item.get("path")): item
        for item in artifact.get("products", [])
        if isinstance(item, dict)
    }
    required_paths = (
        "native_difference.fits",
        "native_difference_psf.fits",
        "native_science_mask.fits",
    )
    cutout_query = {
        "center": f"{float(artifact['alert_ra_deg']):.12g},{float(artifact['alert_dec_deg']):.12g}",
        "size": f"{int(policy['cutout_size_pixels'])}pix",
        "gzip": "false",
    }
    expected_sources = {
        "native_difference.fits": (base + "scimrefdiffimg.fits.fz", cutout_query),
        "native_difference_psf.fits": (base + "diffimgpsf.fits", None),
        "native_science_mask.fits": (base + "mskimg.fits", cutout_query),
    }
    payloads = {}
    for name in required_paths:
        path = epoch_folder / name
        record = product_by_path.get(name)
        if record is None or not path.is_file():
            raise NativeMeasurementRejected("NATIVE_PRODUCT_EVIDENCE_MISSING", name)
        expected_url, expected_query = expected_sources[name]
        if (
            record.get("source_url") != expected_url
            or record.get("source_query") != expected_query
        ):
            raise NativeMeasurementRejected("NATIVE_PRODUCT_EVIDENCE_IDENTITY_MISMATCH", name)
        payload = path.read_bytes()
        if _sha256(payload) != record.get("sha256") or len(payload) != record.get("bytes"):
            raise NativeMeasurementRejected("NATIVE_PRODUCT_EVIDENCE_HASH_MISMATCH", name)
        payloads[name] = payload
    try:
        return measure_native_position_covariance(
            payloads["native_difference.fits"],
            payloads["native_difference_psf.fits"],
            payloads["native_science_mask.fits"],
            alert_ra_deg=float(artifact["alert_ra_deg"]),
            alert_dec_deg=float(artifact["alert_dec_deg"]),
            policy=policy,
        )
    except (TypeError, ValueError, KeyError) as exc:
        raise NativeMeasurementRejected("NATIVE_ARTIFACT_COORDINATES_MISSING") from exc
