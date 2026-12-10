from __future__ import annotations

import csv
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from astragrid_ztf.episode import _forced_context
from astragrid_ztf.packet import build_packet
from astragrid_ztf.sanitize import (
    HISTORY_NORMALIZATION_VERSION,
    LEGACY_HISTORY_NORMALIZATION,
    photometry_row,
)
from astragrid_ztf.timeline import dedupe_photometry_rows
from astragrid_ztf.verifier import verify_science_packet
from test_live_evidence_substrate import candidate, fits_blob


class NativePhotometryHistoryTests(unittest.TestCase):
    def test_native_photometry_preserves_detector_units_without_legacy_alias(self):
        point = {"jd": 99, "fid": 3, "rcid": 0, "forcediffimflux": -484.95,
                 "forcediffimfluxunc": 75.65, "magzpsci": 25.4, "magzpsciunc": 0.02,
                 "rfid": 7, "procstatus": "0"}
        row = photometry_row(point, source="forced")
        self.assertEqual(row["band"], "i")
        self.assertEqual(row["rcid"], 0)
        self.assertEqual(row["forcediffimflux_dn"], -484.95)
        self.assertEqual(row["forcediffimfluxunc_dn"], 75.65)
        self.assertIsNone(row["psfFlux"])
        self.assertIsNone(row["psfFluxErr"])
        self.assertEqual(row["procstatus"], "0")
        self.assertEqual(row["magzpsci"], 25.4)
        zero = photometry_row({**point, "forcediffimflux": 0, "forcediffimfluxunc": 0}, source="forced")
        self.assertEqual(zero["forcediffimflux_dn"], 0)
        self.assertIsNone(zero["forcediffimfluxunc_dn"])
        missing = photometry_row({**point, "forcediffimflux": float("nan"), "forcediffimfluxunc": -999}, source="forced")
        self.assertIsNone(missing["forcediffimflux_dn"])
        self.assertIsNone(missing["forcediffimfluxunc_dn"])
        self.assertIsNone(photometry_row({**point, "band": "g"})["band"])
        self.assertIsNone(photometry_row({"jd": 99, "fid": 9})["band"])
        self.assertEqual([photometry_row({"jd": 99, "fid": fid})["band"] for fid in (1, 2, 3)], ["g", "r", "i"])
        self.assertIsNone(photometry_row(point)["forcediffimflux_dn"])
        old = photometry_row({**point, "band": "i", "psfFlux": 7, "psfFluxErr": 2}, source="forced", history_normalization=LEGACY_HISTORY_NORMALIZATION)
        self.assertEqual(old["psfFlux"], 7)
        self.assertEqual(old["psfFluxErr"], 2)
        self.assertNotIn("forcediffimflux_dn", old)
        self.assertIsNone(photometry_row(point, history_normalization=LEGACY_HISTORY_NORMALIZATION)["band"])
        rows = dedupe_photometry_rows([row, dict(row), {**row, "forcediffimflux_dn": 1}])
        self.assertEqual(len(rows), 2)
        context = _forced_context(rows, band="i", trigger_jd=100)
        self.assertEqual(context["native_dn_flux_pair_count"], 2)
        self.assertEqual(context["signed_flux_measurement_count"], 0)
        self.assertEqual(context["scientific_use"], "CONTEXT_ONLY_UNTIL_REFERENCE_AND_QUALITY_QUALIFIED")

    def test_native_history_packet_verified_and_legacy_still_supported(self):
        trigger = candidate(candid=9007199254740993, jd=100)
        alert = SimpleNamespace(candid=trigger.candid, objectId="ZTF_TEST", candidate=trigger)
        full = SimpleNamespace(candid=trigger.candid, objectId="ZTF_TEST", candidate=trigger,
            prv_candidates=[], prv_nondetections=[{"jd": 99.2, "fid": 2, "diffmaglim": 21}, {"jd":99.8,"fid":1,"diffmaglim":23},{"jd":100.1,"fid":2,"diffmaglim":25}],
            fp_hists=[{"jd":99.2,"fid":2,"forcediffimflux":-30,"forcediffimfluxunc":3,"rcid":3,"rfid":10,"field":12,"magzpsci":25.1,"procstatus":"0"},{"jd":100.1,"fid":2,"forcediffimflux":500,"forcediffimfluxunc":2}])
        pixels = np.ones((9, 9), dtype=np.float32)
        cutouts = SimpleNamespace(cutoutScience=fits_blob(pixels), cutoutTemplate=fits_blob(pixels), cutoutDifference=fits_blob(pixels))
        provider = (lambda *_a, **_k: [alert],lambda *_a, **_k: {},lambda *_a, **_k: cutouts,lambda *_a, **_k: full,lambda: None)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            policy = json.loads((Path(__file__).resolve().parents[1]/"config"/"quorum.json").read_text())
            for mode in (HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION):
                out = root/mode
                result = build_packet(object_id="ZTF_TEST",output_dir=out/"public",private_output_dir=out/"private",snapshot_jd=100,trigger_candid=str(trigger.candid),secret="long-enough-secret",decision_started_at_utc="2026-12-10T00:49:41Z",provider_client=provider,history_normalization=mode)
                with zipfile.ZipFile(result["public_zip"]) as z:
                    extracted=out/"extracted"
                    z.extractall(extracted)
                    episode=json.loads(z.read("timeline/episode_summary.json"))
                    packet=json.loads(z.read("packet.json"))
                    forced=list(csv.DictReader(io.StringIO(z.read("timeline/forced_photometry.csv").decode())))
                self.assertEqual(verify_science_packet(extracted, policy)["status"],"PASS")
                self.assertEqual(packet["counts"]["upper_limits"],2)
                self.assertEqual(packet["counts"]["forced_photometry_measurements"],1)
                if mode == HISTORY_NORMALIZATION_VERSION:
                    self.assertEqual(packet["policy"]["history_normalization"],mode)
                    self.assertEqual(episode["onset_constraint"]["state"],"BOUNDED_BY_LAST_SAME_BAND_UPPER_LIMIT")
                    self.assertEqual(episode["forced_photometry_context"]["native_dn_flux_pair_count"],1)
                    self.assertEqual(episode["forced_photometry_context"]["signed_flux_measurement_count"],0)
                    self.assertEqual(float(forced[0]["forcediffimflux_dn"]),-30)
                else:
                    self.assertNotIn("history_normalization",packet["policy"])
                    self.assertEqual(episode["onset_constraint"]["state"],"UNBOUNDED")
                    self.assertEqual(episode["forced_photometry_context"]["same_band_measurement_count"],0)
                    self.assertNotIn("forcediffimflux_dn",forced[0])
