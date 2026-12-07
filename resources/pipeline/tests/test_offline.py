from __future__ import annotations

import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from astropy.io import fits

from astragrid_ztf.babamul_io import current_jd
from astragrid_ztf.live.scan import _passes_post_filters
from astragrid_ztf.live.scan import _passes_post_filters as live_passes_post_filters
from astragrid_ztf.packet import build_packet
from astragrid_ztf.release import verify_packet
from astragrid_ztf.util import (
    build_sha256sums,
    opaque_packet_id,
    select_evenly,
)

ROOT = Path(__file__).resolve().parents[1]


def fits_blob(value: float = 1.0) -> bytes:
    import io

    stream = io.BytesIO()
    fits.PrimaryHDU(
        np.full((8, 8), value, dtype=np.float32)
    ).writeto(stream)
    return stream.getvalue()


class FakeModel:
    def __init__(self, data):
        self._data = data

    def model_dump(self, **_kwargs):
        return self._data


class OfflineTests(unittest.TestCase):
    def test_scan_live_compatibility_import_uses_canonical_implementation(self):
        self.assertIs(_passes_post_filters, live_passes_post_filters)

    def test_opaque_id_is_stable(self):
        self.assertEqual(
            opaque_packet_id("long-enough-secret", "ZTF1", 1.0),
            opaque_packet_id("long-enough-secret", "ZTF1", 1.0),
        )
        self.assertNotEqual(
            opaque_packet_id("long-enough-secret", "ZTF1", 1.0),
            opaque_packet_id("long-enough-secret", "ZTF2", 1.0),
        )

    def test_select_evenly(self):
        self.assertEqual(
            select_evenly(list(range(10)), 3),
            [0, 4, 9],
        )
        with self.assertRaises(ValueError):
            select_evenly([1], 0)

    def test_post_filters_are_applied(self):
        candidate = SimpleNamespace(
            ndethist=1,
            candid=1,
            isdiffpos=True,
            jd=999999999.0,
            magpsf=19.0,
            sigmapsf=0.1,
            nbad=0,
            mindtoedge=100.0,
            drb=0.9,
        )
        self.assertFalse(
            _passes_post_filters(
                candidate,
                {"minimum_ndethist": 2},
                "1",
            )
        )
        candidate.ndethist = 3
        self.assertTrue(
            _passes_post_filters(
                candidate,
                {
                    "minimum_ndethist": 2,
                    "require_valid_current_alert": True,
                },
                "1",
            )
        )

    def test_live_filter_keeps_a_quality_trigger_with_ndethist_one(self):
        post_filters = json.loads(
            (ROOT / "config/live_filter.json").read_text()
        )["post_filters"]
        self.assertNotIn("minimum_ndethist", post_filters)
        candidate = SimpleNamespace(
            ndethist=1,
            candid=9007199254740993,
            isdiffpos=True,
            jd=current_jd(),
            magpsf=19.0,
            sigmapsf=0.1,
            nbad=0,
            mindtoedge=100.0,
            drb=0.9,
        )
        self.assertTrue(
            _passes_post_filters(candidate, post_filters, "9007199254740993")
        )

    def test_verify_packet_rejects_extra_file(self):
        with tempfile.TemporaryDirectory() as temp:
            packet = Path(temp)
            (packet / "packet.json").write_text("{}")
            (packet / "SHA256SUMS").write_text(
                build_sha256sums(packet)
            )
            self.assertTrue(verify_packet(packet)["valid"])
            (packet / "leak.txt").write_text("secret")
            result = verify_packet(packet)
            self.assertFalse(result["valid"])
            self.assertTrue(
                any(
                    error["error"] == "unexpected_file"
                    for error in result["errors"]
                )
            )

    def test_build_packet_separates_private_mapping(self):
        candidate = SimpleNamespace(
            candid=123,
            jd=100.0,
            fid=2,
            band="r",
            magpsf=19.0,
            sigmapsf=0.1,
            diffmaglim=20.0,
            isdiffpos=True,
            fwhm=2.0,
            elong=1.0,
            nneg=0,
            nbad=0,
            scorr=10.0,
            snr_psf=8.0,
            snr_ap=8.0,
            distnr=10.0,
            magnr=20.0,
            distpsnr1=10.0,
            sgscore1=0.2,
            ssdistnr=-999.0,
            ssnamenr=None,
            drb=0.99,
            rb=0.9,
            ra=1.0,
            dec=2.0,
        )
        alert = SimpleNamespace(
            candid=123,
            objectId="ZTF_TEST",
            candidate=candidate,
        )
        full = SimpleNamespace(
            **alert.__dict__,
            prv_candidates=[],
            prv_nondetections=[],
            fp_hists=[],
            properties=FakeModel({}),
        )
        cutouts = SimpleNamespace(
            cutoutScience=fits_blob(1),
            cutoutTemplate=fits_blob(1),
            cutoutDifference=fits_blob(0),
        )

        def fake_client():
            return (
                lambda *_args, **_kwargs: [alert],
                lambda *_args, **_kwargs: FakeModel({}),
                lambda *_args, **_kwargs: cutouts,
                lambda *_args, **_kwargs: full,
                lambda: None,
            )

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            public = root / "public"
            private = root / "private"
            with patch(
                "astragrid_ztf.packet.client",
                fake_client,
            ):
                result = build_packet(
                    object_id="ZTF_TEST",
                    output_dir=public,
                    private_output_dir=private,
                    snapshot_jd=100.0,
                    trigger_candid="123",
                    decision_started_at_utc="2026-08-15T00:00:00Z",
                    secret="long-enough-secret",
                )
            self.assertTrue(Path(result["public_zip"]).exists())
            self.assertTrue(Path(result["private_mapping"]).exists())
            self.assertEqual(
                Path(result["private_mapping"]).parent,
                private,
            )
            self.assertEqual(
                list(public.glob("*.private_mapping.json")),
                [],
            )
            with zipfile.ZipFile(result["public_zip"]) as archive:
                alert_public = json.loads(
                    archive.read("observations/epoch_001/alert.json")
                )
                public_text = b"\n".join(
                    archive.read(name)
                    for name in archive.namelist()
                    if name.endswith((".json", ".csv", ".md"))
                )
        self.assertEqual(alert_public["candid"], "123")
        self.assertNotIn(b"ZTF_TEST", public_text)

if __name__ == "__main__":
    unittest.main()
