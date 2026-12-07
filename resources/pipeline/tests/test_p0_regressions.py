from __future__ import annotations

import csv
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import PropertyMock, patch

import numpy as np
from astropy.io import fits
from jsonschema import validate

from astragrid_ztf.detection_reconciliation import (
    DETECTION_EVENT_RECONCILIATION_VERSION,
    reconcile_detection_sources,
)
from astragrid_ztf.cli import PACKET_PROGRESS_PREFIX, _write_packet_progress
from astragrid_ztf.packet import build_packet
from astragrid_ztf.measurements import fit_astrometric_motion
from astragrid_ztf.render import MAX_CUTOUT_PIXELS, validated_fits_image_shape, write_sanitized_fits
from astragrid_ztf.util import build_sha256sums
from astragrid_ztf.verifier import _verify_detection_source_ledger, verify_science_packet

ROOT = Path(__file__).resolve().parents[1]


def fits_blob(data: np.ndarray) -> bytes:
    stream = io.BytesIO()
    fits.PrimaryHDU(np.asarray(data, dtype=np.float32)).writeto(stream)
    return stream.getvalue()


def base_candidate(**overrides):
    values = {
        "jd": 100.0,
        "fid": 2,
        "band": "r",
        "candid": 101,
        "pid": 2001,
        "field": 42,
        "rcid": 7,
        "magpsf": 19.0,
        "sigmapsf": 0.1,
        "diffmaglim": 20.0,
        "isdiffpos": True,
        "fwhm": 2.0,
        "elong": 1.0,
        "nneg": 0,
        "nbad": 0,
        "mindtoedge": 100.0,
        "chipsf": 1.0,
        "scorr": 10.0,
        "snr_psf": 10.0,
        "snr_ap": 8.0,
        "distnr": 10.0,
        "magnr": 20.0,
        "distpsnr1": 10.0,
        "sgscore1": 0.2,
        "ssdistnr": -999.0,
        "ssnamenr": None,
        "drb": 0.99,
        "drbversion": "d6_m9",
        "rb": 0.9,
        "ra": 10.0,
        "dec": 20.0,
        "ndethist": 5,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


class P0RegressionTests(unittest.TestCase):
    def test_fits_declared_pixel_limit_is_checked_before_data_materialization(self):
        safe = fits.PrimaryHDU()
        safe.header["NAXIS"] = 2
        safe.header["NAXIS1"] = 2_000
        safe.header["NAXIS2"] = 2_000
        self.assertEqual(validated_fits_image_shape(safe), (2_000, 2_000))

        oversized = fits.PrimaryHDU()
        oversized.header["NAXIS"] = 2
        oversized.header["NAXIS1"] = MAX_CUTOUT_PIXELS + 1
        oversized.header["NAXIS2"] = 1
        with patch.object(
            type(oversized),
            "data",
            new_callable=PropertyMock,
            side_effect=AssertionError("pixel data must not be materialized"),
        ):
            with self.assertRaisesRegex(ValueError, "Unsafe FITS image shape"):
                validated_fits_image_shape(oversized)

    def test_packet_progress_transport_uses_only_stderr_ndjson(self):
        event = {
            "schema_version": "live-packet-build-progress-v1",
            "stage": "acquiring_epoch",
            "completed_epochs": 2,
            "total_epochs": 8,
        }
        stdout = io.StringIO()
        stderr = io.StringIO()

        with redirect_stdout(stdout), redirect_stderr(stderr):
            _write_packet_progress(event)

        self.assertEqual(stdout.getvalue(), "")
        self.assertEqual(
            stderr.getvalue(),
            PACKET_PROGRESS_PREFIX
            + json.dumps(event, separators=(",", ":"))
            + "\n",
        )

    def test_scientific_fits_preserves_nan_and_writes_bad_pixel_mask(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            destination = root / "difference.fits"
            data = np.ones((9, 9), dtype=np.float32)
            data[4, 4] = np.nan
            write_sanitized_fits(
                fits_blob(data),
                destination,
                epoch=1,
                plane="difference",
            )
            with fits.open(destination, memmap=False) as hdul:
                self.assertTrue(np.isnan(hdul[0].data[4, 4]))
            self.assertTrue((root / "difference_bad_pixel_mask.fits").exists())
            self.assertTrue((root / "difference_bad_pixel_mask.png").exists())
            self.assertTrue((root / "bad_pixel_mask.fits").exists())
            self.assertTrue((root / "bad_pixel_mask.png").exists())

    def test_packet_counts_negative_subtractions_separately_from_valid_positive_alerts(self):
        current = base_candidate(candid=101, jd=100.0, isdiffpos=True)
        negative = base_candidate(
            candid=99,
            jd=99.0,
            isdiffpos=False,
            magpsf=18.5,
        )
        low_snr = base_candidate(
            candid=98,
            jd=98.0,
            isdiffpos=True,
            sigmapsf=1.0,
            snr_psf=1.0,
        )
        alert = SimpleNamespace(candid=101, objectId="ZTF_TEST", candidate=current)
        full = SimpleNamespace(
            **alert.__dict__,
            prv_candidates=[negative, low_snr],
            prv_nondetections=[],
            fp_hists=[],
            properties={},
        )
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(pixels),
            cutoutTemplate=fits_blob(pixels),
            cutoutDifference=fits_blob(pixels),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [alert],
                lambda *_args, **_kwargs: {},
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: full,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temp, patch(
            "astragrid_ztf.packet.client", fake_client
        ):
            result = build_packet(
                object_id="ZTF_TEST",
                output_dir=Path(temp) / "public",
                private_output_dir=Path(temp) / "private",
                snapshot_jd=100.0,
                secret="long-enough-secret",
            )
        self.assertEqual(result["counts"]["alert_positive_detections"], 1)
        self.assertEqual(result["counts"]["alert_negative_detections"], 1)
        self.assertEqual(result["counts"]["ndethist"], 5)

    def test_detection_reconciliation_prefers_full_alert_over_history_echo(self):
        primary = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        history = SimpleNamespace(
            jd=100.0,
            band="r",
            isdiffpos=False,
            magpsf=19.00004,
            sigmapsf=0.1,
            psfFlux=-120.006,
            psfFluxErr=4.0002536,
            ra=10.0,
            dec=20.0,
        )

        records, _ledger = reconcile_detection_sources([
            ("get_alerts", primary, 101),
            ("prv_candidate", history, None),
        ])

        self.assertEqual(records, [(primary, "101", "event_000001")])

    def test_detection_reconciliation_preserves_distinct_candids_in_one_exposure(self):
        first = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        second = base_candidate(
            candid=102,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-80.0,
            psfFluxErr=3.0,
        )
        history = SimpleNamespace(
            jd=100.0,
            band="r",
            isdiffpos=False,
            psfFlux=-80.004,
            psfFluxErr=3.0001902,
            ra=10.0,
            dec=20.0,
        )

        records, _ledger = reconcile_detection_sources([
            ("get_alerts", first, 101),
            ("get_alerts", second, 102),
            ("prv_candidate", history, None),
        ])

        self.assertEqual({candid for _point, candid, _event_id in records}, {"101", "102"})

    def test_detection_reconciliation_fails_closed_on_ambiguous_history(self):
        first = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        second = base_candidate(
            candid=102,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        history = SimpleNamespace(
            jd=100.0,
            band="r",
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
            ra=10.0,
            dec=20.0,
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "DETECTION_EVENT_RECONCILIATION_AMBIGUOUS",
        ):
            reconcile_detection_sources([
                ("get_alerts", first, 101),
                ("get_alerts", second, 102),
                ("prv_candidate", history, None),
            ])

    def test_detection_reconciliation_fails_closed_on_sign_conflict(self):
        primary = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        conflicting_history = SimpleNamespace(
            jd=100.0,
            band="r",
            isdiffpos=True,
            psfFlux=-120.0,
            psfFluxErr=4.0,
            ra=10.0,
            dec=20.0,
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "DETECTION_EVENT_RECONCILIATION_CONFLICT",
        ):
            reconcile_detection_sources([
                ("get_alerts", primary, 101),
                ("prv_candidate", conflicting_history, None),
            ])

    def test_same_candid_all_sources_are_checked_pairwise(self):
        anchor = SimpleNamespace(jd=100.0, band="r", isdiffpos=False)
        first_detail = SimpleNamespace(
            jd=100.0, band="r", isdiffpos=False, ra=10.0, dec=20.0,
        )
        conflicting_detail = SimpleNamespace(
            jd=100.0, band="r", isdiffpos=False, ra=11.0, dec=20.0,
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "DETECTION_EVENT_RECONCILIATION_CONFLICT",
        ):
            reconcile_detection_sources([
                ("get_alerts", anchor, 101),
                ("get_object_current", first_detail, 101),
                ("prv_candidate", conflicting_detail, 101),
            ])

    def test_detection_reconciliation_does_not_merge_close_exposures(self):
        primary = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        later_history = SimpleNamespace(
            jd=100.0000001,
            band="r",
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
            ra=10.0,
            dec=20.0,
        )

        records, _ledger = reconcile_detection_sources([
            ("get_alerts", primary, 101),
            ("prv_candidate", later_history, None),
        ])

        self.assertEqual(len(records), 2)

    def test_detection_reconciliation_fails_on_same_epoch_measurement_conflict(self):
        primary = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        distinct_history = SimpleNamespace(
            jd=100.0,
            band="r",
            isdiffpos=False,
            psfFlux=-120.024,
            psfFluxErr=4.0008,
            ra=10.0,
            dec=20.0,
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "DETECTION_EVENT_RECONCILIATION_CONFLICT",
        ):
            reconcile_detection_sources([
                ("get_alerts", primary, 101),
                ("prv_candidate", distinct_history, None),
            ])

    def test_candidless_history_transport_jitter_merges_once(self):
        first = SimpleNamespace(
            jd=100.0, band="r", isdiffpos=False,
            psfFlux=-120.0, psfFluxErr=4.0, ra=10.0, dec=20.0,
        )
        echo = SimpleNamespace(
            jd=100.0, band="r", isdiffpos=False,
            psfFlux=-120.006, psfFluxErr=4.0002536, ra=10.0, dec=20.0,
        )
        records, ledger = reconcile_detection_sources([
            ("prv_candidate", first, None),
            ("prv_candidate", echo, None),
        ])
        self.assertEqual(len(records), 1)
        self.assertEqual(ledger["counts"], {
            "source_record_count": 2,
            "canonical_event_count": 1,
            "merged_source_record_count": 1,
        })

    def test_candidless_history_same_flux_different_coordinates_fails_closed(self):
        first = SimpleNamespace(
            jd=100.0, band="r", isdiffpos=False,
            psfFlux=-120.0, psfFluxErr=4.0, ra=10.0, dec=20.0,
        )
        displaced = SimpleNamespace(**{**first.__dict__, "ra": 11.0})
        with self.assertRaisesRegex(RuntimeError, "DETECTION_EVENT_RECONCILIATION_CONFLICT"):
            reconcile_detection_sources([
                ("prv_candidate", first, None),
                ("prv_candidate", displaced, None),
            ])

    def test_single_candidless_history_without_identity_fails_closed(self):
        first = SimpleNamespace(jd=100.0, band="r", isdiffpos=False)
        with self.assertRaisesRegex(
            RuntimeError,
            "DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE",
        ):
            reconcile_detection_sources([("prv_candidate", first, None)])

    def test_verifier_detects_history_only_events_split_in_the_source_ledger(self):
        measurement = {
            "jd": 100.0, "band": "r", "isdiffpos": False,
            "pid": None, "field": None, "rcid": None,
            "magpsf": 19.0, "sigmapsf": 0.1, "diffmaglim": 20.0,
            "psfFlux": -120.0, "psfFluxErr": 4.0,
            "snr_psf": 30.0,
            "nbad": None, "nneg": None, "mindtoedge": None,
            "drb": None, "drbversion": None,
            "ra_offset_deg": 0.0, "dec_offset_deg": 0.0,
        }
        ledger = {
            "schema_version": "ztf-detection-source-ledger-v1",
            "reconciliation_version": DETECTION_EVENT_RECONCILIATION_VERSION,
            "status": "COMPLETE",
            "counts": {
                "source_record_count": 2,
                "canonical_event_count": 2,
                "merged_source_record_count": 0,
            },
            "records": [
                {
                    "source_record_id": f"prv_candidate:{index:06d}",
                    "source_kind": "prv_candidate",
                    "source_index": index,
                    "candid": None,
                    "measurement": measurement,
                    "disposition": "CANONICAL",
                    "canonical_event_id": f"event_{index:06d}",
                }
                for index in (1, 2)
            ],
            "events": [
                {
                    "canonical_event_id": f"event_{index:06d}",
                    "candid": None,
                    "selected_source_record_id": f"prv_candidate:{index:06d}",
                    "source_record_ids": [f"prv_candidate:{index:06d}"],
                }
                for index in (1, 2)
            ],
        }
        timeline_rows = [
            {"canonical_event_id": f"event_{index:06d}", "candid": "", **measurement}
            for index in (1, 2)
        ]
        with tempfile.TemporaryDirectory() as temp:
            packet = Path(temp)
            (packet / "verification").mkdir()
            (packet / "verification" / "detection_source_ledger.json").write_text(
                json.dumps(ledger), encoding="utf-8"
            )
            discrepancies, _rows, _ledger = _verify_detection_source_ledger(
                packet,
                {"mode": "live"},
                timeline_rows,
                json.loads((ROOT / "config/quorum.json").read_text())["detection_rule"],
            )
        self.assertTrue(any(
            item.get("error") == "unreconciled_detection_source_events"
            for item in discrepancies
        ))

    def test_packet_reconciles_negative_history_echo_before_counting(self):
        current = base_candidate(
            candid=101,
            jd=100.0,
            isdiffpos=False,
            psfFlux=-120.0,
            psfFluxErr=4.0,
        )
        history = SimpleNamespace(
            jd=100.0,
            band="r",
            isdiffpos=False,
            magpsf=19.00004,
            sigmapsf=0.1,
            diffmaglim=20.0,
            psfFlux=-120.006,
            psfFluxErr=4.0002536,
            ra=10.0,
            dec=20.0,
        )
        alert = SimpleNamespace(candid=101, objectId="ZTF_TEST", candidate=current)
        full = SimpleNamespace(
            **alert.__dict__,
            prv_candidates=[history],
            prv_nondetections=[],
            fp_hists=[],
            properties={},
        )
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(pixels),
            cutoutTemplate=fits_blob(pixels),
            cutoutDifference=fits_blob(pixels),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [alert],
                lambda *_args, **_kwargs: {},
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: full,
                lambda: None,
            )

        progress_events = []
        with tempfile.TemporaryDirectory() as temp, patch(
            "astragrid_ztf.packet.client", fake_client
        ):
            result = build_packet(
                object_id="ZTF_TEST",
                output_dir=Path(temp) / "public",
                private_output_dir=Path(temp) / "private",
                snapshot_jd=100.0,
                secret="long-enough-secret",
                progress=progress_events.append,
            )
            with zipfile.ZipFile(result["public_zip"]) as archive:
                packet = json.loads(archive.read("packet.json"))
                ledger = json.loads(
                    archive.read("verification/detection_source_ledger.json")
                )
                rows = list(
                    csv.DictReader(
                        io.StringIO(archive.read("timeline/detections.csv").decode("utf-8"))
                    )
                )

        self.assertEqual(result["counts"]["alert_negative_detections"], 1)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["candid"], "101")
        self.assertEqual(rows[0]["canonical_event_id"], "event_000001")
        self.assertEqual(ledger["counts"]["source_record_count"], 3)
        self.assertEqual(ledger["counts"]["canonical_event_count"], 1)
        self.assertEqual(ledger["counts"]["merged_source_record_count"], 2)
        self.assertEqual(
            progress_events,
            [
                {
                    "schema_version": "live-packet-build-progress-v1",
                    "stage": "acquiring_epoch",
                    "completed_epochs": 0,
                    "total_epochs": 1,
                },
                {
                    "schema_version": "live-packet-build-progress-v1",
                    "stage": "epoch_completed",
                    "completed_epochs": 1,
                    "total_epochs": 1,
                },
                {
                    "schema_version": "live-packet-build-progress-v1",
                    "stage": "finalizing_packet",
                    "completed_epochs": 1,
                    "total_epochs": 1,
                },
            ],
        )
        self.assertEqual(
            packet["policy"]["detection_event_reconciliation_version"],
            DETECTION_EVENT_RECONCILIATION_VERSION,
        )

    def test_packet_reconciles_get_object_current_even_when_candid_already_exists(self):
        alert_candidate = base_candidate(
            candid=101, jd=100.0, isdiffpos=False,
            psfFlux=-120.0, psfFluxErr=4.0,
        )
        current_candidate = base_candidate(
            candid=101, jd=100.0, isdiffpos=False,
            psfFlux=-140.0, psfFluxErr=4.0,
        )
        alert = SimpleNamespace(candid=101, objectId="ZTF_TEST", candidate=alert_candidate)
        full = SimpleNamespace(
            candid=101, objectId="ZTF_TEST", candidate=current_candidate,
            prv_candidates=[], prv_nondetections=[], fp_hists=[], properties={},
        )
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(pixels),
            cutoutTemplate=fits_blob(pixels),
            cutoutDifference=fits_blob(pixels),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [alert],
                lambda *_args, **_kwargs: {},
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: full,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temp, patch(
            "astragrid_ztf.packet.client", fake_client
        ), self.assertRaisesRegex(
            RuntimeError,
            "DETECTION_EVENT_RECONCILIATION_CONFLICT",
        ):
            build_packet(
                object_id="ZTF_TEST",
                output_dir=Path(temp) / "public",
                private_output_dir=Path(temp) / "private",
                snapshot_jd=100.0,
                secret="long-enough-secret",
            )

    def test_live_packet_uses_trigger_ndethist_not_future_broker_state(self):
        visible_candidate = base_candidate(candid=100, jd=100.0, ndethist=1)
        future_candidate = base_candidate(candid=101, jd=101.0, ndethist=99)
        visible = SimpleNamespace(candid=100, objectId="ZTF_TEST", candidate=visible_candidate)
        future = SimpleNamespace(candid=101, objectId="ZTF_TEST", candidate=future_candidate)
        full = SimpleNamespace(
            **future.__dict__,
            prv_candidates=[visible_candidate],
            prv_nondetections=[],
            fp_hists=[],
            properties={},
        )
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(pixels),
            cutoutTemplate=fits_blob(pixels),
            cutoutDifference=fits_blob(pixels),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [visible, future],
                lambda *_args, **_kwargs: {},
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: full,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temp, patch(
            "astragrid_ztf.packet.client", fake_client
        ):
            result = build_packet(
                object_id="ZTF_TEST",
                output_dir=Path(temp) / "public",
                private_output_dir=Path(temp) / "private",
                snapshot_jd=100.0,
                trigger_candid="100",
                secret="long-enough-secret",
            )
        self.assertEqual(result["counts"]["ndethist"], 1)

    def test_motion_is_fit_from_relative_astrometry_not_recentered_pngs(self):
        fit = fit_astrometric_motion(
            [
                {"epoch_id": "epoch_001", "jd": 100.0, "dra_arcsec": 0.0, "ddec_arcsec": 0.0},
                {"epoch_id": "epoch_002", "jd": 101.0, "dra_arcsec": 2.0, "ddec_arcsec": 1.0},
                {"epoch_id": "epoch_003", "jd": 102.0, "dra_arcsec": 4.0, "ddec_arcsec": 2.0},
            ],
            default_uncertainty_arcsec=0.1,
        )
        self.assertEqual(fit["classification"], "moving_supported")
        self.assertAlmostEqual(fit["parameters"]["mu_ra_arcsec_per_day"], 2.0, places=6)
        self.assertIsNotNone(fit["parameters"]["speed_uncertainty"])
        self.assertIsNotNone(fit["fit_quality"]["delta_bic_h0_minus_h1"])

    def test_missing_fits_makes_verification_indeterminate_or_fail(self):
        config = json.loads((ROOT / "config/quorum.json").read_text())
        with tempfile.TemporaryDirectory() as temp:
            packet = Path(temp)
            (packet / "timeline").mkdir()
            (packet / "observations").mkdir()
            (packet / "packet.json").write_text(
                json.dumps(
                    {
                        "schema_version": "2.2",
                        "packet_id": "agpkt_0123456789abcdef",
                        "counts": {
                            "alert_positive_detections": 0,
                            "alert_negative_detections": 0,
                            "distinct_nights": 0,
                        },
                    }
                )
            )
            (packet / "timeline" / "detections.csv").write_text("candid,isdiffpos,magpsf,sigmapsf,snr_psf\n")
            (packet / "timeline" / "epoch_metrics.json").write_text(
                json.dumps({"epochs": []})
            )
            (packet / "timeline" / "motion_fit.json").write_text(
                json.dumps({"classification": "unresolved"})
            )
            (packet / "SHA256SUMS").write_text(build_sha256sums(packet))
            result = verify_science_packet(packet, config)
        self.assertIn(result["status"], {"FAIL", "INDETERMINATE"})
        self.assertFalse(result["reproduction_pass"])
        self.assertTrue(
            any(item.get("error") == "declared_count_missing" for item in result["discrepancies"])
        )
        self.assertEqual(
            result["algorithm_versions"]["detection_event_reconciliation"],
            DETECTION_EVENT_RECONCILIATION_VERSION,
        )
        self.assertTrue(any(
            item.get("error") == "detection_source_ledger_missing_or_unreadable"
            for item in result["discrepancies"]
        ))
        validate(result, json.loads((ROOT / "schemas/verification_report.schema.json").read_text()))

    def test_verifier_rejects_a_pre_v22_unversioned_packet(self):
        config = json.loads((ROOT / "config/quorum.json").read_text())
        with tempfile.TemporaryDirectory() as temp:
            packet = Path(temp)
            timeline = packet / "timeline"
            timeline.mkdir()
            (packet / "observations").mkdir()
            (packet / "packet.json").write_text(
                json.dumps(
                    {
                        "schema_version": "2.1",
                        "packet_id": "agpkt_0123456789abcdef",
                        "mode": "live",
                        "counts": {
                            "alert_positive_detections": 0,
                            "alert_negative_detections": 0,
                            "upper_limits": 0,
                            "forced_photometry_measurements": 0,
                            "ndethist": 0,
                            "cutout_epochs": 0,
                            "distinct_nights": 0,
                        },
                    }
                )
            )
            (timeline / "detections.csv").write_text(
                "candid,jd,band,isdiffpos,psfFlux,psfFluxErr\n",
                encoding="utf-8",
            )
            (timeline / "nondetections.csv").write_text("time\n", encoding="utf-8")
            (timeline / "forced_photometry.csv").write_text("time\n", encoding="utf-8")
            (timeline / "epoch_metrics.json").write_text(
                json.dumps({"epochs": []}), encoding="utf-8"
            )
            (timeline / "motion_fit.json").write_text(
                json.dumps({"classification": "unresolved"}), encoding="utf-8"
            )
            (packet / "SHA256SUMS").write_text(
                build_sha256sums(packet), encoding="utf-8"
            )

            result = verify_science_packet(packet, config)

        self.assertEqual(result["status"], "FAIL")
        self.assertFalse(result["reproduction_pass"])
        self.assertTrue(
            any(
                item.get("error") == "detection_event_reconciliation_version_missing"
                for item in result["discrepancies"]
            )
        )
        self.assertTrue(any(
            item.get("error") == "packet_schema_invalid"
            for item in result["discrepancies"]
        ))
        self.assertEqual(
            result["algorithm_versions"]["detection_event_reconciliation"],
            DETECTION_EVENT_RECONCILIATION_VERSION,
        )

    def test_center_nan_is_preserved_and_reported_as_data_quality_warning(self):
        config = json.loads((ROOT / "config/quorum.json").read_text())
        with tempfile.TemporaryDirectory() as temp:
            packet = Path(temp)
            epoch = packet / "observations" / "epoch_001"
            timeline = packet / "timeline"
            epoch.mkdir(parents=True)
            timeline.mkdir()
            pixels = np.ones((9, 9), dtype=np.float32)
            pixels[4, 4] = np.nan
            write_sanitized_fits(
                fits_blob(pixels),
                epoch / "difference.fits",
                epoch=1,
                plane="difference",
            )
            counts = {
                "alert_positive_detections": 0,
                "alert_negative_detections": 0,
                "distinct_nights": 0,
            }
            (packet / "packet.json").write_text(
                json.dumps(
                    {
                        "schema_version": "2.2",
                        "packet_id": "agpkt_0123456789abcdef",
                        "counts": counts,
                    }
                )
            )
            (timeline / "detections.csv").write_text(
                "candid,isdiffpos,magpsf,sigmapsf,snr_psf\n"
            )
            (timeline / "epoch_metrics.json").write_text(
                json.dumps({"epochs": [{"epoch_id": "epoch_001", "jd": 1.0, "dra_arcsec": 0.0, "ddec_arcsec": 0.0}]})
            )
            (timeline / "motion_fit.json").write_text(
                json.dumps({"classification": "unresolved"})
            )
            (packet / "SHA256SUMS").write_text(build_sha256sums(packet))
            result = verify_science_packet(packet, config)
            with fits.open(epoch / "difference.fits", memmap=False) as hdul:
                self.assertTrue(np.isnan(hdul[0].data[4, 4]))
        self.assertTrue(any("candidate-centered 5x5" in warning for warning in result["warnings"]))

if __name__ == "__main__":
    unittest.main()


class TestDrbProvenance(unittest.TestCase):
    def test_rb_only_echo_is_not_drb_conflict(self):
        main = base_candidate(drb=0.99, drbversion="d6_m7", rbversion="t17_f5_c3")
        historical = base_candidate(drb=None, drbversion=None, rbversion="t17_f5_c3")
        records, ledger = reconcile_detection_sources([
            ("get_alerts", main, 101), ("prv_candidate", historical, 101)
        ])
        self.assertEqual(len(records), 1)
        prior = next(x for x in ledger["records"] if x["source_kind"] == "prv_candidate")
        self.assertIsNone(prior["measurement"]["drbversion"])

    def test_explicit_drb_conflict_remains_rejected(self):
        main = base_candidate(drb=0.99, drbversion="d6_m7")
        historical = base_candidate(drb=0.99, drbversion="d6_m9")
        with self.assertRaisesRegex(RuntimeError, "DETECTION_EVENT_RECONCILIATION_CONFLICT"):
            reconcile_detection_sources([
                ("get_alerts", main, 101), ("prv_candidate", historical, 101)
            ])
