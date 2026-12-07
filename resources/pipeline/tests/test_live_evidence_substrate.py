from __future__ import annotations

import csv
import io
import json
import tempfile
import unittest
import zipfile
from enum import Enum
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from astropy.io import fits

from astragrid_ztf.measurements import fit_astrometric_motion, image_metrics
from astragrid_ztf.packet import build_packet
from astragrid_ztf.runtime_provenance import validate_runtime_provenance
from astragrid_ztf.verifier import verify_science_packet


PIPELINE_ROOT = Path(__file__).resolve().parents[1]


class ProviderBand(str, Enum):
    r = "r"


def fits_blob(data: np.ndarray) -> bytes:
    stream = io.BytesIO()
    fits.PrimaryHDU(np.asarray(data, dtype=np.float32)).writeto(stream)
    return stream.getvalue()


def candidate(*, candid: int, jd: float, ndethist: int = 1, **overrides):
    values = {
        "candid": candid,
        "jd": jd,
        "fid": 2,
        "band": ProviderBand.r,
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
        "distpsnr1": 8.0,
        "ssdistnr": -999.0,
        "ssnamenr": None,
        "drb": 0.99,
        "drbversion": "d6_m9",
        "ra": 10.0,
        "dec": 20.0,
        "ndethist": ndethist,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def photometry(jd: float, **overrides):
    values = dict(
        jd=jd,
        band=ProviderBand.r,
        magpsf=None,
        sigmapsf=None,
        diffmaglim=20.0,
        isdiffpos=None,
        psfFlux=None,
        psfFluxErr=None,
        snr=None,
    )
    values.update(overrides)
    return SimpleNamespace(**values)


class LiveEvidenceSubstrateTests(unittest.TestCase):
    def test_trigger_bound_packet_excludes_future_state_and_preserves_large_candid(self):
        pre = candidate(candid=9007199254740992, jd=99.0, ndethist=1)
        trigger = candidate(candid=9007199254740993, jd=100.0, ndethist=2)
        future = candidate(candid=9007199254740994, jd=101.0, ndethist=99)
        alerts = [
            SimpleNamespace(candid=pre.candid, objectId="ZTF_TEST", candidate=pre),
            SimpleNamespace(candid=trigger.candid, objectId="ZTF_TEST", candidate=trigger),
            SimpleNamespace(candid=future.candid, objectId="ZTF_TEST", candidate=future),
        ]
        full = SimpleNamespace(
            candid=future.candid,
            objectId="ZTF_TEST",
            candidate=future,
            prv_candidates=[pre, trigger, future],
            prv_nondetections=[photometry(98.0), photometry(101.5)],
            fp_hists=[
                photometry(
                    99.5,
                    field=22,
                    ccdid=3,
                    qid=1,
                    pid=11,
                    rfid=7,
                    programid=1,
                    procstatus=0,
                    infobitssci=0,
                ),
                photometry(102.0),
            ],
            properties={
                "classification": "SN Ia",
                "tns_name": "SN 2099future",
                "updated_jd": 101.0,
            },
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
                lambda *_args, **_kwargs: {
                    "classification": "future classification",
                    "tns_name": "SN 2099future",
                },
                lambda _survey, candid_value: requested_cutouts.append(candid_value) or cutouts,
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
                trigger_candid="9007199254740993",
                max_cutout_epochs=3,
                secret="long-enough-secret",
            )
            extracted = Path(temp) / "extracted"
            with zipfile.ZipFile(result["public_zip"]) as archive:
                archive.extractall(extracted)
                packet = json.loads(archive.read("packet.json"))
                alert_names = sorted(
                    name for name in archive.namelist() if name.endswith("/alert.json")
                )
                public_alerts = [json.loads(archive.read(name)) for name in alert_names]
                metrics = json.loads(archive.read("timeline/epoch_metrics.json"))["epochs"]
                motion_fit = json.loads(archive.read("timeline/motion_fit.json"))
                detections = list(
                    csv.DictReader(io.StringIO(archive.read("timeline/detections.csv").decode()))
                )
                nondetections = list(
                    csv.DictReader(io.StringIO(archive.read("timeline/nondetections.csv").decode()))
                )
                forced = list(
                    csv.DictReader(io.StringIO(archive.read("timeline/forced_photometry.csv").decode()))
                )
                cutout_selection = json.loads(
                    archive.read("timeline/cutout_selection.json")
                )
                episode = json.loads(archive.read("timeline/episode_summary.json"))
                runtime_provenance = json.loads(
                    archive.read("integrity/runtime_provenance.json")
                )
                catalog = json.loads(archive.read("context/catalog_snapshot.json"))
                broker = json.loads(archive.read("context/broker_context.json"))
            verification = verify_science_packet(
                extracted,
                json.loads(
                    (PIPELINE_ROOT / "config" / "quorum.json").read_text(
                        encoding="utf-8"
                    )
                ),
            )

        self.assertEqual(packet["snapshot"]["trigger_candid"], "9007199254740993")
        self.assertEqual(packet["snapshot"]["cutoff_jd"], 100.0)
        self.assertEqual(result["trigger_candid"], "9007199254740993")
        self.assertIn(9007199254740993, requested_cutouts)
        self.assertNotIn(9007199254740994, requested_cutouts)
        self.assertTrue(all(isinstance(item["candid"], str) for item in public_alerts))
        self.assertTrue(all(item["candidate"]["jd"] <= 100.0 for item in public_alerts))
        self.assertTrue(all(isinstance(item["candid"], str) for item in metrics))
        self.assertTrue(all("bad_pixel_count_center_5x5" in item for item in metrics))
        self.assertIn("input_summary", motion_fit)
        self.assertIn("limitations", motion_fit)
        self.assertTrue(all(float(item["jd"]) <= 100.0 for item in detections))
        self.assertTrue(all(item["band"] == "r" for item in detections))
        self.assertEqual([float(item["time"]) for item in nondetections], [98.0])
        self.assertEqual([float(item["time"]) for item in forced], [99.5])
        self.assertEqual(forced[0]["field"], "22")
        self.assertEqual(cutout_selection["selected_candids"][-1], "9007199254740993")
        self.assertIn(
            "TRIGGER",
            cutout_selection["roles_by_candid"]["9007199254740993"],
        )
        self.assertEqual(episode["trigger"]["candid"], "9007199254740993")
        self.assertEqual(episode["trigger"]["band"], "r")
        self.assertEqual(validate_runtime_provenance(runtime_provenance), [])
        self.assertEqual(verification["status"], "PASS")
        self.assertEqual(
            verification["checks"]["episode_summary"]["algorithm_version"],
            "live-episode-model-comparison-v4",
        )
        self.assertEqual(
            verification["checks"]["runtime_provenance"]["collector_version"],
            "scientific-runtime-provenance-v1",
        )
        self.assertEqual(catalog, {
            "available": False,
            "reason_code": "CURRENT_CROSS_MATCHES_EXCLUDED_NOT_AS_OF_TRIGGER",
        })
        self.assertEqual(broker, {
            "available": False,
            "reason_code": "CURRENT_BROKER_CONTEXT_EXCLUDED_NOT_AS_OF_TRIGGER",
        })
        serialized_public = json.dumps({
            "packet": packet,
            "alerts": public_alerts,
            "metrics": metrics,
            "detections": detections,
            "nondetections": nondetections,
            "forced": forced,
            "catalog": catalog,
            "broker": broker,
        })
        self.assertNotIn("SN 2099future", serialized_public)
        self.assertNotIn("future classification", serialized_public)
        self.assertNotIn("101.5", serialized_public)
        self.assertNotIn("102.0", serialized_public)

    def test_trigger_must_exist_and_match_cutoff(self):
        trigger = candidate(candid=101, jd=100.0)
        alert = SimpleNamespace(candid=101, objectId="ZTF_TEST", candidate=trigger)
        full = SimpleNamespace(
            **alert.__dict__, prv_candidates=[], prv_nondetections=[], fp_hists=[], properties={}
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
            with self.assertRaisesRegex(RuntimeError, "TRIGGER_CANDID_NOT_FOUND"):
                build_packet(
                    object_id="ZTF_TEST", output_dir=Path(temp) / "missing",
                    snapshot_jd=100.0, trigger_candid="102",
                    secret="long-enough-secret",
                )
            with self.assertRaisesRegex(RuntimeError, "TRIGGER_JD_MISMATCH"):
                build_packet(
                    object_id="ZTF_TEST", output_dir=Path(temp) / "mismatch",
                    snapshot_jd=100.01, trigger_candid="101",
                    secret="long-enough-secret",
                )

    def test_python_outputs_structured_image_and_motion_limitations(self):
        pixels = np.ones((9, 9), dtype=np.float32)
        pixels[4, 4] = np.nan
        pixels[2, 2] = 5.0
        measured = image_metrics(pixels)
        self.assertEqual(measured["bad_pixel_count_center_5x5"], 1)
        self.assertEqual(measured["bad_pixel_count_stamp"], 1)
        self.assertIsNotNone(measured["centroid_offset_px"])

        motion = fit_astrometric_motion([
            {"epoch_id": "epoch_001", "jd": 1.0, "dra_arcsec": 0.0, "ddec_arcsec": 0.0},
            {"epoch_id": "epoch_002", "jd": 2.0, "dra_arcsec": 0.0, "ddec_arcsec": 0.0},
        ])
        self.assertEqual(motion["input_summary"]["epoch_count"], 2)
        self.assertEqual(motion["input_summary"]["time_baseline_days"], 1.0)
        self.assertIn("FEWER_THAN_THREE_ASTROMETRIC_EPOCHS", motion["limitations"])
        self.assertIn("INSUFFICIENT_H1_RESIDUAL_DEGREES_OF_FREEDOM", motion["limitations"])
        self.assertIn("DEFAULT_POSITION_UNCERTAINTY_USED", motion["limitations"])


if __name__ == "__main__":
    unittest.main()
