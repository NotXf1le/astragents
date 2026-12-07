from __future__ import annotations

import unittest
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from jsonschema import validate

from astragrid_ztf.identifiers import canonical_candid
from astragrid_ztf.live.scan import cmd_scan_live, select_live_candidates


def candidate(*, candid: int, jd: float, drb: float = 0.9):
    return SimpleNamespace(
        candid=candid,
        jd=jd,
        fid=2,
        band="r",
        magpsf=18.0,
        sigmapsf=0.1,
        diffmaglim=20.0,
        isdiffpos=True,
        nbad=0,
        nneg=0,
        mindtoedge=100.0,
        drb=drb,
        drbversion="fixture",
        ndethist=5,
        ra=10.0,
        dec=20.0,
    )


def alert(object_id: str, value: SimpleNamespace, *, top_level_candid: int | None = None):
    return SimpleNamespace(
        objectId=object_id,
        candid=value.candid if top_level_candid is None else top_level_candid,
        candidate=value,
    )


class CanonicalCandidTests(unittest.TestCase):
    def test_preserves_large_decimal_identity(self):
        value = 2**63 + 17
        self.assertEqual(canonical_candid(value), str(value))
        self.assertEqual(
            canonical_candid("2912345678901234567"),
            "2912345678901234567",
        )

    def test_rejects_lossy_or_noncanonical_values(self):
        for value in (
            True,
            1.0,
            "01",
            "1e3",
            -1,
            "-1",
            " 1",
            "١",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                canonical_candid(value)


class LiveScanSelectionTests(unittest.TestCase):
    def test_malformed_alert_cannot_hide_later_valid_alert_for_same_object(self):
        malformed = alert(
            "ZTF_A", candidate(candid=100, jd=100.0), top_level_candid=999,
        )
        good = alert("ZTF_A", candidate(candid=101, jd=101.0))
        self.assertEqual(
            select_live_candidates([malformed, good]),
            select_live_candidates([good, malformed]),
        )
        self.assertEqual(select_live_candidates([malformed, good])[0]["candid"], "101")

    def test_newest_eligible_alert_is_selected_independent_of_provider_order(self):
        older = alert("ZTF_A", candidate(candid=200, jd=100.0))
        newer = alert("ZTF_A", candidate(candid=201, jd=102.0))
        other = alert("ZTF_B", candidate(candid=300, jd=101.0))
        expected = ["201", "300"]
        self.assertEqual(
            [row["candid"] for row in select_live_candidates([older, other, newer])],
            expected,
        )
        self.assertEqual(
            [row["candid"] for row in select_live_candidates([newer, older, other])],
            expected,
        )

    def test_post_filter_runs_before_newest_per_object_selection(self):
        rejected = alert("ZTF_A", candidate(candid=202, jd=103.0, drb=0.1))
        accepted = alert("ZTF_A", candidate(candid=201, jd=102.0, drb=0.9))
        rows = select_live_candidates(
            [rejected, accepted], {"require_valid_current_alert": True},
        )
        self.assertEqual([row["candid"] for row in rows], ["201"])

    def test_command_queries_exact_window_without_client_side_candidate_cap(self):
        alerts = [
            alert(f"ZTF_{index}", candidate(candid=1000 + index, jd=100.5))
            for index in range(75)
        ]
        calls = []

        def get_alerts(_survey, **kwargs):
            calls.append(kwargs)
            return alerts

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            policy = root / "filter.json"
            output = root / "shortlist.json"
            policy.write_text(json.dumps({"filters": {}, "post_filters": {}}), encoding="utf-8")
            args = SimpleNamespace(
                start_jd=100.1,
                end_jd=100.9,
                filter=str(policy),
                output=str(output),
            )
            with mock.patch(
                "astragrid_ztf.live.scan.client",
                return_value=(get_alerts, None, None, None, None),
            ):
                cmd_scan_live(args)
            payload = json.loads(output.read_text(encoding="utf-8"))

        self.assertEqual(calls, [{"start_jd": 100.1, "end_jd": 100.9}])
        self.assertEqual(payload["schema_version"], "live-scan-batch-v1")
        self.assertEqual(payload["selection_version"], "live-newest-eligible-per-object-v1")
        self.assertEqual(len(payload["candidates"]), 75)
        pipeline_root = Path(__file__).resolve().parents[1]
        validate(
            payload,
            json.loads(
                (pipeline_root / "schemas/live_scan_batch.schema.json").read_text(
                    encoding="utf-8",
                )
            ),
        )
        validate(
            json.loads((pipeline_root / "config/live_scan.json").read_text(encoding="utf-8")),
            json.loads(
                (pipeline_root / "schemas/live_scan_policy.schema.json").read_text(
                    encoding="utf-8",
                )
            ),
        )


if __name__ == "__main__":
    unittest.main()
