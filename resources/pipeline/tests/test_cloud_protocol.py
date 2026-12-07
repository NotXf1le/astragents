from __future__ import annotations

import copy
import io
import jsonschema
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from astragrid_ztf.protocol import (
    ANALYSIS_PROTOCOL_VERSION,
    load_protocol_manifest,
    packet_content_sha256,
    sha256_file,
    verify_cloud_bundle,
    _safe_extract_packet,
)
from astragrid_ztf.live.sso.artifact import SsoArtifactValidationError, _extract_zip_safe
from astragrid_ztf.packet import build_packet
from astragrid_ztf.verifier import verify_science_packet


PIPELINE_ROOT = Path(__file__).resolve().parents[1]

def _current_live_packet(root: Path) -> Path:
    import numpy as np
    from astropy.io import fits
    from babamul.models import ZtfAlert

    fixture = json.loads(
        (Path(__file__).parent / "fixtures" / "babamul_0.1.0a7_ztf_alert.json").read_text(
            encoding="utf-8"
        )
    )
    alert = ZtfAlert.model_validate(fixture)
    full_fields = dict(alert.__dict__)
    full_fields.update(
        prv_candidates=[], prv_nondetections=[], fp_hists=[], properties={},
    )
    full = SimpleNamespace(**full_fields)
    stream = io.BytesIO()
    fits.PrimaryHDU(np.ones((9, 9), dtype=np.float32)).writeto(stream)
    cutout = stream.getvalue()
    cutouts = SimpleNamespace(
        cutoutScience=cutout, cutoutTemplate=cutout, cutoutDifference=cutout,
    )

    def fake_client():
        return (
            lambda *_args, **_kwargs: [alert],
            lambda *_args, **_kwargs: {},
            lambda *_args, **_kwargs: cutouts,
            lambda *_args, **_kwargs: full,
            lambda: None,
        )

    with patch("astragrid_ztf.packet.client", fake_client):
        result = build_packet(
            object_id=alert.objectId,
            output_dir=root / "packets",
            private_output_dir=root / "private",
            snapshot_jd=float(alert.candidate.jd),
            trigger_candid=str(alert.candid),
            max_cutout_epochs=2,
            secret="long-enough-secret",
            decision_started_at_utc="2026-08-15T00:00:00Z",
        )
    return Path(result["public_zip"])


