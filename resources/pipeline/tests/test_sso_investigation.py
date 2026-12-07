from __future__ import annotations

import io
import json
import tempfile
import unittest
import uuid
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from astragrid_ztf.live.sso.provider import _config
from astragrid_ztf.util import sha256_file

from astragrid_ztf.live.sso.artifact import (
    SsoArtifactValidationError,
    _assert_trigger_epoch,
    _extract_zip_safe,
    _query_plan,
)
from astragrid_ztf.live.sso.investigation import (
    INVESTIGATION_ARTIFACT_VERSION,
    INVESTIGATION_BINDING_VERSION,
    INVESTIGATION_KNOWLEDGE_VERSION,
    INVESTIGATION_SUMMARY_VERSION,
    INVESTIGATION_VERIFIER_VERSION,
    _parse_binding,
    build_sso_investigation,
    verify_sso_investigation,
)
from astragrid_ztf.live.decision_binding import _paths
from astragrid_ztf.packet import build_packet


class SsoMatcherPolicyTests(unittest.TestCase):
    def test_matcher_uses_adaptive_liveness_and_no_attempt_or_epoch_quota(self):
        config = _config()
        self.assertEqual(config["schema_version"], "sso-matcher-policy-v2")
        self.assertEqual(config["activation_state"], "scientist_tool_only")
        self.assertEqual(config["calibration_state"], "UNCALIBRATED")
        self.assertGreater(config["bounds"]["retry_liveness_seconds"], 0)
        self.assertNotIn("max_attempts", config["bounds"])
        self.assertNotIn("max_query_epochs", config["bounds"])
        self.assertEqual(
            config["query_strategy"],
            {
                "version": "sso-trigger-first-evidence-stability-v2",
                "provider_status_mode": "suppressed_positive_only",
            },
        )


