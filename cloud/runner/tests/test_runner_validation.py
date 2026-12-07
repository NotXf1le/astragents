from __future__ import annotations

import os
import tempfile
import unittest
import urllib.error
import warnings
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from astragents_cloud_runner.object_identity import object_fingerprint
from astragents_cloud_runner.runner import (
    CloudApiClient,
    RunnerConfig,
    ScientificRunner,
    _acquire_trigger,
    _extract_scientist_session,
    _refill_failure_code,
)


ARTIFACT_KINDS = [
    "PACKET_ARCHIVE",
    "PACKET_MANIFEST",
    "SSO_EVIDENCE",
    "SSO_SUMMARY",
    "PROTOCOL_MANIFEST",
    "TOOL_LOG",
]


def validation_job() -> dict:
    return {
        "id": "11111111-1111-4111-8111-111111111111",
        "assignmentId": "22222222-2222-4222-8222-222222222222",
        "objectRoundId": "33333333-3333-4333-8333-333333333333",
        "packetId": "agpkt_0123456789abcdef",
        "packetContentSha256": "a" * 64,
        "protocolVersion": "cloud-analysis-protocol-v3",
        "triggerCandid": "1234567890123456789",
        "triggerJd": 2460000.5,
        "sourceObjectId": "ZTF_TEST",
        "objectFingerprint": (
            "d42790f8fa5af5f654a8f5504cace7b30ef54302d21ca757ad71c57dee3531b1"
        ),
        "artifacts": [
            {
                "kind": kind,
                "sha256": "b" * 64,
                "mediaType": "application/json",
                "byteLength": 3,
            }
            for kind in ARTIFACT_KINDS
        ] + [{
            "kind": "SCIENTIST_SESSION",
            "role": "SCIENTIST_SESSION",
            "domain": None,
            "sha256": "c" * 64,
            "mediaType": "application/zip",
            "byteLength": 128,
        }],
    }


class FakeApi:
    def __init__(self, fail_download: bool = False):
        self.fail_download = fail_download
        self.downloads: list[Path] = []
        self.json_calls: list[tuple[str, str, object]] = []

    def download(self, descriptor, assignment_id, destination: Path) -> Path:
        self.downloads.append(destination)
        if self.fail_download:
            raise RuntimeError("Cloud artifact transport is unavailable")
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(b"{}\n")
        return destination

    def json(self, method: str, path: str, value=None):
        self.json_calls.append((method, path, value))
        return {"status": "REJECTED"}


def runner(work_root: Path, api: FakeApi) -> ScientificRunner:
    value = object.__new__(ScientificRunner)
    value.config = SimpleNamespace(
        work_root=work_root,
        object_fingerprint_key="k" * 32,
    )
    value.api = api
    value.root = Path(__file__).parents[3] / "resources" / "pipeline"
    value.protocol = {"analysis_protocol_version": "cloud-analysis-protocol-v3"}
    return value


