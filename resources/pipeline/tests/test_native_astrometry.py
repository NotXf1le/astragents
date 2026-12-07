from __future__ import annotations

import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from jsonschema import Draft202012Validator

from astragrid_ztf.association_epochs import build_association_epoch_index
from astragrid_ztf.measurements import (
    ALERT_POSITION_COVARIANCE_VERSION,
    derive_alert_position_covariance,
    fit_astrometric_motion,
)
from astragrid_ztf.native_astrometry import (
    NATIVE_ASTROMETRY_ALGORITHM_VERSION,
    NativeMeasurementRejected,
    acquire_native_astrometry,
    load_native_astrometry_policy,
    measure_native_position_covariance,
    recompute_native_astrometry,
)


ROOT = Path(__file__).resolve().parents[1]


def _fits_bytes(data: np.ndarray, header: fits.Header | None = None) -> bytes:
    stream = io.BytesIO()
    fits.PrimaryHDU(data=data, header=header).writeto(stream)
    return stream.getvalue()


def _native_products(*, include_frame_rms: bool = True) -> tuple[bytes, bytes, bytes]:
    size = 63
    wcs = WCS(naxis=2)
    wcs.wcs.crpix = [32.0, 32.0]
    wcs.wcs.cdelt = np.asarray([-1.0 / 3600.0, 1.0 / 3600.0])
    wcs.wcs.crval = [10.0, 20.0]
    wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    header = wcs.to_header()
    if include_frame_rms:
        header["ASTRRMS1"] = 0.000025
        header["ASTRRMS2"] = 0.000030

    yy, xx = np.mgrid[:size, :size]
    fitted_x = 31.22
    fitted_y = 30.83
    sigma = 1.45
    source = np.exp(-((xx - fitted_x) ** 2 + (yy - fitted_y) ** 2) / (2.0 * sigma**2))
    source /= source.sum()
    deterministic_noise = 0.025 * np.sin(xx * 0.73 + yy * 0.31)
    difference = 7.0 + 0.003 * xx - 0.002 * yy + 2200.0 * source + deterministic_noise

    psf_size = 25
    py, px = np.mgrid[:psf_size, :psf_size]
    psf_center = (psf_size - 1) / 2.0
    psf = np.exp(
        -((px - psf_center) ** 2 + (py - psf_center) ** 2) / (2.0 * sigma**2)
    )
    psf /= psf.sum()
    mask = np.zeros((size, size), dtype=np.int16)
    return (
        _fits_bytes(difference.astype(np.float32), header),
        _fits_bytes(psf.astype(np.float32)),
        _fits_bytes(mask),
    )


def _candidate() -> SimpleNamespace:
    return SimpleNamespace(
        candid=123456789012345678,
        pid=1234567890123,
        field=42,
        rcid=5,
        fid=2,
        jd=2460310.54321,
        ra=10.0,
        dec=20.0,
        isdiffpos=True,
        magpsf=18.0,
        sigmapsf=0.05,
        nbad=0,
        mindtoedge=100.0,
        drb=0.99,
        exptime=30.0,
    )


