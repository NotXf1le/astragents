from __future__ import annotations

import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from astropy.io import fits

from astragrid_ztf.packet import build_packet
from astragrid_ztf.protocol import packet_content_sha256
from astragrid_ztf.sanitize import HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION
from astragents_cloud_runner.source_snapshot import (
    PacketSourceRecorder,
    load_packet_source_snapshot,
    replay_packet_source_snapshot,
)


def fits_blob(value: float) -> bytes:
    stream = io.BytesIO()
    pixels = np.full((9, 9), value, dtype=np.float32)
    pixels[0, 0] = np.nan
    fits.PrimaryHDU(pixels).writeto(stream)
    return stream.getvalue()


def candidate(candid: int, jd: float) -> SimpleNamespace:
    return SimpleNamespace(
        candid=candid,
        jd=jd,
        fid=2,
        band="r",
        pid=11,
        field=22,
        rcid=3,
        magpsf=19.0,
        sigmapsf=0.1,
        diffmaglim=20.5,
        isdiffpos=True,
        fwhm=2.1,
        elong=1.05,
        nneg=0,
        nbad=0,
        mindtoedge=100.0,
        chipsf=1.2,
        snr_psf=10.0,
        distpsnr1=8.0,
        ssdistnr=-999.0,
        ssnamenr=None,
        drb=0.99,
        drbversion="d6_m9",
        ra=10.0,
        dec=20.0,
        ndethist=2,
    )


class SourceSnapshotTests(unittest.TestCase):
    def test_stored_legacy_snapshot_replays_exact_packet_content_without_network(self) -> None:
        self._assert_replay_for_mode(LEGACY_HISTORY_NORMALIZATION)

    def test_stored_native_snapshot_replays_exact_packet_content_without_network(self) -> None:
        self._assert_replay_for_mode(HISTORY_NORMALIZATION_VERSION)

    def _assert_replay_for_mode(self, mode: str) -> None:
        first = candidate(9007199254740992, 99.0)
        trigger = candidate(9007199254740993, 100.0)
        alerts = [
            SimpleNamespace(candid=first.candid, objectId="ZTF_REPLAY", candidate=first),
            SimpleNamespace(candid=trigger.candid, objectId="ZTF_REPLAY", candidate=trigger),
        ]
        full = SimpleNamespace(
            candid=trigger.candid,
            objectId="ZTF_REPLAY",
            candidate=trigger,
            prv_candidates=[first, trigger],
            prv_nondetections=[],
            fp_hists=[],
            properties={},
        )
        cutouts = {
            candid_value: SimpleNamespace(
                cutoutScience=fits_blob(float(index + 1)),
                cutoutTemplate=fits_blob(float(index + 2)),
                cutoutDifference=fits_blob(float(index + 3)),
            )
            for index, candid_value in enumerate((first.candid, trigger.candid))
        }
        provider_calls = {"object": 0, "alerts": 0, "cutouts": 0}

        def provider_client():
            def get_alerts(*_args, **_kwargs):
                provider_calls["alerts"] += 1
                return alerts

            def get_cutouts(_survey, candid_value):
                provider_calls["cutouts"] += 1
                return cutouts[int(candid_value)]

            def get_object(*_args, **_kwargs):
                provider_calls["object"] += 1
                return full

            return get_alerts, lambda *_args, **_kwargs: {}, get_cutouts, get_object, lambda: None

        parameters = {
            "object_id": "ZTF_REPLAY",
            "snapshot_jd": 100.0,
            "trigger_candid": "9007199254740993",
            "trigger_jd_tolerance_days": 1e-7,
            "max_cutout_epochs": 2,
            "history_days": 365.0,
            "include_broker_scores": True,
            "decision_started_at_utc": "2026-07-23T10:00:00Z",
            "known_history_partial_reasons": [],
        }

        if mode == HISTORY_NORMALIZATION_VERSION:
            parameters["history_normalization"] = mode
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            recorder = PacketSourceRecorder(
                provider_client=provider_client(),
                selected_trigger_alert=alerts[-1],
                scan_windows=[{
                    "start_jd": 99.5,
                    "end_jd": 100.5,
                    "alerts": alerts,
                    "provider_alert_count": len(alerts),
                    "capture_scope": "complete",
                }],
                query={"start_jd": 99.5, "end_jd": 100.5, "filters": {}},
                fetched_at_utc="2026-07-23T10:00:00Z",
            )
            original = build_packet(
                **{**parameters, "history_normalization": mode},
                output_dir=root / "original-public",
                private_output_dir=root / "original-private",
                secret="reproducible-packet-secret",
                provider_client=recorder.provider_client(),
            )
            original_zip = Path(original["public_zip"])
            original_content_hash = packet_content_sha256(original_zip)
            with zipfile.ZipFile(original_zip) as archive:
                original_manifest = archive.read("SHA256SUMS")
            first_snapshot = recorder.write(
                root / "source-1.zip",
                packet_parameters=parameters,
                packet_id=original["packet_id"],
                packet_content_sha256=original_content_hash,
                packet_manifest=original_manifest,
                packet_counts=original["counts"],
            )
            second_snapshot = recorder.write(
                root / "source-2.zip",
                packet_parameters=parameters,
                packet_id=original["packet_id"],
                packet_content_sha256=original_content_hash,
                packet_manifest=original_manifest,
                packet_counts=original["counts"],
            )
            calls_before_replay = dict(provider_calls)
            replayed = replay_packet_source_snapshot(
                first_snapshot,
                output_dir=root / "replayed-public",
                private_output_dir=root / "replayed-private",
                secret="reproducible-packet-secret",
            )

            self.assertEqual(first_snapshot.read_bytes(), second_snapshot.read_bytes())
            self.assertEqual(provider_calls, calls_before_replay)
            self.assertEqual(replayed["packet_id"], original["packet_id"])
            self.assertEqual(packet_content_sha256(Path(replayed["public_zip"])), original_content_hash)
            self.assertEqual(replayed["counts"], original["counts"])
            with zipfile.ZipFile(first_snapshot) as archive:
                source = json.loads(archive.read("source.json"))
                registry = archive.read("SHA256SUMS").decode("utf-8")
                self.assertEqual(source["packet_build"]["expected_packet_content_sha256"], original_content_hash)
                self.assertEqual(source["packet_build"]["trigger_candid"], "9007199254740993")
                if mode == HISTORY_NORMALIZATION_VERSION:
                    self.assertEqual(source["packet_build"]["history_normalization"], mode)
                else:
                    self.assertNotIn("history_normalization", source["packet_build"])
                self.assertNotIn("reproducible-packet-secret", json.dumps(source))
                self.assertIn("cutouts/9007199254740993/difference.fits", registry)

    def test_snapshot_rejects_an_unregistered_archive_member(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            archive_path = Path(temporary) / "invalid.zip"
            with zipfile.ZipFile(archive_path, "w") as archive:
                archive.writestr("source.json", "{}")
                archive.writestr("SHA256SUMS", "")
                archive.writestr("unexpected.txt", "not registered")
            with self.assertRaisesRegex(RuntimeError, "REGISTRY_INCOHERENT"):
                load_packet_source_snapshot(archive_path)


if __name__ == "__main__":
    unittest.main()