class CloudProtocolTests(unittest.TestCase):
    def test_protocol_manifest_pins_every_scientific_version_and_hash(self) -> None:
        manifest = load_protocol_manifest(PIPELINE_ROOT)
        self.assertEqual(manifest["analysis_protocol_version"], ANALYSIS_PROTOCOL_VERSION)
        self.assertEqual(manifest["scientist"], {
            "policy_version": "live-scientist-session-v3-adaptive",
            "policy_sha256": sha256_file(PIPELINE_ROOT / "config" / "live_scientist.json"),
            "prompt_version": "live-scientist-prompt-v1",
            "prompt_sha256": sha256_file(PIPELINE_ROOT / "prompts" / "live_scientist.md"),
            "decision_schema_sha256": sha256_file(
                PIPELINE_ROOT / "schemas" / "live_scientist_decision.schema.json"
            ),
            "report_schema_sha256": sha256_file(
                PIPELINE_ROOT / "schemas" / "live_scientist_report.schema.json"
            ),
            "outcome_schema_sha256": sha256_file(
                PIPELINE_ROOT / "schemas" / "live_scientist_outcome.schema.json"
            ),
            "completion_schema_sha256": sha256_file(
                PIPELINE_ROOT / "schemas" / "live_scientist_completion.schema.json"
            ),
            "required_model": "gpt-5.6-luna",
            "reasoning_effort": "max",
            "maximum_turns": 1,
        })

    def test_completion_schema_enforces_shared_canonical_values(self) -> None:
        schema = json.loads(
            (PIPELINE_ROOT / "schemas" / "live_scientist_completion.schema.json").read_text(
                encoding="utf-8"
            )
        )
        fixtures = json.loads(
            (PIPELINE_ROOT / "tests" / "fixtures" / "live_scientist_completion_contract.json").read_text(
                encoding="utf-8"
            )
        )
        validator = jsonschema.Draft202012Validator(schema)
        marker = {
            "schema_version": "live-scientist-completion-v1",
            "candid": "42",
            "object_fingerprint": "a" * 64,
            "jd": 2460000.5,
            "packet_id": "agpkt_0123456789abcdef",
            "result": "WATCH",
            "decision_attempt_id": fixtures["decisionAttemptIds"][0]["value"],
            "session_id": "assignment",
            "completed_at": fixtures["completedAts"][0]["value"],
            "report_file": "scientist-report.json",
            "report_sha256": "b" * 64,
        }
        for field, cases in (
            ("decision_attempt_id", fixtures["decisionAttemptIds"]),
            ("completed_at", fixtures["completedAts"]),
        ):
            for case in cases:
                candidate = {**marker, field: case["value"]}
                self.assertEqual(
                    validator.is_valid(candidate),
                    case["valid"],
                    f"{field}: {case['name']}",
                )


    def test_cloud_bundle_verification_binds_all_artifacts(self) -> None:
        with tempfile.TemporaryDirectory(prefix="astragents-cloud-bundle-test-") as temporary:
            tmp_path = Path(temporary)
            sample_packet = _current_live_packet(tmp_path)
            protocol = PIPELINE_ROOT / "config" / "protocol_manifest.json"
            artifacts = {
                "PACKET_ARCHIVE": sample_packet,
                "PACKET_MANIFEST": tmp_path / "SHA256SUMS",
                "SSO_EVIDENCE": tmp_path / "sso-evidence.zip",
                "SSO_SUMMARY": tmp_path / "sso-summary.json",
                "PROTOCOL_MANIFEST": protocol,
            }
            packet_root = tmp_path / "packet"
            _safe_extract_packet(sample_packet, packet_root)
            artifacts["PACKET_MANIFEST"].write_bytes((packet_root / "SHA256SUMS").read_bytes())
            packet = json.loads(_zip_member(sample_packet, "packet.json"))
            trigger_candid = str(packet["snapshot"].get("trigger_candid", "1"))
            sso_summary = {"schema_version": "test-sso-summary-v1", "status": "INDETERMINATE"}
            binding = {
                "packet_id": packet["packet_id"],
                "packet_sha256": sha256_file(sample_packet),
                "trigger_candid": trigger_candid,
            }
            with zipfile.ZipFile(artifacts["SSO_EVIDENCE"], "w") as archive:
                archive.writestr("decision_binding.json", json.dumps(binding))
                archive.writestr("summary.json", json.dumps(sso_summary))
            deterministic = verify_science_packet(
                packet_root,
                json.loads((PIPELINE_ROOT / "config" / "quorum.json").read_text(encoding="utf-8")),
            )
            replay = {"status": "PASS", "summary": sso_summary}
            scientific_summary = {
                "schema_version": "cloud-scientific-summary-v2",
                "packet_id": packet["packet_id"],
                "packet_content_sha256": packet_content_sha256(sample_packet),
                "deterministic_verification": deterministic,
                "sso_verification": replay,
            }
            artifacts["SSO_SUMMARY"].write_text(json.dumps(scientific_summary), encoding="utf-8")
            manifest = {
                "schema_version": "cloud-scientific-bundle-v2",
                "object_round_id": "00000000-0000-4000-8000-000000000001",
                "packet_id": packet["packet_id"],
                "packet_content_sha256": packet_content_sha256(sample_packet),
                "protocol_version": ANALYSIS_PROTOCOL_VERSION,
                "trigger_candid": trigger_candid,
                "created_at_utc": "2026-07-23T00:00:00Z",
                "artifacts": [
                    {
                        "kind": kind,
                        "sha256": sha256_file(path),
                        "media_type": "application/zip" if path.suffix == ".zip" else "application/json",
                        "byte_length": path.stat().st_size,
                    }
                    for kind, path in artifacts.items()
                ],
            }
            manifest_path = tmp_path / "bundle.json"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with patch("astragrid_ztf.protocol.verify_sso_investigation", return_value=replay):
                verified = verify_cloud_bundle(manifest_path, artifacts, PIPELINE_ROOT)
                self.assertEqual(verified["packet_id"], packet["packet_id"])
                self.assertEqual(verified["deterministic_verification"], deterministic)

                tampered = copy.deepcopy(manifest)
                tampered["packet_content_sha256"] = "0" * 64
                manifest_path.write_text(json.dumps(tampered), encoding="utf-8")
                with self.assertRaisesRegex(RuntimeError, "packet-content hash mismatch"):
                    verify_cloud_bundle(manifest_path, artifacts, PIPELINE_ROOT)

                with zipfile.ZipFile(artifacts["SSO_EVIDENCE"], "w") as archive:
                    archive.writestr("decision_binding.json", json.dumps(binding))
                    archive.writestr("DECISION_BINDING.JSON", json.dumps(binding))
                    archive.writestr("summary.json", json.dumps(sso_summary))
                for descriptor in manifest["artifacts"]:
                    if descriptor["kind"] == "SSO_EVIDENCE":
                        descriptor["sha256"] = sha256_file(artifacts["SSO_EVIDENCE"])
                        descriptor["byte_length"] = artifacts["SSO_EVIDENCE"].stat().st_size
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                with self.assertRaisesRegex(RuntimeError, "duplicate or non-portable"):
                    verify_cloud_bundle(manifest_path, artifacts, PIPELINE_ROOT)

    def test_packet_extraction_rejects_portable_name_collisions(self) -> None:
        with tempfile.TemporaryDirectory(prefix="astragents-cloud-packet-paths-") as temporary:
            root = Path(temporary)
            archive_path = root / "duplicate.zip"
            with zipfile.ZipFile(archive_path, "w") as archive:
                archive.writestr("packet.json", "{}")
                archive.writestr("PACKET.JSON", "{}")
            with self.assertRaisesRegex(RuntimeError, "duplicate or non-portable"):
                _safe_extract_packet(archive_path, root / "output")

            for unsafe_name in ("packet.json.", "CON", "nested/file?.json", "./packet.json"):
                with self.subTest(unsafe_name=unsafe_name):
                    with zipfile.ZipFile(archive_path, "w") as archive:
                        archive.writestr(unsafe_name, "{}")
                    with self.assertRaisesRegex(RuntimeError, "unsafe path"):
                        _safe_extract_packet(archive_path, root / "output")

    def test_sso_extraction_rejects_portable_name_collisions(self) -> None:
        with tempfile.TemporaryDirectory(prefix="astragents-cloud-sso-paths-") as temporary:
            root = Path(temporary)
            archive_path = root / "duplicate.zip"
            with zipfile.ZipFile(archive_path, "w") as archive:
                archive.writestr("binding.json", "{}")
                archive.writestr("BINDING.JSON", "{}")
            with self.assertRaisesRegex(SsoArtifactValidationError, "duplicate or non-portable"):
                _extract_zip_safe(
                    archive_path,
                    root / "output",
                    max_entries=10,
                    max_bytes=1024,
                )

            for unsafe_name in ("binding.json.", "NUL.txt", "nested/file*.json", "./binding.json"):
                with self.subTest(unsafe_name=unsafe_name):
                    with zipfile.ZipFile(archive_path, "w") as archive:
                        archive.writestr(unsafe_name, "{}")
                    with self.assertRaisesRegex(SsoArtifactValidationError, "unsafe archive path"):
                        _extract_zip_safe(
                            archive_path,
                            root / "output",
                            max_entries=10,
                            max_bytes=1024,
                        )


def _zip_member(path: Path, name: str) -> str:
    import zipfile

    with zipfile.ZipFile(path) as archive:
        return archive.read(name).decode("utf-8")