class NativeAstrometryTests(unittest.TestCase):
    def test_alert_measurements_produce_conservative_isotropic_covariance(self):
        candidate = SimpleNamespace(
            aimage=1.4,
            bimage=1.1,
            fwhm=3.0,
            snr_psf=10.0,
            chipsf=4.0,
        )

        measurement = derive_alert_position_covariance(candidate)

        expected_sigma = float(np.hypot(1.4 * 1.01 / 10.0 * 2.0, 0.085))
        self.assertIsNotNone(measurement)
        self.assertEqual(measurement["position_uncertainty_origin"], "DERIVED")
        self.assertEqual(
            measurement["position_uncertainty_provenance"],
            ALERT_POSITION_COVARIANCE_VERSION,
        )
        self.assertAlmostEqual(
            measurement["position_uncertainty_arcsec"], expected_sigma, places=12
        )
        self.assertAlmostEqual(
            measurement["position_sigma_ra_cosdec_arcsec"], expected_sigma, places=12
        )
        self.assertAlmostEqual(
            measurement["position_sigma_dec_arcsec"], expected_sigma, places=12
        )
        self.assertEqual(measurement["position_correlation"], 0.0)
        self.assertEqual(
            measurement["position_covariance_arcsec2"],
            [[expected_sigma**2, 0.0], [0.0, expected_sigma**2]],
        )

    def test_alert_covariance_is_unavailable_without_width_or_snr(self):
        self.assertIsNone(
            derive_alert_position_covariance(
                SimpleNamespace(fwhm=None, aimage=None, bimage=None, snr_psf=10.0)
            )
        )
        self.assertIsNone(
            derive_alert_position_covariance(
                SimpleNamespace(fwhm=2.0, aimage=None, bimage=None, snr_psf=None)
            )
        )

    def test_native_psf_wcs_fit_produces_positive_definite_sky_covariance(self):
        difference, psf, mask = _native_products()
        result = measure_native_position_covariance(
            difference,
            psf,
            mask,
            alert_ra_deg=10.0,
            alert_dec_deg=20.0,
        )
        measurement = result["measurement"]
        covariance = np.asarray(measurement["position_covariance_arcsec2"])

        self.assertEqual(result["status"], "AVAILABLE")
        self.assertEqual(measurement["position_uncertainty_origin"], "MEASURED")
        self.assertEqual(
            measurement["position_uncertainty_provenance"],
            NATIVE_ASTROMETRY_ALGORITHM_VERSION,
        )
        self.assertTrue(np.all(np.linalg.eigvalsh(covariance) > 0))
        self.assertAlmostEqual(
            measurement["position_uncertainty_arcsec"],
            float(np.sqrt(np.max(np.linalg.eigvalsh(covariance)))),
            places=12,
        )
        self.assertLess(result["diagnostics"]["centroid_residual_px"], 0.5)
        self.assertGreater(result["diagnostics"]["fit_snr"], 5.0)

    def test_acquisition_preserves_inputs_and_replays_without_network(self):
        candidate = _candidate()
        difference, psf, mask = _native_products()
        metadata = (
            "pid,filefracday,field,ccdid,qid,filtercode,imgtypecode,obsjd,seeing\n"
            "1234567890123,20240101012345,42,2,2,zr,o,2460310.54321,2.1\n"
        ).encode("utf-8")
        requests: list[str] = []

        def fetch(url: str, _params: dict[str, str] | None, _limit: int, _timeout: float) -> bytes:
            requests.append(url)
            if "/search/" in url:
                return metadata
            if url.endswith("scimrefdiffimg.fits.fz"):
                return difference
            if url.endswith("diffimgpsf.fits"):
                return psf
            if url.endswith("mskimg.fits"):
                return mask
            raise AssertionError(url)

        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            artifact = acquire_native_astrometry(
                candidate,
                epoch_id="epoch_001",
                candid=str(candidate.candid),
                folder=folder,
                eligible=True,
                fetch=fetch,
            )
            replay = recompute_native_astrometry(folder, artifact)
            schema = json.loads(
                (ROOT / "schemas/native_astrometry.schema.json").read_text(encoding="utf-8")
            )
            schema_errors = list(Draft202012Validator(schema).iter_errors(artifact))

            self.assertEqual(schema_errors, [])
            self.assertEqual(len(requests), 4)
            self.assertEqual(artifact["status"], "AVAILABLE")
            self.assertEqual(replay["measurement"], artifact["measurement"])
            self.assertEqual(replay["diagnostics"], artifact["diagnostics"])
            self.assertEqual((folder / "native_metadata.csv").read_bytes(), metadata)
            for product in artifact["products"]:
                self.assertTrue((folder / product["path"]).is_file())
            tampered = json.loads(json.dumps(artifact))
            tampered["metadata"]["matched_row"]["field"] = "43"
            with self.assertRaisesRegex(
                NativeMeasurementRejected,
                "NATIVE_METADATA_EVIDENCE_MISMATCH",
            ):
                recompute_native_astrometry(folder, tampered)

    def test_empty_archive_result_is_explicitly_unavailable(self):
        candidate = _candidate()
        metadata = b"pid,filefracday,field,ccdid,qid,filtercode,imgtypecode,obsjd,seeing\n"

        def fetch(url: str, _params: dict[str, str] | None, _limit: int, _timeout: float) -> bytes:
            if "/search/" not in url:
                raise AssertionError("products must not be requested after an empty metadata result")
            return metadata

        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            artifact = acquire_native_astrometry(
                candidate,
                epoch_id="epoch_001",
                candid=str(candidate.candid),
                folder=folder,
                eligible=True,
                fetch=fetch,
            )

            self.assertEqual(artifact["status"], "UNAVAILABLE")
            self.assertEqual(
                artifact["limitation_codes"],
                ["NATIVE_ARCHIVE_METADATA_NOT_AVAILABLE"],
            )
            self.assertIsNone(artifact["measurement"])
            self.assertTrue((folder / "native_metadata.csv").is_file())

    def test_missing_frame_astrometric_rms_rejects_measurement(self):
        difference, psf, mask = _native_products(include_frame_rms=False)
        with self.assertRaisesRegex(
            NativeMeasurementRejected,
            "NATIVE_FRAME_ASTROMETRIC_RMS_MISSING",
        ):
            measure_native_position_covariance(
                difference,
                psf,
                mask,
                alert_ra_deg=10.0,
                alert_dec_deg=20.0,
            )

    def test_fatal_native_mask_pixels_are_excluded_from_covariance_fit(self):
        difference, psf, mask_payload = _native_products()
        baseline = measure_native_position_covariance(
            difference,
            psf,
            mask_payload,
            alert_ra_deg=10.0,
            alert_dec_deg=20.0,
        )
        with fits.open(io.BytesIO(mask_payload), memmap=False) as hdul:
            mask = np.asarray(hdul[0].data).copy()
        mask[31, 31] = 1 << 8
        result = measure_native_position_covariance(
            difference,
            psf,
            _fits_bytes(mask),
            alert_ra_deg=10.0,
            alert_dec_deg=20.0,
        )

        self.assertEqual(result["status"], "AVAILABLE")
        self.assertGreater(result["diagnostics"]["fatal_masked_fraction_fit"], 0.0)
        self.assertEqual(
            result["diagnostics"]["valid_fit_pixels"],
            baseline["diagnostics"]["valid_fit_pixels"] - 1,
        )

    def test_motion_fit_uses_full_covariance_and_preserves_it_in_inputs(self):
        rows = []
        covariance = [[0.04, 0.018], [0.018, 0.09]]
        for index, (dra, ddec) in enumerate(((0.0, 0.0), (1.0, 0.5), (2.0, 1.0))):
            rows.append({
                "epoch_id": f"epoch_{index + 1:03d}",
                "candid": str(100 + index),
                "jd": 100.0 + index,
                "ra_deg": 10.0,
                "dec_deg": 20.0,
                "dra_arcsec": dra,
                "ddec_arcsec": ddec,
                "isdiffpos": True,
                "valid_alert_positive_detection": True,
                "position_uncertainty_arcsec": float(
                    np.sqrt(np.max(np.linalg.eigvalsh(np.asarray(covariance))))
                ),
                "position_uncertainty_origin": "MEASURED",
                "position_uncertainty_provenance": NATIVE_ASTROMETRY_ALGORITHM_VERSION,
                "position_covariance_arcsec2": covariance,
            })

        result = fit_astrometric_motion(rows, enforce_epoch_eligibility=True)

        self.assertEqual(result["model_version"], "astrometric-h0-h1-live-v4")
        self.assertEqual(result["classification"], "moving_supported")
        self.assertAlmostEqual(result["parameters"]["mu_ra_arcsec_per_day"], 1.0, places=10)
        self.assertAlmostEqual(result["parameters"]["mu_dec_arcsec_per_day"], 0.5, places=10)
        self.assertEqual(result["astrometric_inputs"][0]["position_covariance_arcsec2"], covariance)
        self.assertFalse(result["input_summary"]["default_position_uncertainty_used"])

    def test_association_index_receives_selected_epoch_uncertainty(self):
        candidate = _candidate()
        alert = SimpleNamespace(
            candid=candidate.candid,
            objectId="ZTF_NATIVE_TEST",
            candidate=candidate,
        )
        rule = json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8"))["detection_rule"]
        evidence = {
            str(candidate.candid): {
                "position_uncertainty_arcsec": 0.12,
                "position_uncertainty_origin": "MEASURED",
                "position_uncertainty_provenance": NATIVE_ASTROMETRY_ALGORITHM_VERSION,
                "position_sigma_ra_cosdec_arcsec": 0.1,
                "position_sigma_dec_arcsec": 0.12,
                "position_correlation": 0.2,
                "position_covariance_arcsec2": [[0.01, 0.0024], [0.0024, 0.0144]],
            }
        }
        index = build_association_epoch_index(
            [alert],
            requested_object_id="ZTF_NATIVE_TEST",
            cutoff_jd=candidate.jd,
            detection_rule=rule,
            source_summary={
                "returned_record_count": 1,
                "deduplicated_full_alert_count": 1,
                "fallback_source": "none",
                "duplicate_candid_conflicts": 0,
                "duplicate_conflicts": [],
                "conflict_candids": set(),
            },
            cutout_selected_candids=[str(candidate.candid)],
            position_evidence_by_candid=evidence,
        )

        self.assertEqual(index["epochs"][0]["position_uncertainty_arcsec"], 0.12)
        self.assertEqual(index["epochs"][0]["position_uncertainty_origin"], "MEASURED")
        self.assertEqual(
            index["epochs"][0]["position_covariance_arcsec2"],
            evidence[str(candidate.candid)]["position_covariance_arcsec2"],
        )

    def test_policy_is_pinned_and_enabled(self):
        policy = load_native_astrometry_policy()
        self.assertTrue(policy["enabled"])
        self.assertEqual(policy["algorithm_version"], NATIVE_ASTROMETRY_ALGORITHM_VERSION)


if __name__ == "__main__":
    unittest.main()
