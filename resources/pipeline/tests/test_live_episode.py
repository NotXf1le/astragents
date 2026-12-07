from __future__ import annotations

import math
import unittest

from astragrid_ztf.episode import build_episode_summary


def detection(
    candid: int,
    jd: float,
    magnitude: float,
    *,
    flux: float | None = None,
    flux_error: float | None = None,
) -> dict:
    return {
        "candid": candid,
        "jd": jd,
        "time": jd,
        "band": "r",
        "magpsf": magnitude,
        "sigmapsf": 0.1,
        "isdiffpos": True,
        "valid_alert_positive_detection": True,
        "psfFlux": flux,
        "psfFluxErr": flux_error,
    }


class LiveEpisodeSummaryTests(unittest.TestCase):
    def test_trigger_comparison_preserves_uncertainty_and_onset_scope(self):
        result = build_episode_summary(
            [
                detection(1, 100.0, 18.9),
                detection(2, 101.0, 18.8),
                detection(3, 102.0, 18.7),
                detection(4, 103.0, 18.0),
            ],
            [{"time": 99.5, "band": "r", "diffmaglim": 20.5}],
            [],
            trigger_candid="4",
            trigger_jd=103.0,
        )
        comparison = result["current_vs_previous"]
        self.assertAlmostEqual(comparison["delta_mag"], -0.7)
        self.assertAlmostEqual(comparison["delta_mag_uncertainty"], math.sqrt(0.02))
        self.assertEqual(
            result["onset_constraint"]["state"],
            "BOUNDED_BY_LAST_SAME_BAND_UPPER_LIMIT",
        )
        self.assertEqual(
            result["classification_scope"],
            "DESCRIPTIVE_FACTS_NOT_PHYSICAL_CLASSIFICATION",
        )

    def test_flux_models_are_descriptive_and_forced_data_stays_context_only(self):
        rows = [
            detection(index, 99.0 + index, 19.2 - index * 0.2, flux=3.0 + index * 2, flux_error=1.0)
            for index in range(1, 6)
        ]
        result = build_episode_summary(
            rows,
            [],
            [{"time": 103.5, "band": "r", "psfFlux": -2.0, "isdiffpos": False}],
            trigger_candid="5",
            trigger_jd=104.0,
        )
        comparison = result["temporal_model_comparison"]
        self.assertEqual(comparison["state"], "AVAILABLE")
        self.assertEqual(
            comparison["selection_policy"],
            "NO_AUTOMATIC_MODEL_SELECTION; LOWER_BIC_IS_DESCRIPTIVE_ONLY",
        )
        self.assertEqual(
            result["forced_photometry_context"]["quality_state"],
            "LIMITED_NO_VALIDATED_REFERENCE_AND_QUALITY_POLICY",
        )


if __name__ == "__main__":
    unittest.main()
