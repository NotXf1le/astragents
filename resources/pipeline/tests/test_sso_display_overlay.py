from __future__ import annotations

import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS

from astragrid_ztf.live.sso.display import build_sso_display_overlay


class SsoDisplayOverlayTests(unittest.TestCase):
    def test_projects_verified_sky_position_into_detection_centered_cutout(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            epoch = root / "observations" / "epoch_001"
            epoch.mkdir(parents=True)
            (epoch / "alert.json").write_text(json.dumps({"candid": "101"}), encoding="utf-8")

            wcs = WCS(naxis=2)
            wcs.wcs.crpix = [5.0, 5.0]
            wcs.wcs.cdelt = np.array([-1.0 / 3600.0, 1.0 / 3600.0])
            wcs.wcs.crval = [150.0, 20.0]
            wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
            fits.PrimaryHDU(
                np.ones((9, 9), dtype=np.float32), header=wcs.to_header()
            ).writeto(epoch / "difference.fits")

            east_ra = 150.0 + 1.0 / (3600.0 * math.cos(math.radians(20.0)))
            overlay = build_sso_display_overlay(root, {
                "identities": [{
                    "canonical_identity": "mpc_number:12345",
                    "designations": ["(12345) Fixture"],
                    "compatible": True,
                    "epochs": [{
                        "candid": "101",
                        "measured_ra_deg": 150.0,
                        "measured_dec_deg": 20.0,
                        "predicted_ra_deg": east_ra,
                        "predicted_dec_deg": 20.0,
                        "radial_residual_arcsec": 1.0,
                        "measurement_uncertainty_arcsec": 0.2,
                        "provider_uncertainty_arcsec": 0.4,
                        "epoch_compatible": True,
                    }],
                }],
            })

            self.assertEqual(overlay["schema_version"], "sso-display-overlay-v1")
            self.assertEqual(overlay["projection_version"], "ztf-cutout-wcs-display-v1")
            self.assertEqual(overlay["limitation_codes"], [])
            self.assertEqual(len(overlay["epochs"]), 1)
            marker = overlay["epochs"][0]["markers"][0]
            self.assertEqual(marker["designation"], "(12345) Fixture")
            self.assertTrue(marker["on_frame"])
            self.assertLess(marker["x_fraction"], 0.5)
            self.assertAlmostEqual(marker["y_fraction"], 0.5, places=5)
            self.assertAlmostEqual(marker["uncertainty_arcsec"], math.hypot(0.2, 0.4))
            self.assertGreater(marker["uncertainty_major_fraction"], 0.0)

    def test_unavailable_provider_uncertainty_is_not_rendered_as_zero(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            epoch = root / "observations" / "epoch_001"
            epoch.mkdir(parents=True)
            (epoch / "alert.json").write_text(json.dumps({"candid": "101"}), encoding="utf-8")
            wcs = WCS(naxis=2)
            wcs.wcs.crpix = [5.0, 5.0]
            wcs.wcs.cdelt = np.array([-1.0 / 3600.0, 1.0 / 3600.0])
            wcs.wcs.crval = [150.0, 20.0]
            wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
            fits.PrimaryHDU(
                np.ones((9, 9), dtype=np.float32), header=wcs.to_header()
            ).writeto(epoch / "difference.fits")
            overlay = build_sso_display_overlay(root, {
                "identities": [{
                    "canonical_identity": "mpc_number:12345",
                    "designations": ["(12345) Fixture"],
                    "epochs": [{
                        "candid": "101", "measured_ra_deg": 150.0,
                        "measured_dec_deg": 20.0, "predicted_ra_deg": 150.0,
                        "predicted_dec_deg": 20.0, "radial_residual_arcsec": 0.0,
                        "measurement_uncertainty_arcsec": 0.2,
                        "provider_uncertainty_arcsec": None, "epoch_compatible": True,
                    }],
                }],
            })
            marker = overlay["epochs"][0]["markers"][0]
            self.assertIsNone(marker["uncertainty_arcsec"])
            self.assertIsNone(marker["uncertainty_major_fraction"])
            self.assertIsNone(marker["uncertainty_minor_fraction"])
            self.assertIsNone(marker["uncertainty_angle_degrees"])

    def test_missing_wcs_produces_a_limitation_without_a_fabricated_marker(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            epoch = root / "observations" / "epoch_001"
            epoch.mkdir(parents=True)
            (epoch / "alert.json").write_text(json.dumps({"candid": "101"}), encoding="utf-8")
            fits.PrimaryHDU(np.ones((9, 9), dtype=np.float32)).writeto(
                epoch / "difference.fits"
            )
            overlay = build_sso_display_overlay(root, {
                "identities": [{
                    "canonical_identity": "mpc_number:12345",
                    "designations": ["(12345) Fixture"],
                    "epochs": [{
                        "candid": "101", "measured_ra_deg": 150.0,
                        "measured_dec_deg": 20.0, "predicted_ra_deg": 150.0,
                        "predicted_dec_deg": 20.0, "radial_residual_arcsec": 0.0,
                        "measurement_uncertainty_arcsec": 0.2,
                        "provider_uncertainty_arcsec": 0.1, "epoch_compatible": True,
                    }],
                }],
            })
            self.assertEqual(overlay["epochs"], [])
            self.assertEqual(
                overlay["limitation_codes"],
                ["SSO_DISPLAY_WCS_UNAVAILABLE:epoch_001"],
            )


if __name__ == "__main__":
    unittest.main()