class RunnerValidationFailureTests(unittest.TestCase):
    def test_trigger_scan_selects_newest_eligible_alert_and_records_complete_response(self):
        alerts = [
            SimpleNamespace(
                candid=index,
                objectId=f"ZTF_{index}",
                candidate=SimpleNamespace(candid=index, jd=jd),
            )
            for index, jd in ((3, 2.0), (1, 4.0), (4, 3.0), (2, 5.0))
        ]
        provider = (
            lambda *_args, **_kwargs: alerts,
            lambda *_args, **_kwargs: {},
            lambda *_args, **_kwargs: {},
            lambda *_args, **_kwargs: {},
            lambda: None,
        )
        checked_candids: list[str] = []

        def passes(_candidate, _post_filters, candid):
            checked_candids.append(candid)
            return candid in {"3", "4"}

        with (
            patch("astragents_cloud_runner.runner.client", return_value=provider),
            patch(
                "astragents_cloud_runner.runner.day_windows",
                return_value=[(1.0, 2.0)],
            ) as day_window_provider,
            patch("astragents_cloud_runner.runner.retry_api_call", side_effect=lambda call: call()),
            patch("astragents_cloud_runner.runner._passes_post_filters", side_effect=passes),
        ):
            selected, _start, _end, scan_windows, selected_provider = _acquire_trigger(
                {"1"},
                {"filters": {}, "post_filters": {}},
            )

        self.assertIs(selected, alerts[2])
        self.assertIs(selected_provider, provider)
        day_window_provider.assert_called_once_with(0.99, width=0.05)
        self.assertEqual(checked_candids, ["3", "4", "2"])
        self.assertEqual(scan_windows, [{
            "start_jd": 1.0,
            "end_jd": 2.0,
            "alerts": alerts,
            "provider_alert_count": 4,
            "capture_scope": "complete",
        }])

    def test_busy_validation_queue_does_not_starve_refill(self):
        value = object.__new__(ScientificRunner)
        value._prefer_refill = False
        claimed_paths: list[str] = []

        def claim(_method, path, _value=None):
            claimed_paths.append(path)
            return {
                "status": "CLAIMED",
                "job": {"id": "11111111-1111-4111-8111-111111111111", "path": path},
            }

        value.api = SimpleNamespace(json=claim)
        with (
            patch.object(value, "_validate_submission"),
            patch.object(value, "_build_bundle") as build_bundle,
        ):
            self.assertEqual(value.run_once(), "VALIDATION_COMPLETED")
            self.assertEqual(value.run_once(), "REFILL_COMPLETED")

        self.assertEqual(claimed_paths, [
            "/api/v1/runner/validation-jobs/claim",
            "/api/v1/runner/refill-jobs/claim",
        ])
        build_bundle.assert_called_once()

    def test_runner_loop_recovers_after_one_failed_iteration(self):
        value = object.__new__(ScientificRunner)
        value.config = SimpleNamespace(poll_seconds=2.0)
        with (
            patch.object(
                value,
                "run_once",
                side_effect=[RuntimeError("provider response"), "IDLE", KeyboardInterrupt()],
            ),
            patch("astragents_cloud_runner.runner.time.sleep") as sleep,
            patch("builtins.print"),
            self.assertRaises(KeyboardInterrupt),
        ):
            value.run_forever()

        self.assertEqual([call.args[0] for call in sleep.call_args_list], [2.0, 2.0])

    def test_refill_cloud_and_network_failures_remain_retryable(self):
        self.assertIsNone(
            _refill_failure_code(
                RuntimeError("Cloud artifact upload failed"),
                cloud_write_started=True,
            )
        )
        self.assertIsNone(
            _refill_failure_code(
                urllib.error.URLError("provider unavailable"),
                cloud_write_started=False,
            )
        )
        self.assertEqual(
            _refill_failure_code(
                RuntimeError("deterministic packet mismatch"),
                cloud_write_started=False,
            ),
            "SCIENTIFIC_BUILD_FAILED",
        )
        self.assertEqual(
            _refill_failure_code(
                RuntimeError("NO_ELIGIBLE_CANDIDATE"),
                cloud_write_started=False,
            ),
            "NO_ELIGIBLE_CANDIDATE",
        )

    def test_scientist_session_rejects_duplicate_binding_members(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive_path = root / "duplicate-binding.zip"
            attempt = "44444444-4444-4444-8444-444444444444"
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                with zipfile.ZipFile(archive_path, "w") as archive:
                    archive.writestr("scientist-report.json", "{}")
                    archive.writestr("scientist-completion.json", "{}")
                    archive.writestr(f"attempts/{attempt}/decision-binding.json", "{}")
                    archive.writestr(f"attempts/{attempt}/decision-binding.json", "{\"duplicate\":true}")
                    archive.writestr(f"attempts/{attempt}/scientist.raw.txt", "{}")
                    archive.writestr(f"attempts/{attempt}/scientist-outcome.json", "{}")
                    archive.writestr(f"attempts/{attempt}/scientific-tool-journal.json", "{}")
            with self.assertRaisesRegex(RuntimeError, "entry is invalid"):
                _extract_scientist_session(archive_path, root / "extracted")

    def test_object_fingerprint_is_stable_secret_keyed_identity(self):
        self.assertEqual(
            object_fingerprint(
                "k" * 32,
                source="BABAMUL",
                survey="ZTF",
                source_object_id="ZTF_TEST",
            ),
            "d42790f8fa5af5f654a8f5504cace7b30ef54302d21ca757ad71c57dee3531b1",
        )
        self.assertNotEqual(
            object_fingerprint(
                "q" * 32,
                source="BABAMUL",
                survey="ZTF",
                source_object_id="ZTF_TEST",
            ),
            validation_job()["objectFingerprint"],
        )

    def test_untrusted_artifact_kind_is_rejected_before_file_access(self):
        with tempfile.TemporaryDirectory() as temporary:
            api = FakeApi()
            job = validation_job()
            job["artifacts"][-1]["kind"] = "../../outside"
            with self.assertRaisesRegex(RuntimeError, "artifact kind is invalid"):
                runner(Path(temporary), api)._validate_submission(job)
            self.assertEqual(api.downloads, [])
            self.assertEqual(api.json_calls, [])

    def test_untrusted_job_id_is_rejected_before_file_or_api_access(self):
        with tempfile.TemporaryDirectory() as temporary:
            api = FakeApi()
            job = validation_job()
            job["id"] = "../validation-job"
            with self.assertRaisesRegex(RuntimeError, "validation job identifier is invalid"):
                runner(Path(temporary), api)._validate_submission(job)
            self.assertEqual(api.downloads, [])
            self.assertEqual(api.json_calls, [])

    def test_invalid_fingerprint_is_not_a_scientific_rejection(self):
        with tempfile.TemporaryDirectory() as temporary:
            api = FakeApi()
            job = validation_job()
            job["objectFingerprint"] = "not-a-fingerprint"
            with self.assertRaisesRegex(RuntimeError, "object fingerprint is invalid"):
                runner(Path(temporary), api)._validate_submission(job)
            self.assertEqual(api.downloads, [])
            self.assertEqual(api.json_calls, [])

    def test_boolean_artifact_size_is_rejected_before_download(self):
        api = object.__new__(CloudApiClient)
        api._request = lambda *_args, **_kwargs: self.fail("download must not start")
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(RuntimeError, "descriptor size is invalid"):
                api.download(
                    {
                        "sha256": "a" * 64,
                        "byteLength": True,
                    },
                    None,
                    Path(temporary) / "artifact.json",
                )

    def test_cloud_transport_failure_does_not_become_scientific_rejection(self):
        with tempfile.TemporaryDirectory() as temporary:
            api = FakeApi(fail_download=True)
            with self.assertRaisesRegex(RuntimeError, "transport"):
                runner(Path(temporary), api)._validate_submission(validation_job())
            self.assertEqual(api.json_calls, [])

    def test_headless_scientist_replay_failure_is_reported_as_rejection(self):
        with tempfile.TemporaryDirectory() as temporary:
            api = FakeApi()
            with (
                patch(
                    "astragents_cloud_runner.runner.verify_cloud_bundle",
                    return_value={"sso_verification": {}},
                ),
                patch("astragents_cloud_runner.runner._verify_tool_log"),
                patch(
                    "astragents_cloud_runner.runner._extract_scientist_session",
                    return_value=Path(temporary) / "decision-binding.json",
                ),
                patch("astragents_cloud_runner.runner._run_scientist_replay", side_effect=RuntimeError("deterministic mismatch")),
                self.assertRaisesRegex(RuntimeError, "deterministic mismatch"),
            ):
                runner(Path(temporary), api)._validate_submission(validation_job())
            self.assertEqual(
                api.json_calls,
                [(
                    "POST",
                    "/api/v1/runner/validation-jobs/11111111-1111-4111-8111-111111111111/complete",
                    {
                        "status": "REJECTED",
                        "validationCode": "SCIENTIFIC_REPLAY_FAILED",
                    },
                )],
            )

    def test_deterministic_bundle_replay_failure_is_reported_as_rejection(self):
        with tempfile.TemporaryDirectory() as temporary:
            api = FakeApi()
            with (
                patch("astragents_cloud_runner.runner._verify_tool_log"),
                patch(
                    "astragents_cloud_runner.runner.verify_cloud_bundle",
                    side_effect=RuntimeError("bundle replay mismatch"),
                ),
                self.assertRaisesRegex(RuntimeError, "bundle replay mismatch"),
            ):
                runner(Path(temporary), api)._validate_submission(validation_job())
            self.assertEqual(
                api.json_calls,
                [(
                    "POST",
                    "/api/v1/runner/validation-jobs/11111111-1111-4111-8111-111111111111/complete",
                    {
                        "status": "REJECTED",
                        "validationCode": "SCIENTIFIC_REPLAY_FAILED",
                    },
                )],
            )

    def test_runner_http_override_is_limited_to_loopback_origins(self):
        environment = {
            "ASTRAGENTS_CLOUD_BASE_URL": "http://cloud.invalid",
            "ASTRAGENTS_RUNNER_ALLOW_HTTP": "true",
            "ASTRAGENTS_RUNNER_API_TOKEN": "r" * 32,
            "ASTRAGENTS_RUNNER_ID": "runner-test",
            "ASTRAGRID_PACKET_SECRET": "p" * 32,
            "ASTRAGENTS_OBJECT_FINGERPRINT_KEY": "f" * 32,
            "BABAMUL_API_TOKEN": "test",
        }
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, environment, clear=True):
            with self.assertRaisesRegex(RuntimeError, "BASE_URL is invalid"):
                RunnerConfig.from_environment(Path(temporary), 5)

    def test_runner_cloud_url_must_be_an_origin(self):
        environment = {
            "ASTRAGENTS_CLOUD_BASE_URL": "https://cloud.example/api?redirect=true",
            "ASTRAGENTS_RUNNER_API_TOKEN": "r" * 32,
            "ASTRAGENTS_RUNNER_ID": "runner-test",
            "ASTRAGRID_PACKET_SECRET": "p" * 32,
            "ASTRAGENTS_OBJECT_FINGERPRINT_KEY": "f" * 32,
            "BABAMUL_API_TOKEN": "test",
        }
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, environment, clear=True):
            with self.assertRaisesRegex(RuntimeError, "BASE_URL is invalid"):
                RunnerConfig.from_environment(Path(temporary), 5)


if __name__ == "__main__":
    unittest.main()
