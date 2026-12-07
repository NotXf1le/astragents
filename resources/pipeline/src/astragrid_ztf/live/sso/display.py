"""Deterministic Live display projection of verified SSO positions onto ZTF cutouts.

The matcher remains the owner of sky-coordinate residuals.  This module only
uses the celestial WCS preserved in a Live packet to express those already
computed positions in the rendered, detection-centred image frame.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from astropy.coordinates import SkyCoord
from astropy.io import fits
from astropy import units as u
from astropy.wcs import WCS


DISPLAY_OVERLAY_VERSION = "sso-display-overlay-v1"
DISPLAY_PROJECTION_VERSION = "ztf-cutout-wcs-display-v1"
MAX_MARKERS_PER_EPOCH = 3


def _finite(value: object) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        number = float(value)
        if math.isfinite(number):
            return number
    return None


def _cutout_epochs(packet_root: Path) -> dict[str, tuple[str, Path]]:
    epochs: dict[str, tuple[str, Path]] = {}
    observations = packet_root / "observations"
    for folder in sorted(observations.glob("epoch_[0-9][0-9][0-9]")):
        try:
            alert = json.loads((folder / "alert.json").read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            continue
        candid = alert.get("candid") if isinstance(alert, dict) else None
        if not isinstance(candid, str) or not candid.isdecimal() or candid in epochs:
            continue
        epochs[candid] = (folder.name, folder / "difference.fits")
    return epochs


def _display_delta(wcs: WCS, measured: SkyCoord, target: SkyCoord) -> tuple[float, float]:
    measured_x, measured_y = wcs.world_to_pixel(measured)
    target_x, target_y = wcs.world_to_pixel(target)
    values = np.asarray([measured_x, measured_y, target_x, target_y], dtype=float)
    if not np.all(np.isfinite(values)):
        raise ValueError("non-finite WCS projection")
    # PNG previews flip the FITS array vertically; x is unchanged.
    return float(target_x - measured_x), float(-(target_y - measured_y))


def _uncertainty_ellipse(
    wcs: WCS,
    measured: SkyCoord,
    uncertainty_arcsec: float,
    width: int,
    height: int,
) -> tuple[float, float, float]:
    if uncertainty_arcsec <= 0:
        return 0.0, 0.0, 0.0
    east = measured.directional_offset_by(90 * u.deg, 1 * u.arcsec)
    north = measured.directional_offset_by(0 * u.deg, 1 * u.arcsec)
    east_dx, east_dy = _display_delta(wcs, measured, east)
    north_dx, north_dy = _display_delta(wcs, measured, north)
    normalized = np.asarray([
        [east_dx / width, north_dx / width],
        [east_dy / height, north_dy / height],
    ], dtype=float)
    covariance = normalized @ normalized.T * uncertainty_arcsec ** 2
    eigenvalues, eigenvectors = np.linalg.eigh(covariance)
    order = np.argsort(eigenvalues)[::-1]
    major_index, minor_index = int(order[0]), int(order[1])
    major = math.sqrt(max(float(eigenvalues[major_index]), 0.0))
    minor = math.sqrt(max(float(eigenvalues[minor_index]), 0.0))
    axis = eigenvectors[:, major_index]
    angle = math.degrees(math.atan2(float(axis[1]), float(axis[0])))
    return major, minor, angle


def _marker(
    *, identity: dict, epoch: dict, wcs: WCS, width: int, height: int,
) -> dict | None:
    measured_ra = _finite(epoch.get("measured_ra_deg"))
    measured_dec = _finite(epoch.get("measured_dec_deg"))
    predicted_ra = _finite(epoch.get("predicted_ra_deg"))
    predicted_dec = _finite(epoch.get("predicted_dec_deg"))
    residual = _finite(epoch.get("radial_residual_arcsec"))
    measurement_uncertainty = _finite(epoch.get("measurement_uncertainty_arcsec"))
    provider_uncertainty = _finite(epoch.get("provider_uncertainty_arcsec"))
    if None in (measured_ra, measured_dec, predicted_ra, predicted_dec, residual):
        return None
    measured = SkyCoord(measured_ra * u.deg, measured_dec * u.deg, frame="icrs")
    predicted = SkyCoord(predicted_ra * u.deg, predicted_dec * u.deg, frame="icrs")
    dx, dy = _display_delta(wcs, measured, predicted)
    x_fraction = 0.5 + dx / width
    y_fraction = 0.5 + dy / height
    uncertainty = (
        math.hypot(measurement_uncertainty, provider_uncertainty)
        if measurement_uncertainty is not None and provider_uncertainty is not None
        else None
    )
    major, minor, angle = (
        _uncertainty_ellipse(wcs, predicted, uncertainty, width, height)
        if uncertainty is not None
        else (None, None, None)
    )
    designations = identity.get("designations")
    designation = (
        str(designations[0])
        if isinstance(designations, list) and designations and isinstance(designations[0], str)
        else str(identity.get("canonical_identity", "Known SSO"))
    )
    return {
        "canonical_identity": str(identity.get("canonical_identity", "")),
        "designation": designation[:128],
        "x_fraction": x_fraction,
        "y_fraction": y_fraction,
        "on_frame": 0.0 <= x_fraction <= 1.0 and 0.0 <= y_fraction <= 1.0,
        "radial_residual_arcsec": residual,
        "uncertainty_arcsec": uncertainty,
        "uncertainty_major_fraction": major,
        "uncertainty_minor_fraction": minor,
        "uncertainty_angle_degrees": angle,
        "compatible": bool(epoch.get("epoch_compatible") is True),
    }


def build_sso_display_overlay(packet_root: Path, matcher: dict) -> dict:
    """Return a bounded visual projection without changing matcher semantics."""
    cutouts = _cutout_epochs(packet_root)
    grouped: dict[str, list[dict]] = {}
    limitations: set[str] = set()
    for identity in matcher.get("identities", []):
        if not isinstance(identity, dict):
            continue
        for epoch in identity.get("epochs", []):
            if not isinstance(epoch, dict):
                continue
            candid = str(epoch.get("candid", ""))
            cutout = cutouts.get(candid)
            if not cutout:
                continue
            epoch_id, fits_path = cutout
            try:
                with fits.open(fits_path, memmap=False) as hdul:
                    if hdul[0].data is None or np.asarray(hdul[0].data).ndim != 2:
                        raise ValueError("invalid image shape")
                    height, width = np.asarray(hdul[0].data).shape
                    wcs = WCS(hdul[0].header).celestial
                    if not wcs.has_celestial:
                        raise ValueError("celestial WCS unavailable")
                marker = _marker(
                    identity=identity, epoch=epoch, wcs=wcs,
                    width=int(width), height=int(height),
                )
            except (OSError, ValueError, TypeError):
                limitations.add(f"SSO_DISPLAY_WCS_UNAVAILABLE:{epoch_id}")
                continue
            if marker is not None:
                grouped.setdefault(epoch_id, []).append({"candid": candid, **marker})

    epochs: list[dict] = []
    for epoch_id, markers in sorted(grouped.items()):
        markers.sort(key=lambda item: (
            not item["compatible"], item["radial_residual_arcsec"], item["canonical_identity"],
        ))
        visible = markers[:MAX_MARKERS_PER_EPOCH]
        epochs.append({
            "epoch_id": epoch_id,
            "image_index": int(epoch_id.removeprefix("epoch_")) - 1,
            "markers": visible,
            "omitted_marker_count": len(markers) - len(visible),
        })
    return {
        "schema_version": DISPLAY_OVERLAY_VERSION,
        "projection_version": DISPLAY_PROJECTION_VERSION,
        "coordinate_owner": "python_astropy_wcs",
        "epochs": epochs,
        "limitation_codes": sorted(limitations),
    }
