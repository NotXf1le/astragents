from __future__ import annotations

import unittest

from astragrid_ztf.timeline import dedupe_photometry_rows


class TimelineDedupeTests(unittest.TestCase):
    def test_exact_duplicate_collapses_without_merging_distinct_measurements(self):
        base = {
            "time": 100.0,
            "band": "r",
            "magpsf": 18.0,
            "sigmapsf": 0.1,
            "isdiffpos": True,
            "psfFlux": 10.0,
            "psfFluxErr": 1.0,
        }
        distinct = {**base, "psfFlux": 11.0}
        result = dedupe_photometry_rows([base, dict(base), distinct])
        self.assertEqual(result, [base, distinct])


if __name__ == "__main__":
    unittest.main()
