from __future__ import annotations

import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from astropy.io import fits
from babamul.models import ZtfAlert
from babamul.raw_models import ZtfCandidate
from astragrid_ztf.association_epochs import (
    build_association_epoch_index,
    prepare_alert_history,
)
from astragrid_ztf.catalog_knowledge import build_catalog_knowledge
from astragrid_ztf.measurements import (
    ALERT_POSITION_COVARIANCE_VERSION,
    epoch_metric_row,
    fit_astrometric_motion,
)
from astragrid_ztf.packet import build_packet
from astragrid_ztf.sanitize import (
    LIVE_SANITIZED_CANDIDATE_FIELDS,
    candidate_public,
)
from astragrid_ztf.ztf_context import (
    build_field_availability_matrix,
    field_contract,
    normalize_sso_context,
    validate_field_availability_matrix,
)
from astragrid_ztf.util import build_sha256sums, utc_now
from astragrid_ztf.verifier import verify_science_packet


ROOT = Path(__file__).resolve().parents[1]


def fits_blob(data: np.ndarray) -> bytes:
    stream = io.BytesIO()
    fits.PrimaryHDU(np.asarray(data, dtype=np.float32)).writeto(stream)
    return stream.getvalue()


def candidate(candid: int, jd: float, **overrides):
    values = {
        "candid": candid,
        "jd": jd,
        "fid": 2,
        "band": "r",
        "pid": 11,
        "field": 22,
        "rcid": 3,
        "magpsf": 19.0,
        "sigmapsf": 0.1,
        "diffmaglim": 20.5,
        "isdiffpos": True,
        "fwhm": 2.1,
        "elong": 1.05,
        "nneg": 0,
        "nbad": 0,
        "mindtoedge": 100.0,
        "chipsf": 1.2,
        "snr_psf": 10.0,
        "distnr": 1.0,
        "magnr": 18.0,
        "distpsnr1": 8.0,
        "sgscore1": 0.7,
        "ssdistnr": -999.0,
        "ssnamenr": None,
        "drb": 0.99,
        "drbversion": "d6_m9",
        "ra": 10.0,
        "dec": 20.0,
        "ndethist": 1,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def alert(candid_value: int, jd: float, **overrides):
    return SimpleNamespace(
        candid=candid_value,
        objectId="ZTF_TASK5A",
        candidate=candidate(candid_value, jd, **overrides),
    )


def source_summary(alerts, fallback=None):
    return prepare_alert_history(
        alerts,
        fallback_alert=fallback or alerts[-1],
        requested_object_id="ZTF_TASK5A",
    )


class Task5AEvidencePrerequisiteTests(unittest.TestCase):
    def test_pinned_babamul_fixture_preserves_real_boundary_fields(self):
        contract = field_contract()
        actual_fields = list(ZtfCandidate.model_fields)
        self.assertEqual(contract["schema_version"], "babamul-field-contract-v2")
        self.assertEqual(actual_fields, contract["client_exposed_candidate_fields"])
        self.assertEqual(
            hashlib.sha256(("\n".join(actual_fields) + "\n").encode("utf-8")).hexdigest(),
            contract["runtime_model_field_order_sha256"],
        )
        fixture = json.loads(
            (ROOT / "tests/fixtures/babamul_0.1.0a7_ztf_alert.json").read_text(encoding="utf-8")
        )
        full_alert = ZtfAlert.model_validate(fixture)
        public = candidate_public(
            full_alert.candidate,
            include_broker_scores=True,
        )

        for field in ("jd", "exptime", "isdiffpos", "magpsf", "sigmapsf", "ra", "dec"):
            self.assertIn(field, public)
        self.assertEqual(public["distnr"], 1.25)
        self.assertEqual(public["distpsnr2"], 8.5)
        self.assertEqual(public["neargaiabright"], 25.0)
        self.assertNotIn("ssnamenr", public)
        self.assertNotIn("ssdistnr", public)
        self.assertEqual(public["sso_context"]["state"], "ABSENT")

        matrix = build_field_availability_matrix(
            [full_alert], sanitized_candidate_fields=LIVE_SANITIZED_CANDIDATE_FIELDS
        )
        states = {item["field"]: item["availability"] for item in matrix["fields"]}
        self.assertEqual(matrix["schema_version"], "babamul-field-availability-v2")
        self.assertEqual(
            matrix["packet_retention_policy_version"],
            "astragents-live-candidate-retention-v1",
        )
        self.assertEqual(states["candidate.exptime"], "PRESENT_AND_POPULATED")
        self.assertEqual(states["candidate.sigpos"], "NOT_EXPOSED_BY_PINNED_CLIENT")
        self.assertEqual(states["candidate.objectidps1"], "NOT_EXPOSED_BY_PINNED_CLIENT")
        self.assertEqual(states["candidate.pid"], "NOT_RETAINED_BY_PACKET_POLICY")
        self.assertEqual(states["candidate.programid"], "NOT_RETAINED_BY_PACKET_POLICY")
        self.assertNotIn("LOST_BY_ASTRAGENTS_SANITIZER", set(states.values()))

        with self.assertRaisesRegex(RuntimeError, "retention policy is incomplete"):
            build_field_availability_matrix(
                [full_alert], sanitized_candidate_fields={"jd", "candid"}
            )

    def test_live_motion_excludes_ineligible_astrometric_rows(self):
        rows = [
            {
                "epoch_id": "epoch_001",
                "candid": "101",
                "jd": 1.0,
                "ra_deg": 10.0,
                "dec_deg": 20.0,
                "dra_arcsec": 0.0,
                "ddec_arcsec": 0.0,
                "isdiffpos": True,
                "valid_alert_positive_detection": True,
            },
            {
                "epoch_id": "epoch_002",
                "candid": "102",
                "jd": 2.0,
                "ra_deg": 10.1,
                "dec_deg": 20.1,
                "dra_arcsec": 100.0,
                "ddec_arcsec": 100.0,
                "isdiffpos": False,
                "valid_alert_positive_detection": False,
            },
            {
                "epoch_id": "epoch_003",
                "candid": "103",
                "jd": 3.0,
                "ra_deg": 10.2,
                "dec_deg": 20.2,
                "dra_arcsec": 200.0,
                "ddec_arcsec": 200.0,
                "isdiffpos": True,
                "valid_alert_positive_detection": False,
            },
        ]

        result = fit_astrometric_motion(rows, enforce_epoch_eligibility=True)

        self.assertEqual(result["input_summary"]["eligible_candids"], ["101"])
        self.assertEqual(result["input_summary"]["excluded_epochs"], [
            {
                "epoch_id": "epoch_002",
                "candid": "102",
                "reason_codes": [
                    "INVALID_ALERT_POSITIVE_DETECTION",
                    "NOT_POSITIVE_SUBTRACTION",
                ],
            },
            {
                "epoch_id": "epoch_003",
                "candid": "103",
                "reason_codes": ["INVALID_ALERT_POSITIVE_DETECTION"],
            },
        ])

    def test_default_uncertainty_is_limited_and_never_reported_as_measured(self):
        result = fit_astrometric_motion([
            {
                "epoch_id": "epoch_001",
                "candid": "101",
                "jd": 1.0,
                "ra_deg": 10.0,
                "dec_deg": 20.0,
                "dra_arcsec": 0.0,
                "ddec_arcsec": 0.0,
                "isdiffpos": True,
                "valid_alert_positive_detection": True,
                "position_uncertainty_arcsec": None,
                "position_uncertainty_origin": "UNKNOWN",
            },
            {
                "epoch_id": "epoch_002",
                "candid": "102",
                "jd": 2.0,
                "ra_deg": 10.0,
                "dec_deg": 20.0,
                "dra_arcsec": 0.0,
                "ddec_arcsec": 0.0,
                "isdiffpos": True,
                "valid_alert_positive_detection": True,
                "position_uncertainty_arcsec": None,
                "position_uncertainty_origin": "UNKNOWN",
            },
        ], enforce_epoch_eligibility=True)

        self.assertEqual(result["reliability"], "LIMITED")
        self.assertTrue(all(
            item["position_uncertainty_origin"] == "CONFIG_DEFAULT"
            for item in result["astrometric_inputs"]
        ))
        self.assertNotIn("MEASURED", {
            item["position_uncertainty_origin"]
            for item in result["astrometric_inputs"]
        })

    def test_epoch_context_uses_ps1_and_reference_source_semantics(self):
        candidate = SimpleNamespace(
            jd=100.0,
            fid=2,
            isdiffpos=True,
            ra=10.0,
            dec=20.0,
            magpsf=19.0,
            sigmapsf=0.1,
            distpsnr1=3.5,
            sgscore1=0.8,
            distnr=1.25,
            magnr=18.5,
        )
        alert = SimpleNamespace(candid=101, candidate=candidate)

        row = epoch_metric_row(
            alert,
            epoch_id="epoch_001",
            first_ra_deg=10.0,
            first_dec_deg=20.0,
        )

        self.assertEqual(row["nearest_ps1_source_distance_arcsec"], 3.5)
        self.assertEqual(row["nearest_ps1_source_star_galaxy_score"], 0.8)
        self.assertEqual(row["reference_source_distance_px"], 1.25)
        self.assertEqual(row["reference_source_magnitude"], 18.5)
        self.assertNotIn("near_bright_source_distance_arcsec", row)

    def test_association_index_preserves_midpoint_start_only_and_non_cutout_epochs(self):
        first = alert(101, 100.0, exptime=30.0, ndethist=999)
        second = alert(102, 101.0, exptime=None, ndethist=1)
        third = alert(103, 102.0, exptime=60.0)
        deduplicated, summary = source_summary([first, second, third])
        index = build_association_epoch_index(
            deduplicated,
            requested_object_id="ZTF_TASK5A",
            cutoff_jd=102.0,
            detection_rule={},
            source_summary=summary,
            cutout_selected_candids=["103"],
        )

        self.assertEqual(index["source"]["epoch_universe_completeness"], "unverified")
        self.assertEqual(index["counts"], {
            "indexed_epoch_count": 3,
            "eligible_epoch_count": 3,
            "cutout_selected_count": 1,
        })
        by_candid = {item["candid"]: item for item in index["epochs"]}
        self.assertAlmostEqual(by_candid["101"]["midpoint_jd"], 100.0 + 15.0 / 86400.0)
        self.assertEqual(by_candid["101"]["time_state"], "midpoint_available")
        self.assertIsNone(by_candid["102"]["midpoint_jd"])
        self.assertEqual(by_candid["102"]["time_state"], "start_only")
        self.assertFalse(by_candid["101"]["cutout_selected"])
        self.assertEqual(by_candid["101"]["coordinate_frame"], "ztf_j2000")
        self.assertEqual(by_candid["101"]["ztf_candidate_schema_version"], "4.02")

    def test_history_fallback_conflicts_and_known_partial_state_fail_closed(self):
        current = alert(101, 100.0)
        fallback_alerts, fallback_summary = prepare_alert_history(
            [], fallback_alert=current, requested_object_id="ZTF_TASK5A"
        )
        fallback = build_association_epoch_index(
            fallback_alerts,
            requested_object_id="ZTF_TASK5A",
            cutoff_jd=100.0,
            detection_rule={},
            source_summary=fallback_summary,
            cutout_selected_candids=["101"],
        )
        self.assertEqual(fallback["source"]["returned_record_count"], 0)
        self.assertEqual(fallback["source"]["deduplicated_full_alert_count"], 0)
        self.assertEqual(fallback["source"]["fallback_source"], "get_object_current")
        self.assertEqual(fallback["source"]["epoch_universe_completeness"], "partial")

        identical = alert(102, 101.0)
        duplicate = alert(102, 101.0)
        collapsed, identical_summary = source_summary([identical, duplicate])
        self.assertEqual(len(collapsed), 1)
        self.assertEqual(identical_summary["duplicate_candid_conflicts"], 0)

        conflicting = alert(102, 101.0, ra=11.0)
        selected, conflict_summary = source_summary([identical, conflicting])
        conflict_index = build_association_epoch_index(
            selected,
            requested_object_id="ZTF_TASK5A",
            cutoff_jd=101.0,
            detection_rule={},
            source_summary=conflict_summary,
            cutout_selected_candids=[],
            known_partial_reasons=["PROVIDER_RETRIEVAL_BOUND"],
        )
        self.assertEqual(conflict_index["source"]["epoch_universe_completeness"], "partial")
        self.assertEqual(conflict_index["source"]["duplicate_candid_conflicts"], 1)
        self.assertFalse(conflict_index["epochs"][0]["association_epoch_eligible"])
        self.assertIn("DUPLICATE_CANDID_CONFLICT", conflict_index["epochs"][0]["exclusion_reasons"])
        self.assertIn("PROVIDER_RETRIEVAL_BOUND", conflict_index["source"]["limitation_codes"])

        quality_a = alert(104, 103.0, nbad=0)
        quality_b = alert(104, 103.0, nbad=9)
        selected_ab, summary_ab = source_summary([quality_a, quality_b])
        selected_ba, summary_ba = source_summary([quality_b, quality_a])
        self.assertEqual(summary_ab["duplicate_candid_conflicts"], 1)
        self.assertEqual(summary_ba["duplicate_candid_conflicts"], 1)
        self.assertEqual(selected_ab[0].candidate.nbad, selected_ba[0].candidate.nbad)

    def test_object_id_scope_mismatch_is_blocked(self):
        wrong = alert(101, 100.0)
        wrong.objectId = "ZTF_WRONG"
        with self.assertRaisesRegex(ValueError, "object ID scope"):
            prepare_alert_history(
                [wrong],
                fallback_alert=wrong,
                requested_object_id="ZTF_EXPECTED",
            )

        summary = {
            "returned_record_count": 1,
            "deduplicated_full_alert_count": 1,
            "fallback_source": "none",
            "duplicate_candid_conflicts": 0,
            "duplicate_conflicts": [],
            "conflict_candids": set(),
        }
        with self.assertRaisesRegex(ValueError, "object ID scope"):
            build_association_epoch_index(
                [wrong],
                requested_object_id="ZTF_EXPECTED",
                cutoff_jd=100.0,
                detection_rule={},
                source_summary=summary,
                cutout_selected_candids=[],
            )

        candid_mismatch = alert(102, 101.0)
        candid_mismatch.candidate.candid = 999
        with self.assertRaisesRegex(ValueError, "candid identity"):
            prepare_alert_history(
                [candid_mismatch],
                fallback_alert=candid_mismatch,
                requested_object_id="ZTF_TASK5A",
            )

    def test_get_object_identity_is_validated_when_returned_history_is_nonempty(self):
        returned = alert(101, 100.0)
        wrong_full = SimpleNamespace(
            **returned.__dict__, prv_candidates=[], prv_nondetections=[], fp_hists=[], properties={}
        )
        wrong_full.objectId = "ZTF_WRONG"
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(pixels),
            cutoutTemplate=fits_blob(pixels),
            cutoutDifference=fits_blob(pixels),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [returned],
                lambda *_args, **_kwargs: {},
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: wrong_full,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temp, patch("astragrid_ztf.packet.client", fake_client):
            with self.assertRaisesRegex(ValueError, "object ID scope"):
                build_packet(
                    object_id="ZTF_TASK5A",
                    output_dir=Path(temp) / "public",
                    private_output_dir=Path(temp) / "private",
                    snapshot_jd=100.0,
                    trigger_candid="101",
                    secret="long-enough-secret",
                    decision_started_at_utc="2026-07-20T10:00:00Z",
                )

    def test_unverified_frame_and_invalid_positive_detection_are_explicit_exclusions(self):
        negative = alert(101, 100.0, isdiffpos=False)
        selected, summary = source_summary([negative])
        index = build_association_epoch_index(
            selected,
            requested_object_id="ZTF_TASK5A",
            cutoff_jd=100.0,
            detection_rule={},
            source_summary=summary,
            cutout_selected_candids=[],
            coordinate_contract_verified=False,
        )
        epoch = index["epochs"][0]
        self.assertEqual(epoch["coordinate_frame"], "unverified")
        self.assertFalse(epoch["association_epoch_eligible"])
        self.assertIn("INVALID_ALERT_POSITIVE_DETECTION", epoch["exclusion_reasons"])
        self.assertIn("NOT_POSITIVE_SUBTRACTION", epoch["exclusion_reasons"])
        self.assertIn("UNVERIFIED_COORDINATE_FRAME", epoch["exclusion_reasons"])

    def test_packet_indexes_all_full_alerts_without_fetching_more_cutouts(self):
        alerts = [
            alert(101, 100.0, exptime=30.0, isdiffpos=False),
            alert(102, 101.0, exptime=30.0),
            alert(
                103,
                102.0,
                exptime=30.0,
                ssnamenr="12345",
                ssdistnr=0.25,
            ),
        ]
        full = SimpleNamespace(
            **alerts[-1].__dict__, prv_candidates=[], prv_nondetections=[], fp_hists=[], properties={}
        )
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(pixels),
            cutoutTemplate=fits_blob(pixels),
            cutoutDifference=fits_blob(pixels),
        )
        requested_cutouts = []

        def fake_client():
            return (
                lambda *_args, **_kwargs: alerts,
                lambda *_args, **_kwargs: {},
                lambda _survey, candid_value: requested_cutouts.append(candid_value) or cutouts,
                lambda *_args, **_kwargs: full,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temp, patch("astragrid_ztf.packet.client", fake_client):
            result = build_packet(
                object_id="ZTF_TASK5A",
                output_dir=Path(temp) / "public",
                private_output_dir=Path(temp) / "private",
                snapshot_jd=102.0,
                trigger_candid="103",
                max_cutout_epochs=2,
                secret="long-enough-secret",
                decision_started_at_utc="2026-07-20T10:00:00Z",
            )
            with zipfile.ZipFile(result["public_zip"]) as archive:
                index = json.loads(archive.read("timeline/association_epoch_index.json"))
                packet = json.loads(archive.read("packet.json"))
                metrics = json.loads(archive.read("timeline/epoch_metrics.json"))
                field_availability = json.loads(
                    archive.read("context/embedded_field_availability.json")
                )
                names = set(archive.namelist())
                extracted = Path(temp) / "extracted"
                archive.extractall(extracted)
                missing_mask = Path(temp) / "missing-mask"
                archive.extractall(missing_mask)
                missing_count = Path(temp) / "missing-count"
                archive.extractall(missing_count)
                missing_ndethist = Path(temp) / "missing-ndethist"
                archive.extractall(missing_ndethist)
                missing_cutout_epochs = Path(temp) / "missing-cutout-epochs"
                archive.extractall(missing_cutout_epochs)
                mismatched_cutout_epochs = Path(temp) / "mismatched-cutout-epochs"
                archive.extractall(mismatched_cutout_epochs)
                bad_matrix = Path(temp) / "bad-matrix"
                archive.extractall(bad_matrix)
                downgraded_matrix = Path(temp) / "downgraded-matrix"
                archive.extractall(downgraded_matrix)
                missing_native = Path(temp) / "missing-native"
                archive.extractall(missing_native)
            verification = verify_science_packet(
                extracted,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )
            metrics_path = extracted / "timeline" / "epoch_metrics.json"
            tampered_metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
            tampered_metrics["epochs"][0].pop("reference_source_distance_px")
            metrics_path.write_text(json.dumps(tampered_metrics), encoding="utf-8")
            (extracted / "SHA256SUMS").write_text(
                build_sha256sums(extracted),
                encoding="utf-8",
            )
            transport_failure = verify_science_packet(
                extracted,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )
            missing_mask_relative = "observations/epoch_001/difference_bad_pixel_mask.fits"
            (missing_mask / missing_mask_relative).unlink()
            missing_mask_packet = json.loads((missing_mask / "packet.json").read_text(encoding="utf-8"))
            missing_mask_packet["files"].remove(missing_mask_relative)
            (missing_mask / "packet.json").write_text(json.dumps(missing_mask_packet), encoding="utf-8")
            (missing_mask / "SHA256SUMS").write_text(build_sha256sums(missing_mask), encoding="utf-8")
            mask_failure = verify_science_packet(
                missing_mask,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )

            missing_count_packet = json.loads((missing_count / "packet.json").read_text(encoding="utf-8"))
            missing_count_packet["counts"].pop("alert_positive_detections")
            (missing_count / "packet.json").write_text(json.dumps(missing_count_packet), encoding="utf-8")
            (missing_count / "SHA256SUMS").write_text(build_sha256sums(missing_count), encoding="utf-8")
            count_failure = verify_science_packet(
                missing_count,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )

            count_contract_failures = []
            for packet_dir, missing_field in (
                (missing_ndethist, "ndethist"),
                (missing_cutout_epochs, "cutout_epochs"),
            ):
                incomplete_packet = json.loads((packet_dir / "packet.json").read_text(encoding="utf-8"))
                incomplete_packet["counts"].pop(missing_field)
                (packet_dir / "packet.json").write_text(json.dumps(incomplete_packet), encoding="utf-8")
                (packet_dir / "SHA256SUMS").write_text(build_sha256sums(packet_dir), encoding="utf-8")
                count_contract_failures.append((
                    missing_field,
                    verify_science_packet(
                        packet_dir,
                        json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
                    ),
                ))

            mismatched_cutout_packet = json.loads(
                (mismatched_cutout_epochs / "packet.json").read_text(encoding="utf-8")
            )
            mismatched_cutout_packet["counts"]["cutout_epochs"] += 1
            (mismatched_cutout_epochs / "packet.json").write_text(
                json.dumps(mismatched_cutout_packet),
                encoding="utf-8",
            )
            (mismatched_cutout_epochs / "SHA256SUMS").write_text(
                build_sha256sums(mismatched_cutout_epochs),
                encoding="utf-8",
            )
            cutout_count_mismatch = verify_science_packet(
                mismatched_cutout_epochs,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )

            matrix_path = bad_matrix / "context" / "embedded_field_availability.json"
            matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
            matrix["source_hashes"] = {}
            matrix["fields"] = matrix["fields"][:1]
            matrix_path.write_text(json.dumps(matrix), encoding="utf-8")
            (bad_matrix / "SHA256SUMS").write_text(build_sha256sums(bad_matrix), encoding="utf-8")
            matrix_failure = verify_science_packet(
                bad_matrix,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )

            downgraded_matrix_path = (
                downgraded_matrix / "context" / "embedded_field_availability.json"
            )
            downgraded = json.loads(downgraded_matrix_path.read_text(encoding="utf-8"))
            downgraded["schema_version"] = "babamul-field-availability-v1"
            downgraded_matrix_path.write_text(json.dumps(downgraded), encoding="utf-8")
            (downgraded_matrix / "SHA256SUMS").write_text(
                build_sha256sums(downgraded_matrix), encoding="utf-8"
            )
            downgrade_failure = verify_science_packet(
                downgraded_matrix,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )

            missing_native_relative = "observations/epoch_001/native_astrometry.json"
            (missing_native / missing_native_relative).unlink()
            missing_native_packet = json.loads(
                (missing_native / "packet.json").read_text(encoding="utf-8")
            )
            missing_native_packet["files"].remove(missing_native_relative)
            (missing_native / "packet.json").write_text(
                json.dumps(missing_native_packet),
                encoding="utf-8",
            )
            (missing_native / "SHA256SUMS").write_text(
                build_sha256sums(missing_native),
                encoding="utf-8",
            )
            native_failure = verify_science_packet(
                missing_native,
                json.loads((ROOT / "config/quorum.json").read_text(encoding="utf-8")),
            )

        self.assertEqual(requested_cutouts, [101, 103])
        self.assertEqual(index["counts"]["indexed_epoch_count"], 3)
        self.assertEqual(index["counts"]["cutout_selected_count"], 2)
        self.assertFalse(next(item for item in index["epochs"] if item["candid"] == "102")["cutout_selected"])
        self.assertEqual(packet["schema_version"], "2.2")
        self.assertEqual(
            packet["policy"]["embedded_field_matrix_version"],
            "babamul-field-availability-v2",
        )
        self.assertEqual(
            field_availability["schema_version"],
            "babamul-field-availability-v2",
        )
        self.assertNotIn(
            "LOST_BY_ASTRAGENTS_SANITIZER",
            {item["availability"] for item in field_availability["fields"]},
        )
        self.assertEqual(packet["catalog_knowledge"]["mode"], "trigger_embedded")
        self.assertEqual(
            verification["algorithm_versions"]["verifier"],
            "deterministic-packet-verifier-v4",
        )
        metrics_by_candid = {row["candid"]: row for row in metrics["epochs"]}
        self.assertEqual(metrics_by_candid["103"]["sso_context_state"], "VALID")
        self.assertEqual(metrics_by_candid["103"]["ssnamenr"], "12345")
        self.assertEqual(metrics_by_candid["103"]["ssdistnr_arcsec"], 0.25)
        self.assertEqual(
            verification["computed"]["motion"],
            verification["computed"]["motion_fit"]["classification"],
        )
        self.assertEqual(
            verification["computed"]["association"],
            {
                "type": "none",
                "distance_arcsec": None,
                "explains_event": "unresolved",
                "hard_block": False,
            },
        )
        self.assertNotIn("known_solar_system_object", verification["hard_blocks"])
        self.assertEqual(
            metrics_by_candid["103"]["position_uncertainty_origin"], "DERIVED"
        )
        self.assertEqual(
            metrics_by_candid["103"]["position_uncertainty_provenance"],
            ALERT_POSITION_COVARIANCE_VERSION,
        )
        self.assertGreater(
            metrics_by_candid["103"]["position_uncertainty_arcsec"], 0.0
        )
        self.assertEqual(
            metrics_by_candid["101"]["position_uncertainty_origin"], "UNKNOWN"
        )
        indexed_trigger = next(
            row for row in index["epochs"] if row["candid"] == "103"
        )
        self.assertEqual(indexed_trigger["position_uncertainty_origin"], "DERIVED")
        self.assertIn("context/embedded_field_availability.json", names)
        self.assertIn("observations/epoch_001/native_astrometry.json", names)
        self.assertEqual(verification["status"], "PASS", verification["discrepancies"])
        self.assertEqual(downgrade_failure["status"], "FAIL")
        self.assertTrue(any(
            item.get("error") == "embedded_field_availability_invalid"
            for item in downgrade_failure["discrepancies"]
        ))
        self.assertEqual(
            verification["checks"]["astrometric_motion"]["declared"],
            verification["checks"]["astrometric_motion"]["measured"],
        )
        motion_summary = verification["computed"]["motion_fit"]["input_summary"]
        self.assertEqual(motion_summary["eligible_candids"], ["103"])
        self.assertEqual(motion_summary["excluded_candids"], ["101"])
        self.assertIn(
            "NOT_POSITIVE_SUBTRACTION",
            motion_summary["excluded_epochs"][0]["reason_codes"],
        )
        self.assertEqual(
            verification["computed"]["association_epoch_index"],
            index,
        )
        self.assertIn(transport_failure["status"], {"FAIL", "INDETERMINATE"})
        self.assertFalse(transport_failure["reproduction_pass"])
        self.assertTrue(any(
            item.get("code") == "EMBEDDED_CONTEXT_METRIC_MISMATCH"
            for item in transport_failure["discrepancies"]
        ))
        self.assertTrue(any(item.get("code") == "MASK_MISSING" for item in mask_failure["discrepancies"]))
        self.assertTrue(any(item.get("code") == "DECLARED_COUNT_MISSING" for item in count_failure["discrepancies"]))
        for missing_field, failure in count_contract_failures:
            self.assertEqual(failure["status"], "FAIL")
            self.assertTrue(any(
                item.get("code") == "DECLARED_COUNT_MISSING"
                and item.get("field") == missing_field
                for item in failure["discrepancies"]
            ))
        self.assertEqual(cutout_count_mismatch["status"], "FAIL")
        self.assertTrue(any(
            item.get("code") == "DECLARED_COUNT_MISMATCH"
            and item.get("field") == "cutout_epochs"
            for item in cutout_count_mismatch["discrepancies"]
        ))
        self.assertTrue(any(
            item.get("code") == "EMBEDDED_FIELD_AVAILABILITY_INVALID"
            for item in matrix_failure["discrepancies"]
        ))
        self.assertEqual(native_failure["status"], "FAIL")
        self.assertTrue(any(
            item.get("code") == "NATIVE_ASTROMETRY_MISSING"
            for item in native_failure["discrepancies"]
        ))

    def test_catalog_knowledge_and_sso_sentinels_fail_closed(self):
        boundary = build_catalog_knowledge(
            observation_evidence_cutoff_jd=2460000.5,
            decision_started_at_utc="2026-07-20T10:00:00Z",
        )
        self.assertEqual(boundary["mode"], "trigger_embedded")
        self.assertEqual(boundary["freshness_state"], "not_applicable")
        with self.assertRaises(TypeError):
            build_catalog_knowledge(
                observation_evidence_cutoff_jd=2460000.5,
                decision_started_at_utc=utc_now(),
                requested_mode="live_current_at_decision",
            )

        for designation, distance in ((None, None), ("null", -999), ("", -999), (-999, -999)):
            normalized = normalize_sso_context(designation, distance)
            self.assertEqual(normalized["state"], "ABSENT")
            self.assertIsNone(normalized["designation"])
            self.assertIsNone(normalized["distance_arcsec"])
        inconsistent = normalize_sso_context("12345", -999)
        self.assertEqual(inconsistent["state"], "INCONSISTENT")
        self.assertIsNone(inconsistent["designation"])
        distance_without_designation = normalize_sso_context(None, 1.25)
        self.assertEqual(distance_without_designation["state"], "INCONSISTENT")
        self.assertIn(
            "SSO_DISTANCE_WITHOUT_DESIGNATION",
            distance_without_designation["limitation_codes"],
        )

        sanitized = candidate_public(
            candidate(101, 100.0, ssnamenr=None, ssdistnr=-999, ssmagnr=-999),
            include_broker_scores=True,
        )
        self.assertNotIn("ssmagnr", sanitized)

    def test_live_prefilter_is_unchanged_and_selection_biased(self):
        payload = (ROOT / "config/live_filter.json").read_bytes()
        self.assertEqual(
            hashlib.sha256(payload).hexdigest(),
            "65b2aff726200a7ab7ee44a472408a671a1c2061c1fd0bda66b5f3a40706e958",
        )
        config = json.loads(payload)
        self.assertIs(config["filters"]["is_stationary"], True)
        self.assertIs(config["filters"]["is_rock"], False)


if __name__ == "__main__":
    unittest.main()