class SsoInvestigationContractTests(unittest.TestCase):
    def test_shared_investigation_extractor_rejects_windows_name_collisions(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "collision.zip"
            with zipfile.ZipFile(archive, "w") as bundle:
                bundle.writestr("Evidence.json", "one")
                bundle.writestr("evidence.json", "two")
            with self.assertRaisesRegex(SsoArtifactValidationError, "duplicate or non-portable"):
                _extract_zip_safe(
                    archive,
                    root / "output",
                    max_entries=10,
                    max_bytes=1024,
                )

        for name in ("CON.json", "folder/trailing. ", "folder/bad?.json"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                archive = root / "unsafe.zip"
                with zipfile.ZipFile(archive, "w") as bundle:
                    bundle.writestr(name, "value")
                with self.assertRaises(SsoArtifactValidationError):
                    _extract_zip_safe(
                        archive,
                        root / "output",
                        max_entries=10,
                        max_bytes=1024,
                    )

    def test_investigation_versions_match_the_v1_schemas(self):
        self.assertEqual(INVESTIGATION_ARTIFACT_VERSION, "sso-investigation-evidence-v1")
        self.assertEqual(INVESTIGATION_SUMMARY_VERSION, "sso-investigation-summary-v1")
        self.assertEqual(INVESTIGATION_KNOWLEDGE_VERSION, "sso-investigation-knowledge-boundary-v1")
        self.assertEqual(INVESTIGATION_VERIFIER_VERSION, "sso-investigation-evidence-verifier-v1")

    def queryable_epoch(self, candid: str, jd: float) -> dict:
        return {
            "candid": candid,
            "jd_start": jd,
            "midpoint_jd": jd + 15.0 / 86400.0,
            "exposure_seconds": 30.0,
            "time_state": "midpoint_available",
            "time_source": "full_alert_candidate",
            "ra_deg": 10.0,
            "dec_deg": 20.0,
            "coordinate_frame": "ztf_j2000",
            "ztf_candidate_schema_version": "4.02",
            "association_epoch_eligible": True,
        }

    def test_query_plan_binds_the_unique_trigger_epoch_and_jd(self):
        config = _config()
        epoch = self.queryable_epoch("42", 2460000.5)
        _assert_trigger_epoch({"epochs": [epoch]}, "42", 2460000.5)
        plan = _query_plan({"epochs": [epoch]}, "42", config)
        self.assertEqual(plan["trigger"]["candid"], "42")
        with self.assertRaisesRegex(SsoArtifactValidationError, "does not match"):
            _assert_trigger_epoch({"epochs": [epoch]}, "42", 2460000.6)
        with self.assertRaisesRegex(SsoArtifactValidationError, "one unique"):
            _assert_trigger_epoch({"epochs": [epoch, dict(epoch)]}, "42", 2460000.5)

    def binding(self) -> dict:
        return {
            "schema_version": INVESTIGATION_BINDING_VERSION,
            "mode": "live",
            "packet_id": "agpkt_0123456789abcdef",
            "packet_sha256": "a" * 64,
            "trigger_candid": "90071992547409931234",
            "trigger_jd": 2460000.5,
            "object_fingerprint": "b" * 64,
            "session_id": "session",
            "decision_attempt_id": str(uuid.uuid4()),
            "provider_contract_sha256": "c" * 64,
            "matcher_policy_sha256": "d" * 64,
            "created_at_utc": "2026-07-23T00:00:00Z",
        }

    def write(self, root: Path, value: dict) -> Path:
        path = root / "decision-binding.json"
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def test_binding_preserves_arbitrary_precision_candid(self):
        with tempfile.TemporaryDirectory() as temp:
            value = self.binding()
            parsed, digest = _parse_binding(self.write(Path(temp), value))
            self.assertEqual(parsed["trigger_candid"], value["trigger_candid"])
            self.assertRegex(digest, r"^[a-f0-9]{64}$")

    def test_binding_rejects_noncanonical_candid_as_validation_error(self):
        for invalid in (True, 1.0, "01", "+1", "1e3", "１２３"):
            with self.subTest(invalid=invalid), tempfile.TemporaryDirectory() as temp:
                value = self.binding()
                value["trigger_candid"] = invalid
                with self.assertRaises(SsoArtifactValidationError):
                    _parse_binding(self.write(Path(temp), value))

    def test_current_live_packet_builds_and_replays_sso_evidence_offline(self):
        import numpy as np
        from astropy.io import fits
        from babamul.models import ZtfAlert

        fixture = json.loads(
            (Path(__file__).parent / "fixtures" / "babamul_0.1.0a7_ztf_alert.json").read_text(
                encoding="utf-8"
            )
        )
        alert = ZtfAlert.model_validate(fixture)
        full_alert_fields = dict(alert.__dict__)
        full_alert_fields.update(
            prv_candidates=[], prv_nondetections=[], fp_hists=[], properties={}
        )
        full_alert = SimpleNamespace(**full_alert_fields)
        pixels = np.ones((9, 9), dtype=np.float32)

        def fits_blob() -> bytes:
            stream = io.BytesIO()
            fits.PrimaryHDU(pixels).writeto(stream)
            return stream.getvalue()

        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(),
            cutoutTemplate=fits_blob(),
            cutoutDifference=fits_blob(),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [alert],
                lambda *_args, **_kwargs: {},
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: full_alert,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temporary, patch(
            "astragrid_ztf.packet.client", fake_client
        ):
            root = Path(temporary)
            packet_result = build_packet(
                object_id=alert.objectId,
                output_dir=root / "public",
                private_output_dir=root / "private",
                snapshot_jd=float(alert.candidate.jd),
                trigger_candid=str(alert.candid),
                max_cutout_epochs=2,
                secret="long-enough-secret",
                decision_started_at_utc="2026-07-20T10:00:00Z",
            )
            packet_zip = Path(packet_result["public_zip"])
            with zipfile.ZipFile(packet_zip) as archive:
                packet = json.loads(archive.read("packet.json"))
            self.assertEqual(packet["schema_version"], "2.2")

            provider_contract, matcher_policy = _paths()
            decision_attempt_id = str(uuid.uuid4())
            binding = {
                "schema_version": INVESTIGATION_BINDING_VERSION,
                "mode": "live",
                "packet_id": packet["packet_id"],
                "packet_sha256": sha256_file(packet_zip),
                "trigger_candid": packet["snapshot"]["trigger_candid"],
                "trigger_jd": packet["snapshot"]["cutoff_jd"],
                "object_fingerprint": "b" * 64,
                "session_id": "offline-sso-regression",
                "decision_attempt_id": decision_attempt_id,
                "provider_contract_sha256": sha256_file(provider_contract),
                "matcher_policy_sha256": sha256_file(matcher_policy),
                "created_at_utc": "2026-07-20T10:00:00Z",
            }
            binding_path = root / "decision-binding.json"
            binding_path.write_text(json.dumps(binding), encoding="utf-8")
            issued_requests = []

            def offline_provider(request):
                issued_requests.append(request)
                return {
                    "status_code": 404,
                    "content_type": "text/plain",
                    "body": b"",
                    "body_truncated": False,
                }

            artifact_dir = root / "investigation"
            built = build_sso_investigation(
                packet_zip,
                binding_path,
                artifact_dir,
                fetch=offline_provider,
            )
            self.assertEqual(built["schema_version"], "sso-investigation-build-result-v1")
            self.assertEqual(built["decision_attempt_id"], decision_attempt_id)
            self.assertEqual(built["base_packet_id"], packet["packet_id"])
            self.assertEqual(len(issued_requests), 1)
            self.assertEqual(issued_requests[0]["candid"], str(alert.candid))
            self.assertEqual(issued_requests[0]["query_center_ra_deg"], float(alert.candidate.ra))
            self.assertEqual(issued_requests[0]["query_center_dec_deg"], float(alert.candidate.dec))

            artifact_zip = artifact_dir / built["artifact_file"]
            verification = verify_sso_investigation(artifact_zip, packet_zip, binding_path)
            self.assertEqual(verification["status"], "PASS")
            self.assertEqual(verification["decision_attempt_id"], decision_attempt_id)
            self.assertEqual(verification["base_packet_id"], packet["packet_id"])
            self.assertEqual(verification["artifact_sha256"], sha256_file(artifact_zip))

            embedded_binding_path = root / "embedded-decision-binding.json"
            with zipfile.ZipFile(artifact_zip) as archive:
                embedded_binding_path.write_bytes(archive.read("decision_binding.json"))
            self.assertEqual(
                verify_sso_investigation(artifact_zip, packet_zip, embedded_binding_path)["status"],
                "PASS",
            )


if __name__ == "__main__":
    unittest.main()
