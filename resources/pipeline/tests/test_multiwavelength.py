from __future__ import annotations

import csv
import io
import json
import hashlib
import math
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from copy import deepcopy
from pathlib import Path
from urllib.parse import quote

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS

from astragrid_ztf.multiwavelength.investigation import (
    MultiwavelengthValidationError,
    _canonical_records,
    _config,
    _normalization_state,
    _normalize_response,
    _normalize_provider_responses,
    _not_configured_state,
    _provider_normalization_state,
    _provider_specs,
    _replay,
    _schema_validate,
    _summarize,
    _target,
    _validate_config_value,
    _validate_unavailable_state,
    _validate_response_registry_entry,
    _write_response,
    _zip_directory,
)
from astragrid_ztf.multiwavelength.providers import (
    ProviderResponse,
    allwise_request_value,
    mast_galex_request_value,
    swift_lsxps_request_value,
    selected_vlass_observations,
    vlass_datalink_request_value,
    vlass_data_request_value,
    vlass_epoch_key,
    vlass_sia_request_value,
    vlass_soda_request_value,
)
from astragrid_ztf.multiwavelength.model import (
    _csv_rows,
    availability_state,
    build_model_payload,
    chance_probability,
    iso_to_mjd,
    normalize_allwise,
    normalize_mast_galex,
    normalize_swift_lsxps,
    normalize_vlass,
    _vlass_forced_photometry,
    representative_records,
    time_state,
    validate_request,
)

REQUEST = {
    "domains": ["X_RAY"],
    "window_before_days": 1.0,
    "window_after_days": 2.0,
}
QUERY = "2026-01-02T00:00:00Z"
RETRIEVED = "2026-01-02T00:00:02Z"
TRIGGER = 61041.0  # 2026-01-01 UTC
TARGET = {
    "ra_deg": 10.0, "dec_deg": 20.0, "trigger_mjd": TRIGGER,
    "trigger_jd": TRIGGER + 2400000.5, "trigger_candid": "1",
}


def csv_bytes(rows: list[dict[str, object]]) -> bytes:
    columns = sorted({key for row in rows for key in row})
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=columns)
    writer.writeheader()
    writer.writerows(rows)
    return stream.getvalue().encode()


def vlass_fits(*, target_ra: float = 10.0, target_dec: float = 20.0,
               amplitude_jy_per_beam: float = 0.0,
               confusing_source_jy_per_beam: float = 0.0) -> bytes:
    rng = np.random.default_rng(20260813)
    size = 121
    data = rng.normal(0.0, 2.0e-4, size=(size, size))
    yy, xx = np.indices(data.shape, dtype=float)
    x0 = y0 = 60.0
    beam_major_arcsec = 3.0
    beam_minor_arcsec = 2.5
    beam = np.exp(-4.0 * math.log(2.0) * (
        ((yy - y0) / beam_major_arcsec) ** 2
        + ((xx - x0) / beam_minor_arcsec) ** 2
    ))
    data += amplitude_jy_per_beam * beam
    if confusing_source_jy_per_beam:
        confusing = np.exp(-4.0 * math.log(2.0) * (
            ((yy - y0) / beam_major_arcsec) ** 2
            + ((xx - (x0 + 10.0)) / beam_minor_arcsec) ** 2
        ))
        data += confusing_source_jy_per_beam * confusing
    wcs = WCS(naxis=2)
    wcs.wcs.crpix = [x0 + 1.0, y0 + 1.0]
    wcs.wcs.crval = [target_ra, target_dec]
    wcs.wcs.cdelt = [-1.0 / 3600.0, 1.0 / 3600.0]
    wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    header = wcs.to_header()
    header["BUNIT"] = "Jy/beam"
    header["BMAJ"] = beam_major_arcsec / 3600.0
    header["BMIN"] = beam_minor_arcsec / 3600.0
    header["BPA"] = 0.0
    stream = io.BytesIO()
    fits.PrimaryHDU(data.astype(np.float32), header=header).writeto(stream)
    return stream.getvalue()


def vlass_sia_votable(epoch_count: int = 1) -> bytes:
    namespace = "http://www.ivoa.net/xml/VOTable/v1.3"
    ET.register_namespace("", namespace)
    root = ET.Element(f"{{{namespace}}}VOTABLE", version="1.4")
    resource = ET.SubElement(root, f"{{{namespace}}}RESOURCE", type="results")
    ET.SubElement(resource, f"{{{namespace}}}INFO", name="QUERY_STATUS", value="OK")
    table = ET.SubElement(resource, f"{{{namespace}}}TABLE")
    fields = [
        "obs_publisher_did", "obs_collection", "facility_name", "obs_id",
        "dataproduct_type", "calib_level", "obs_release_date", "s_ra", "s_dec",
        "t_min", "t_max", "t_exptime", "access_url", "access_format",
    ]
    for name in fields:
        ET.SubElement(table, f"{{{namespace}}}FIELD", name=name, datatype="char", arraysize="*")
    tabledata = ET.SubElement(ET.SubElement(table, f"{{{namespace}}}DATA"), f"{{{namespace}}}TABLEDATA")
    for index in range(epoch_count):
        epoch = f"{index + 1}.1"
        observation_id = f"VLASS{epoch}.T00t00.J004000+200000"
        publisher_id = f"ivo://cadc.nrc.ca/VLASS?{observation_id}/{observation_id}.quicklook"
        values = {
            "obs_publisher_did": publisher_id,
            "obs_collection": "VLASS", "facility_name": "EVLA", "obs_id": observation_id,
            "dataproduct_type": "image", "calib_level": "2", "obs_release_date": "",
            "s_ra": "10.0", "s_dec": "20.0", "t_min": str(58000.0 + index * 500.0),
            "t_max": str(58000.01 + index * 500.0), "t_exptime": "300.0",
            "access_url": (
                "https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/caom2ops/datalink?ID="
                + quote(publisher_id, safe="")
            ),
            "access_format": "application/x-votable+xml;content=datalink",
        }
        tr = ET.SubElement(tabledata, f"{{{namespace}}}TR")
        for field in fields:
            ET.SubElement(tr, f"{{{namespace}}}TD").text = values[field]
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def vlass_datalink_votable(dataset_id: str) -> bytes:
    namespace = "http://www.ivoa.net/xml/VOTable/v1.3"
    ET.register_namespace("", namespace)
    root = ET.Element(f"{{{namespace}}}VOTABLE", version="1.4")
    resource = ET.SubElement(root, f"{{{namespace}}}RESOURCE", type="meta", ID="soda-sync")
    ET.SubElement(
        resource, f"{{{namespace}}}PARAM", name="standardID", datatype="char",
        value="ivo://ivoa.net/std/SODA#sync-1.0",
    )
    ET.SubElement(
        resource, f"{{{namespace}}}PARAM", name="accessURL", datatype="char",
        value="https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/caom2ops/sync",
    )
    group = ET.SubElement(resource, f"{{{namespace}}}GROUP", name="inputParams")
    ET.SubElement(group, f"{{{namespace}}}PARAM", name="ID", datatype="char", value=dataset_id)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


class RequestAndTimingTests(unittest.TestCase):
    def test_request_is_canonical_and_not_call_budgeted(self) -> None:
        value = validate_request(["X_RAY"], 5, 10)
        self.assertEqual(value["domains"], ["X_RAY"])
        self.assertNotIn("max_calls", value)
        with self.assertRaises(ValueError):
            validate_request(["X_RAY", "INFRARED"], 5, 10)

    def test_time_state_distinguishes_future_observation(self) -> None:
        state = time_state(
            start_mjd=61043.0, stop_mjd=61043.1, trigger_mjd=TRIGGER,
            before_days=1, after_days=3, query_mjd=61042.0,
        )
        self.assertEqual(state["observation_state"], "OBSERVATION_AFTER_QUERY_TIME")
        self.assertEqual(state["temporal_compatibility"], "WITHIN_REQUESTED_WINDOW")

    def test_partially_future_aggregate_interval_is_unavailable(self) -> None:
        state = time_state(
            start_mjd=61041.0, stop_mjd=61043.0, trigger_mjd=TRIGGER,
            before_days=2, after_days=2, query_mjd=61042.0,
        )
        self.assertEqual(state["observation_state"], "OBSERVATION_AFTER_QUERY_TIME")
        availability = availability_state(
            release_mjd=None, query_mjd=61042.0,
            observation_state=state["observation_state"],
        )
        self.assertFalse(availability["available_at_query"])

    def test_incomplete_interval_with_unknown_release_is_unavailable(self) -> None:
        for start, stop in ((61041.0, None), (None, 61041.0)):
            state = time_state(
                start_mjd=start, stop_mjd=stop, trigger_mjd=TRIGGER,
                before_days=2, after_days=2, query_mjd=61042.0,
            )
            self.assertEqual(state["observation_state"], "OBSERVATION_TIME_UNKNOWN")
            unknown = availability_state(
                release_mjd=None, query_mjd=61042.0,
                observation_state=state["observation_state"],
            )
            self.assertEqual(unknown["state"], "NOT_AVAILABLE_AT_DECISION")
            self.assertFalse(unknown["available_at_query"])
            released = availability_state(
                release_mjd=61041.5, query_mjd=61042.0,
                observation_state=state["observation_state"],
            )
            self.assertTrue(released["available_at_query"])

    def test_request_builders_bind_every_scientific_parameter(self) -> None:
        config = _config()
        swift = swift_lsxps_request_value(ra_deg=10, dec_deg=20, config=config)
        self.assertEqual(swift["json"]["RA"], 10.0)
        self.assertEqual(swift["json"]["Dec"], 20.0)
        wise = allwise_request_value(ra_deg=10, dec_deg=20, config=config)
        self.assertIn("10.000000000000,20.000000000000", wise["params"]["QUERY"])
        self.assertIn("DISTANCE(POINT(ra,dec),POINT(10.000000000000,20.000000000000))", wise["params"]["QUERY"])
        mast = mast_galex_request_value(
            ra_deg=10, dec_deg=20, config=config, cachebreaker="fixed-boundary",
        )
        self.assertEqual(json.loads(mast["form"]["request"])["cachebreaker"], "fixed-boundary")

    def test_provider_error_document_cannot_become_empty_complete_evidence(self) -> None:
        entry = {
            "provider_id": "IRSA_ALLWISE",
            "content_type": "text/xml",
            "body_file": "raw/irsa-error.xml",
            "body_sha256": "a" * 64,
            "started_at_utc": QUERY,
            "completed_at_utc": RETRIEVED,
        }
        with self.assertRaisesRegex(ValueError, "content type"):
            _normalize_response(
                entry,
                b'<INFO name="QUERY_STATUS" value="ERROR"/>',
                target=TARGET,
                request=REQUEST,
                config=_config(),
            )

    def test_target_uses_the_unique_trigger_epoch_not_packet_coordinates(self) -> None:
        packet = {
            "packet_id": "agpkt_0123456789abcdef",
            "snapshot": {
                "time_basis": "absolute_jd", "trigger_candid": "1",
                "cutoff_jd": TRIGGER + 2400000.5,
            },
            "coordinates": {"ra_deg": 99.0, "dec_deg": -50.0},
        }
        index = {"observation_evidence_cutoff_jd": TRIGGER + 2400000.5, "epochs": [{
            "candid": "1", "jd_start": TRIGGER + 2400000.5,
            "ra_deg": 10.0, "dec_deg": 20.0, "coordinate_frame": "ztf_j2000",
            "association_epoch_eligible": True, "time_state": "start_only",
            "time_source": "full_alert_candidate", "ztf_candidate_schema_version": "4.02",
        }]}
        binding = {
            "packet_id": packet["packet_id"], "packet_sha256": "a" * 64,
            "trigger_candid": "1", "trigger_jd": TRIGGER + 2400000.5,
        }
        self.assertEqual(_target(packet, index, binding, "a" * 64), TARGET)
        binding["trigger_jd"] += 0.1
        with self.assertRaises(MultiwavelengthValidationError):
            _target(packet, index, binding, "a" * 64)

    def test_target_rejects_snapshot_or_index_epoch_drift_and_candid_coercion(self) -> None:
        packet = {
            "packet_id": "agpkt_0123456789abcdef",
            "snapshot": {
                "time_basis": "absolute_jd", "trigger_candid": "1",
                "cutoff_jd": TRIGGER + 2400000.5,
            },
        }
        index = {
            "observation_evidence_cutoff_jd": TRIGGER + 2400000.5,
            "epochs": [{
                "candid": "1", "jd_start": TRIGGER + 2400000.5,
                "ra_deg": 10.0, "dec_deg": 20.0, "coordinate_frame": "ztf_j2000",
                "association_epoch_eligible": True, "time_state": "start_only",
                "time_source": "full_alert_candidate", "ztf_candidate_schema_version": "4.02",
            }],
        }
        binding = {
            "packet_id": packet["packet_id"], "packet_sha256": "a" * 64,
            "trigger_candid": "1", "trigger_jd": TRIGGER + 2400000.5,
        }
        for mutate in (
            lambda value: value["snapshot"].update(cutoff_jd=TRIGGER + 2400000.6),
            lambda value: value["snapshot"].update(trigger_candid=1),
            lambda value: value["index"].update(observation_evidence_cutoff_jd=TRIGGER + 2400000.6),
        ):
            case = {"snapshot": deepcopy(packet["snapshot"]), "index": deepcopy(index)}
            mutate(case)
            candidate_packet = {**packet, "snapshot": case["snapshot"]}
            with self.assertRaises(MultiwavelengthValidationError):
                _target(candidate_packet, case["index"], binding, "a" * 64)

    def test_release_after_query_is_unavailable(self) -> None:
        value = availability_state(
            release_mjd=61043.0, query_mjd=61042.0,
            observation_state="OBSERVED_BY_QUERY_TIME",
        )
        self.assertFalse(value["available_at_query"])
        self.assertEqual(value["state"], "NOT_YET_RELEASED_AT_QUERY")

    def test_chance_probability_is_poisson_spatial_only(self) -> None:
        value = chance_probability(2.0, 1e-3)
        self.assertAlmostEqual(value, 1 - math.exp(-math.pi * 4e-3))

    def test_provider_csv_rejects_ambiguous_or_malformed_rows(self) -> None:
        with self.assertRaises(ValueError):
            _csv_rows(b"ra,ra\n1,2\n")
        with self.assertRaises(ValueError):
            _csv_rows(b"ra,dec\n1,2,3\n")
        with self.assertRaises(ValueError):
            _csv_rows(b"ra,dec\n1,2\x00\n")
        with self.assertRaises(ValueError):
            _csv_rows(b'ra,dec\n"1,2\n')


class SwiftTests(unittest.TestCase):
    def normalize(self, payload: dict) -> tuple[list[dict], list[str]]:
        payload = {"OK": True, **payload}
        return normalize_swift_lsxps(
            json.dumps(payload).encode(), target_ra=10, target_dec=20,
            trigger_mjd=TRIGGER, request=REQUEST,
            query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/swift.json", raw_sha256="a" * 64,
        )

    def test_detection_precedes_upper_limit(self) -> None:
        records, limitations = self.normalize({"ULData": [{
            "ObsID": "0001", "StartTime": TRIGGER, "StopTime": TRIGGER + 0.01,
            "Total_IsDetected": True, "Total_Rate": 0.02,
            "Total_RatePos": 0.003, "Total_RateNeg": 0.002,
            "Total_UpperLimit": 0.05, "SourceExposure": 1000,
        }]})
        self.assertEqual(limitations, [])
        self.assertEqual(records[0]["measurement"]["state"], "DETECTION")
        self.assertEqual(records[0]["measurement"]["value"], 0.02)
        self.assertEqual(records[0]["availability"]["provider_query_started_at_utc"], QUERY)
        self.assertGreater(records[0]["availability"]["retrieval_mjd"], records[0]["availability"]["provider_query_started_mjd"])

    def test_provider_upper_limit_is_explicitly_scoped(self) -> None:
        records, _ = self.normalize({"ULData": [{
            "ObsID": "0002", "StartTime": TRIGGER - 0.2, "StopTime": TRIGGER - 0.19,
            "Total_IsDetected": False, "Total_UpperLimit": 0.01,
        }]})
        record = records[0]
        self.assertEqual(record["measurement"]["state"], "UPPER_LIMIT")
        self.assertIsNone(record["measurement"]["confidence_level"])
        self.assertEqual(record["measurement"]["confidence_sigma"], 3.0)
        self.assertIn("UPPER_LIMIT_PROVIDER_REPORTED_REPLAY_VERIFIED_NOT_INDEPENDENTLY_REDUCED", record["limitations"])
        self.assertIn("UPPER_LIMIT_CONFIDENCE_REPORTED_AS_GAUSSIAN_SIGMA_NOT_ASSIGNED_A_PROBABILITY", record["limitations"])

    def test_nearby_catalog_sources_are_positional_context_not_identity(self) -> None:
        records, _ = self.normalize({
            "DetData": [
                {"Distance": 2.5, "SourceName": "LSXPS A"},
                {"Distance": 5.0, "SourceName": "LSXPS B"},
            ],
            "ULData": [{
                "ObsID": "0003", "StartTime": TRIGGER, "StopTime": TRIGGER + 0.01,
                "Total_IsDetected": False, "Total_UpperLimit": 0.02,
            }],
        })
        association = records[0]["association"]
        self.assertEqual(association["state"], "AMBIGUOUS_ASSOCIATION")
        self.assertEqual(association["candidate_count"], 2)
        self.assertEqual(association["chance_probability"]["state"], "NOT_ESTIMATED")
        self.assertIn("LSXPS_NEARBY_CATALOG_SOURCE_IS_POSITIONAL_CONTEXT_ONLY", records[0]["limitations"])

    def test_missing_official_ok_marker_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            normalize_swift_lsxps(
                json.dumps({"ULData": []}).encode(), target_ra=10, target_dec=20,
                trigger_mjd=TRIGGER, request=REQUEST,
                query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
                raw_artifact_id="raw/swift.json", raw_sha256="a" * 64,
            )

    def test_timeout_is_neutral_limitation(self) -> None:
        records, limitations = self.normalize({"TIMEOUT": "job"})
        self.assertEqual(records, [])
        self.assertEqual(limitations, ["LSXPS_UPPER_LIMIT_JOB_TIMED_OUT"])


class WiseTests(unittest.TestCase):
    def normalize(self, rows: list[dict], max_records: int = 100) -> tuple[list[dict], list[str]]:
        return normalize_allwise(
            csv_bytes(rows), target_ra=10, target_dec=20, trigger_mjd=TRIGGER,
            request=REQUEST, query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/wise.csv", raw_sha256="b" * 64,
            search_radius_arcsec=60, match_radius_arcsec=3,
            max_records=max_records, release_mjd=56637.0,
        )

    def test_allwise_quality_controls_measurement_semantics(self) -> None:
        rows = [{
            "designation": "A", "ra": 10, "dec": 20,
            "w1mpro": 16.0, "w1sigmpro": "", "ph_qual": "A",
            "w1mjdmean": 55500,
        }]
        records, _ = self.normalize(rows)
        self.assertEqual(records[0]["measurement"]["state"], "DETECTION")
        self.assertEqual(records[0]["observation"]["temporal_compatibility"], "STATIC_CONTEXT_ONLY")
        self.assertIn("DETECTION_UNCERTAINTY_NOT_REPORTED", records[0]["limitations"])

        rows[0]["ph_qual"] = "U"
        records, _ = self.normalize(rows)
        self.assertEqual(records[0]["measurement"]["state"], "UPPER_LIMIT")
        self.assertEqual(records[0]["measurement"]["confidence_level"], 0.95)
        self.assertIn("MAGNITUDE_UPPER_LIMIT_USES_PROVIDER_NATIVE_BRIGHTNESS_SEMANTICS_NOT_A_FLUX_LIMIT", records[0]["limitations"])

        rows[0]["ph_qual"] = "Z"
        records, _ = self.normalize(rows)
        self.assertEqual(records[0]["measurement"]["state"], "DETECTION")
        self.assertIsNone(records[0]["measurement"]["confidence_level"])
        self.assertIn("ALLWISE_Z_QUALITY_PROFILE_FIT_FLUX_RETAINED_WITHOUT_A_RELIABLE_UNCERTAINTY", records[0]["limitations"])
        self.assertEqual(records[0]["association"]["chance_probability"]["state"], "NOT_ESTIMATED")

        rows[0]["ph_qual"] = "?"
        records, _ = self.normalize(rows)
        self.assertEqual(records[0]["measurement"]["state"], "COVERAGE_ONLY")
        self.assertIsNone(records[0]["measurement"]["value"])
        self.assertIn("ALLWISE_PHOTOMETRIC_QUALITY_NOT_USABLE_AS_A_MEASUREMENT", records[0]["limitations"])

    def test_multiple_positional_matches_are_ambiguous(self) -> None:
        rows = [
            {"designation": "A", "ra": 10, "dec": 20, "w1mpro": 15, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
            {"designation": "B", "ra": 10.0001, "dec": 20, "w1mpro": 16, "w1sigmpro": .2, "ph_qual": "A", "w1mjdmean": 55500},
        ]
        records, _ = self.normalize(rows)
        self.assertTrue(records)
        self.assertTrue(all(r["association"]["state"] == "AMBIGUOUS_ASSOCIATION" for r in records))

    def test_chance_uses_background_annulus_not_candidate(self) -> None:
        rows = [
            {"designation": "candidate", "ra": 10, "dec": 20, "w1mpro": 15, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
            {"designation": "background", "ra": 10.01, "dec": 20, "w1mpro": 14, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
        ]
        records, _ = self.normalize(rows)
        chance = records[0]["association"]["chance_probability"]
        self.assertEqual(chance["state"], "ESTIMATED")
        self.assertEqual(chance["local_density_sources"], 1)
        self.assertEqual(chance["method"], "POISSON_LOCAL_ANNULUS_MAGNITUDE_LIMITED_SURFACE_DENSITY")

    def test_chance_density_excludes_fainter_background_sources(self) -> None:
        rows = [
            {"designation": "candidate", "ra": 10, "dec": 20, "w1mpro": 15, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
            {"designation": "fainter", "ra": 10.01, "dec": 20, "w1mpro": 17, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
        ]
        records, _ = self.normalize(rows)
        chance = records[0]["association"]["chance_probability"]
        self.assertEqual(chance["state"], "NOT_ESTIMATED")
        self.assertEqual(chance["local_density_sources"], 0)

    def test_catalog_position_uncertainty_is_preserved(self) -> None:
        rows = [{
            "designation": "candidate", "ra": 10, "dec": 20,
            "sigra": 0.12, "sigdec": 0.18, "sigradec": -0.2,
            "w1mpro": 15, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500,
        }]
        records, _ = self.normalize(rows)
        uncertainty = records[0]["association"]["source_position_uncertainty"]
        self.assertEqual(uncertainty["state"], "CATALOG_REPORTED")
        self.assertEqual(uncertainty["sigma_ra_arcsec"], 0.12)
        self.assertEqual(uncertainty["ra_dec_correlation"], -0.2)

    def test_no_background_does_not_mean_zero_chance(self) -> None:
        rows = [{"designation": "candidate", "ra": 10, "dec": 20, "w1mpro": 15, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500}]
        records, _ = self.normalize(rows)
        chance = records[0]["association"]["chance_probability"]
        self.assertEqual(chance["state"], "NOT_ESTIMATED")
        self.assertIsNone(chance["value"])

    def test_row_bound_yields_lower_bound_not_false_precision(self) -> None:
        rows = [
            {"designation": "candidate", "ra": 10, "dec": 20, "w1mpro": 15, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
            {"designation": "background", "ra": 10.01, "dec": 20, "w1mpro": 14, "w1sigmpro": .1, "ph_qual": "A", "w1mjdmean": 55500},
        ]
        records, limitations = self.normalize(rows, max_records=2)
        self.assertEqual(records[0]["association"]["chance_probability"]["state"], "LOWER_BOUND")
        self.assertIn("ALLWISE_LOCAL_DENSITY_QUERY_REACHED_ROW_BOUND", limitations)


class GalexAndSelectionTests(unittest.TestCase):
    def test_galex_is_coverage_only_and_future_data_are_unavailable(self) -> None:
        payload = {"status": "COMPLETE", "data": [{
            "obs_collection": "GALEX", "obs_id": "g1", "t_min": 61043,
            "t_max": 61043.1, "t_exptime": 1200, "filters": "NUV",
            "dataRights": "PUBLIC", "dataRelease": 61044,
        }]}
        records, _ = normalize_mast_galex(
            json.dumps(payload).encode(), trigger_mjd=TRIGGER, request=REQUEST,
            query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/galex.json", raw_sha256="c" * 64,
        )
        record = records[0]
        self.assertEqual(record["measurement"]["state"], "COVERAGE_ONLY")
        self.assertFalse(record["availability"]["available_at_query"])
        self.assertIn("NO_SOURCE_MEASUREMENT_OR_UPPER_LIMIT", record["limitations"])

    def test_iso_release_time_is_converted_to_mjd(self) -> None:
        payload = {"status": "COMPLETE", "data": [{
            "obs_collection": "GALEX", "obs_id": "giso", "t_min": 55000,
            "t_max": 55000.1, "filters": "NUV", "dataRights": "PUBLIC",
            "dataRelease": "2013-01-28 00:00:00+00:00",
        }]}
        records, _ = normalize_mast_galex(
            json.dumps(payload).encode(), trigger_mjd=TRIGGER, request=REQUEST,
            query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/galex.json", raw_sha256="f" * 64,
        )
        self.assertIsInstance(records[0]["availability"]["release_mjd"], float)

    def test_incomplete_mast_query_is_not_used_as_evidence(self) -> None:
        records, limitations = normalize_mast_galex(
            json.dumps({"status": "EXECUTING", "data": [{"obs_collection": "GALEX"}]}).encode(),
            trigger_mjd=TRIGGER, request=REQUEST, query_started_at_utc=QUERY,
            retrieved_at_utc=RETRIEVED, raw_artifact_id="raw/galex.json", raw_sha256="d" * 64,
        )
        self.assertEqual(records, [])
        self.assertEqual(limitations, ["MAST_QUERY_NOT_COMPLETE"])

    def test_missing_galex_release_time_stays_unknown(self) -> None:
        payload = {"status": "COMPLETE", "data": [{
            "obs_collection": "GALEX", "obs_id": "g2", "t_min": 55000,
            "t_max": 55000.1, "t_exptime": 100, "filters": "FUV", "dataRights": "PUBLIC",
        }]}
        records, _ = normalize_mast_galex(
            json.dumps(payload).encode(), trigger_mjd=TRIGGER, request=REQUEST,
            query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/galex.json", raw_sha256="e" * 64, fallback_release_mjd=None,
        )
        self.assertIsNone(records[0]["availability"]["release_mjd"])
        self.assertEqual(records[0]["availability"]["state"], "PROVIDER_RETURNED_EVIDENCE_RELEASE_TIME_UNKNOWN")

    def test_missing_data_rights_are_not_assumed_public(self) -> None:
        payload = {"status": "COMPLETE", "data": [{
            "obs_collection": "GALEX", "obs_id": "g3", "t_min": 55000,
            "t_max": 55000.1, "filters": "NUV", "dataRelease": 56000,
        }]}
        records, _ = normalize_mast_galex(
            json.dumps(payload).encode(), trigger_mjd=TRIGGER, request=REQUEST,
            query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/galex.json", raw_sha256="a" * 64,
        )
        self.assertFalse(records[0]["availability"]["available_at_query"])
        self.assertIn("DATA_RIGHTS_UNKNOWN_NOT_USABLE", records[0]["limitations"])

    def test_representative_upper_limit_is_nearest_not_smallest_across_native_units(self) -> None:
        def record(record_id: str, delta: float, value: float) -> dict:
            return {
                "record_id": record_id, "domain": "X_RAY", "facility": "SWIFT",
                "availability": {"available_at_query": True},
                "observation": {"delta_t_mid_seconds": delta, "temporal_compatibility": "WITHIN_REQUESTED_WINDOW"},
                "measurement": {"state": "UPPER_LIMIT", "value": value},
            }
        ids = representative_records([record("near", 10, 100), record("far", 10000, 0.0001)])
        self.assertIn("near", ids)
        self.assertNotIn("far", ids)

    def test_model_payload_preserves_scientific_contract(self) -> None:
        investigation = {
            "packet_id": "p", "decision_attempt_id": "a", "request": REQUEST,
            "target": {}, "knowledge_boundary": {}, "records": [],
            "summary": {"provider_states": {}, "domain_counts": {}, "domain_time_summaries": {}, "representative_record_ids": [], "limitation_codes": []},
        }
        payload = build_model_payload(investigation)
        self.assertTrue(payload["scientific_contract"]["absence_of_catalog_row_is_not_an_upper_limit"])
        self.assertTrue(payload["scientific_contract"]["temporal_compatibility_is_not_physical_association"])
        self.assertEqual(payload["domain_time_summaries"], {})


class RadioVlassTests(unittest.TestCase):
    def test_forced_photometry_distinguishes_detection_blank_and_confusion(self) -> None:
        config = _config()
        detected, detected_limits = _vlass_forced_photometry(
            vlass_fits(amplitude_jy_per_beam=0.02),
            target_ra=10.0, target_dec=20.0, config=config,
        )
        self.assertIsNotNone(detected)
        self.assertEqual(detected["state"], "DETECTION")
        self.assertAlmostEqual(detected["value"], 0.02, delta=0.001)
        self.assertAlmostEqual(detected["uncertainty_lower"], 2.0e-4, delta=7.5e-5)
        self.assertEqual(detected_limits, [])

        upper_limit, blank_limits = _vlass_forced_photometry(
            vlass_fits(), target_ra=10.0, target_dec=20.0, config=config,
        )
        self.assertIsNotNone(upper_limit)
        self.assertEqual(upper_limit["state"], "UPPER_LIMIT")
        self.assertEqual(upper_limit["confidence_sigma"], 3.0)
        self.assertGreater(upper_limit["value"], 0.0)
        self.assertEqual(blank_limits, [])

        problematic, problematic_limits = _vlass_forced_photometry(
            vlass_fits(amplitude_jy_per_beam=0.01, confusing_source_jy_per_beam=0.03),
            target_ra=10.0, target_dec=20.0, config=config,
        )
        self.assertIsNone(problematic)
        self.assertIn("VLASS_CONFUSION_OR_EXTENDED_EMISSION_NEAR_TARGET", problematic_limits)

    def test_discovery_selects_at_most_four_packet_bound_epochs(self) -> None:
        selected, limitations = selected_vlass_observations(
            vlass_sia_votable(epoch_count=5), target_ra=10.0, target_dec=20.0,
            trigger_mjd=61041.0, query_started_at_utc=QUERY, config=_config(),
        )
        self.assertEqual(len(selected), 4)
        self.assertEqual(len({item["epoch_id"] for item in selected}), 4)
        self.assertIn("VLASS_EPOCHS_TRUNCATED_TO_POLICY_MAXIMUM", limitations)
        self.assertTrue(all(item["release_mjd"] is None for item in selected))

    def test_all_available_radio_epochs_are_model_visible(self) -> None:
        config = deepcopy(_config())
        request = {"domains": ["RADIO"], "window_before_days": 5000.0, "window_after_days": 5000.0}
        observations, discovery_limits = selected_vlass_observations(
            vlass_sia_votable(epoch_count=4), target_ra=10.0, target_dec=20.0,
            trigger_mjd=TRIGGER, query_started_at_utc=QUERY, config=config,
        )
        entries = []
        bodies = {}
        for observation in observations:
            request_id = f"vlass_cutout_{vlass_epoch_key(observation['publisher_id'])}"
            body_file = f"raw/{request_id}.fits"
            body = vlass_fits(amplitude_jy_per_beam=0.01)
            entries.append({
                "request_id": request_id, "body_file": body_file,
                "body_sha256": hashlib.sha256(body).hexdigest(),
                "started_at_utc": QUERY, "completed_at_utc": RETRIEVED,
            })
            bodies[body_file] = body
        records, limitations = normalize_vlass(
            observations=observations, entries=entries, bodies=bodies,
            target_ra=10.0, target_dec=20.0, trigger_mjd=TRIGGER,
            request=request, config=config, discovery_limitations=discovery_limits,
        )
        provider = {
            "provider_id": "RADIO_LOCAL_RMS", "domain": "RADIO", "state": "PARTIAL",
            "request_count": len(entries), "response_artifacts": sorted(bodies),
            "error_codes": [], "limitation_codes": limitations,
        }
        investigation = {
            "packet_id": "agpkt_0123456789abcdef",
            "decision_attempt_id": "00000000-0000-4000-8000-000000000000",
            "request": request, "target": TARGET,
            "knowledge_boundary": {"mode": "LIVE_CURRENT"},
            "records": records, "summary": _summarize(records, [provider], ["RADIO"]),
        }
        self.assertEqual(len(representative_records(records)), 4)
        visible_payload = build_model_payload(investigation)
        self.assertEqual(len(visible_payload["representative_records"]), 4)
        self.assertTrue(all(
            record["association"]["state"] == "NOT_EVALUATED"
            for record in visible_payload["representative_records"]
        ))

    def test_radio_registry_replays_offline_through_forced_photometry(self) -> None:
        config = _config()
        request = {"domains": ["RADIO"], "window_before_days": 5000.0, "window_after_days": 5000.0}
        observation_id = "VLASS1.1.T00t00.J004000+200000"
        publisher_id = f"ivo://cadc.nrc.ca/VLASS?{observation_id}/{observation_id}.quicklook"
        dataset_id = (
            "nrao:VLASS/VLASS1.1.ql.T00t00.J004000+200000.10.2048.v2."
            "I.iter1.image.pbcor.tt0.subim.fits"
        )
        subset = "[0][100:220,100:220,*,*]"
        key = vlass_epoch_key(publisher_id)
        sia_request = vlass_sia_request_value(ra_deg=10.0, dec_deg=20.0, config=config)
        datalink_request = vlass_datalink_request_value(publisher_id=publisher_id, config=config)
        soda_request = vlass_soda_request_value(
            dataset_id=dataset_id, ra_deg=10.0, dec_deg=20.0, config=config,
        )
        data_request = vlass_data_request_value(
            dataset_id=dataset_id, subset=subset, config=config,
        )
        responses = [
            ProviderResponse(
                "RADIO_LOCAL_RMS", "vlass_sia_query", sia_request, 303, "", b"",
                QUERY, QUERY, 1, (), {"location": (
                    "https://ws.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/argus/sync/abcdefgh/run"
                )},
            ),
            ProviderResponse(
                "RADIO_LOCAL_RMS", "vlass_sia_result", sia_request, 200,
                "application/x-votable+xml", vlass_sia_votable(), QUERY, QUERY, 1, (), {},
            ),
            ProviderResponse(
                "RADIO_LOCAL_RMS", f"vlass_datalink_{key}", datalink_request, 200,
                "application/x-votable+xml", vlass_datalink_votable(dataset_id),
                QUERY, QUERY, 1, (), {},
            ),
            ProviderResponse(
                "RADIO_LOCAL_RMS", f"vlass_soda_{key}", soda_request, 303, "", b"",
                QUERY, QUERY, 1, (), {"location": (
                    "https://cadc-west-01.canfar.net/raven/files/"
                    f"{dataset_id}?SUB={quote(subset, safe='')}"
                )},
            ),
            ProviderResponse(
                "RADIO_LOCAL_RMS", f"vlass_data_{key}", data_request, 303, "", b"",
                QUERY, QUERY, 1, (), {
                    "location_sha256": "a" * 64,
                    "redirect_host": "ws-cadc.canfar.net",
                    "dataset_id": dataset_id,
                    "subset": subset,
                },
            ),
            ProviderResponse(
                "RADIO_LOCAL_RMS", f"vlass_cutout_{key}", data_request, 200,
                "application/fits", vlass_fits(amplitude_jy_per_beam=0.02),
                QUERY, RETRIEVED, 1, (), {},
            ),
        ]
        binding = {
            "decision_attempt_id": "00000000-0000-4000-8000-000000000000",
            "created_at_utc": "2026-01-01T23:59:59Z",
        }
        binding_sha256 = "b" * 64
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "configuration.json").write_text(
                json.dumps(config, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8",
            )
            entries = [_write_response(root, response) for response in responses]
            bodies = {entry["body_file"]: response.body for entry, response in zip(entries, responses, strict=True)}
            records, limitations = _normalize_provider_responses(
                "RADIO_LOCAL_RMS", entries, bodies, target=TARGET, request=request, config=config,
            )
            provider = {
                "provider_id": "RADIO_LOCAL_RMS", "domain": "RADIO",
                "state": _provider_normalization_state("RADIO_LOCAL_RMS", records, limitations),
                "request_count": len(entries),
                "response_artifacts": sorted(entry["body_file"] for entry in entries),
                "error_codes": [], "limitation_codes": limitations,
            }
            investigation = {
                "schema_version": "multiwavelength-investigation-v3",
                "normalizer_version": "multiwavelength-normalizer-v3",
                "packet_id": "agpkt_0123456789abcdef",
                "decision_attempt_id": binding["decision_attempt_id"],
                "decision_binding_sha256": binding_sha256,
                "configuration_sha256": hashlib.sha256(
                    (root / "configuration.json").read_bytes()
                ).hexdigest(),
                "request": request, "target": TARGET,
                "knowledge_boundary": {
                    "mode": "LIVE_CURRENT", "base_packet_cutoff_jd": TARGET["trigger_jd"],
                    "decision_attempt_created_at_utc": binding["created_at_utc"],
                    "tool_query_started_at_utc": QUERY,
                    "tool_query_completed_at_utc": RETRIEVED,
                    "rule": "BASE_PACKET_OBSERVATION_RELEASE_QUERY_AND_RETRIEVAL_TIMES_ARE_DISTINCT",
                },
                "providers": [provider], "records": records,
                "summary": _summarize(records, [provider], ["RADIO"]),
            }
            _schema_validate(investigation)
            (root / "investigation.json").write_text(
                json.dumps(investigation, sort_keys=True, separators=(",", ":")) + "\n",
                encoding="utf-8",
            )
            registry = {
                "schema_version": "multiwavelength-provider-registry-v2",
                "responses": sorted(entries, key=lambda item: item["request_id"]),
                "provider_states": [provider],
            }
            (root / "provider_registry.json").write_text(
                json.dumps(registry, sort_keys=True, separators=(",", ":")) + "\n",
                encoding="utf-8",
            )
            replayed = _replay(
                root, packet={"packet_id": investigation["packet_id"]}, binding=binding,
                binding_sha256=binding_sha256, target=TARGET, trusted_config=config,
            )
        self.assertEqual(replayed["records"][0]["measurement"]["state"], "DETECTION")
        self.assertEqual(replayed["records"][0]["association"]["state"], "NOT_EVALUATED")


class InvestigationContractTests(unittest.TestCase):
    def test_artifact_zip_publication_is_windows_compatible(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            staging = root / "staging"
            staging.mkdir()
            (staging / "evidence.json").write_text("{}", encoding="utf-8")
            destination = root / "evidence.zip"

            _zip_directory(staging, destination)

            with zipfile.ZipFile(destination) as archive:
                self.assertEqual(archive.namelist(), ["evidence.json"])

    def test_incomplete_empty_normalization_is_indeterminate(self) -> None:
        self.assertEqual(_normalization_state(0, ["QUERY_INCOMPLETE"]), "INDETERMINATE")
        self.assertEqual(_normalization_state(0, []), "COMPLETE")
        self.assertEqual(_normalization_state(2, ["PAGING_INCOMPLETE"]), "PARTIAL")

    def test_requested_domains_remain_visible_when_no_records_exist(self) -> None:
        providers = [{
            "provider_id": "SWIFT_LSXPS", "state": "UNAVAILABLE",
            "limitation_codes": ["PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE"],
        }]
        summary = _summarize([], providers, ["X_RAY", "RADIO"])
        self.assertEqual(summary["domain_counts"]["X_RAY"]["records"], 0)
        self.assertEqual(summary["domain_counts"]["RADIO"]["upper_limits"], 0)
        self.assertEqual(summary["domain_time_summaries"]["X_RAY"]["record_count"], 0)
        self.assertIn("PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE", summary["limitation_codes"])

    def test_requested_provider_state_set_is_policy_derived(self) -> None:
        config = _config()
        specs = _provider_specs(
            {"domains": ["RADIO"], "window_before_days": 1.0, "window_after_days": 1.0},
            config,
        )
        self.assertEqual(set(specs), {"RADIO_LOCAL_RMS"})
        self.assertTrue(specs["RADIO_LOCAL_RMS"]["enabled"])
        swift_specs = _provider_specs(
            {"domains": ["X_RAY"], "window_before_days": 1.0, "window_after_days": 1.0},
            config,
        )
        unavailable = {
            "provider_id": "SWIFT_LSXPS", "domain": "X_RAY", "state": "UNAVAILABLE",
            "request_count": 1, "response_artifacts": [], "error_codes": ["PROVIDER_TIMEOUT"],
            "limitation_codes": ["PROVIDER_FAILURE_IS_NEUTRAL_NOT_A_SCIENTIFIC_NEGATIVE"],
        }
        self.assertEqual(
            _validate_unavailable_state(unavailable, "SWIFT_LSXPS", swift_specs["SWIFT_LSXPS"]),
            unavailable,
        )
        with self.assertRaises(MultiwavelengthValidationError):
            _validate_unavailable_state({**unavailable, "state": "COMPLETE"}, "SWIFT_LSXPS", swift_specs["SWIFT_LSXPS"])

    def test_duplicate_record_ids_must_be_identical(self) -> None:
        record = {"record_id": "mwrec_" + "a" * 24, "value": 1}
        self.assertEqual(len(_canonical_records([record, deepcopy(record)])), 1)
        with self.assertRaises(MultiwavelengthValidationError):
            _canonical_records([record, {**record, "value": 2}])

    def test_embedded_configuration_rejects_coerced_physical_limits(self) -> None:
        config = deepcopy(_config())
        config["artifact"]["maximum_entries"] = "128"
        with self.assertRaises(MultiwavelengthValidationError):
            _validate_config_value(config)

    def test_replay_rejects_a_self_consistent_but_untrusted_embedded_policy(self) -> None:
        trusted = _config()
        embedded = deepcopy(trusted)
        embedded["providers"]["irsa_tap"]["allwise_match_radius_arcsec"] += 1.0
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "investigation.json").write_text("{}", encoding="utf-8")
            (root / "provider_registry.json").write_text("{}", encoding="utf-8")
            (root / "configuration.json").write_text(json.dumps(embedded), encoding="utf-8")
            with self.assertRaisesRegex(MultiwavelengthValidationError, "installed policy"):
                _replay(
                    root,
                    packet={"packet_id": "agpkt_0123456789abcdef"},
                    binding={"decision_attempt_id": "00000000-0000-4000-8000-000000000000"},
                    binding_sha256="a" * 64,
                    target=TARGET,
                    trusted_config=trusted,
                )

    def test_radio_policy_requires_bounded_four_epoch_local_rms_contract(self) -> None:
        config = deepcopy(_config())
        self.assertTrue(_validate_config_value(config)["providers"]["radio"]["enabled"])
        config["providers"]["radio"]["maximum_epochs"] = 5
        with self.assertRaises(MultiwavelengthValidationError):
            _validate_config_value(config)

    def test_transport_timeout_must_fit_inside_retry_liveness(self) -> None:
        config = deepcopy(_config())
        config["transport"]["request_timeout_seconds"] = 60
        config["transport"]["retry_liveness_seconds"] = 45
        with self.assertRaises(MultiwavelengthValidationError):
            _validate_config_value(config)

    def test_normalized_record_and_zero_count_domains_validate_against_schema(self) -> None:
        records, limitations = normalize_swift_lsxps(
            json.dumps({
                "OK": True,
                "ULData": [{
                    "ObsID": "0004", "StartTime": TRIGGER, "StopTime": TRIGGER + 0.01,
                    "Total_IsDetected": False, "Total_UpperLimit": 0.02,
                    "SourceExposure": 900,
                }],
            }).encode(),
            target_ra=10, target_dec=20, trigger_mjd=TRIGGER, request=REQUEST,
            query_started_at_utc=QUERY, retrieved_at_utc=RETRIEVED,
            raw_artifact_id="raw/swift.json", raw_sha256="a" * 64,
        )
        provider = {
            "provider_id": "SWIFT_LSXPS", "domain": "X_RAY", "state": "COMPLETE",
            "request_count": 1, "response_artifacts": ["raw/swift.json"],
            "error_codes": [], "limitation_codes": limitations,
        }
        investigation = {
            "schema_version": "multiwavelength-investigation-v3",
            "normalizer_version": "multiwavelength-normalizer-v3",
            "packet_id": "agpkt_" + "a" * 16,
            "decision_attempt_id": "00000000-0000-4000-8000-000000000000",
            "decision_binding_sha256": "b" * 64,
            "configuration_sha256": "c" * 64,
            "request": REQUEST,
            "target": {
                "ra_deg": 10, "dec_deg": 20, "trigger_mjd": TRIGGER,
                "trigger_jd": TRIGGER + 2400000.5, "trigger_candid": "1",
            },
            "knowledge_boundary": {
                "mode": "LIVE_CURRENT", "base_packet_cutoff_jd": TRIGGER + 2400000.5,
                "decision_attempt_created_at_utc": QUERY,
                "tool_query_started_at_utc": QUERY, "tool_query_completed_at_utc": RETRIEVED,
                "rule": "BASE_PACKET_OBSERVATION_RELEASE_QUERY_AND_RETRIEVAL_TIMES_ARE_DISTINCT",
            },
            "providers": [provider], "records": records,
            "summary": _summarize(records, [provider], REQUEST["domains"]),
        }
        _schema_validate(investigation)
        self.assertEqual(investigation["summary"]["domain_counts"]["X_RAY"]["records"], 1)

    def test_provider_registry_metadata_is_cross_checked_against_raw_artifact(self) -> None:
        body = json.dumps({"OK": True, "ULData": []}).encode()
        metadata = {
            "schema_version": "multiwavelength-provider-response-v2",
            "provider_id": "SWIFT_LSXPS",
            "request_id": "swift_lsxps_upper_limits",
            "request": swift_lsxps_request_value(ra_deg=10, dec_deg=20, config=_config()),
            "status_code": 200, "content_type": "application/json",
            "body_file": "raw/swift.json",
            "body_sha256": hashlib.sha256(body).hexdigest(),
            "started_at_utc": QUERY, "completed_at_utc": RETRIEVED,
            "attempt_count": 1, "transient_error_codes": [],
            "response_headers": {},
        }
        entry = {**metadata, "metadata_file": "raw/swift.request.json"}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "raw").mkdir()
            (root / "raw/swift.json").write_bytes(body)
            (root / "raw/swift.request.json").write_text(json.dumps(metadata), encoding="utf-8")
            self.assertEqual(
                _validate_response_registry_entry(root, entry, _config(), TARGET)["provider_id"],
                "SWIFT_LSXPS",
            )
            (root / "raw/swift.request.json").write_text(json.dumps({**metadata, "status_code": 201}), encoding="utf-8")
            with self.assertRaises(MultiwavelengthValidationError):
                _validate_response_registry_entry(root, entry, _config(), TARGET)


            bad_request = {**metadata, "request": {**metadata["request"], "unexpected": True}}
            bad_entry = {**bad_request, "metadata_file": "raw/swift.request.json"}
            (root / "raw/swift.request.json").write_text(json.dumps(bad_request), encoding="utf-8")
            with self.assertRaises(MultiwavelengthValidationError):
                _validate_response_registry_entry(root, bad_entry, _config(), TARGET)

            tampered = deepcopy(metadata)
            tampered["request"]["json"]["RA"] = 11.0
            tampered_entry = {**tampered, "metadata_file": "raw/swift.request.json"}
            (root / "raw/swift.request.json").write_text(json.dumps(tampered), encoding="utf-8")
            with self.assertRaisesRegex(MultiwavelengthValidationError, "packet-bound target"):
                _validate_response_registry_entry(root, tampered_entry, _config(), TARGET)

    def test_mast_cachebreaker_is_canonical_and_inside_request_boundary(self) -> None:
        body = json.dumps({"status": "COMPLETE", "data": [], "fields": []}).encode()
        base_request = mast_galex_request_value(
            ra_deg=10, dec_deg=20, config=_config(), cachebreaker=QUERY,
        )
        metadata = {
            "schema_version": "multiwavelength-provider-response-v2",
            "provider_id": "MAST_CAOM", "request_id": "mast_galex_coverage",
            "request": base_request, "status_code": 200, "content_type": "application/json",
            "body_file": "raw/mast.json", "body_sha256": hashlib.sha256(body).hexdigest(),
            "started_at_utc": QUERY, "completed_at_utc": RETRIEVED,
            "attempt_count": 1, "transient_error_codes": [],
            "response_headers": {},
        }
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "raw").mkdir()
            (root / "raw/mast.json").write_bytes(body)
            for nonce, tool_started, accepted in (
                (QUERY, QUERY, True),
                ("not-a-time", QUERY, False),
                ("2026-01-01T23:59:59Z", QUERY, False),
                (RETRIEVED, QUERY, False),
            ):
                request = mast_galex_request_value(
                    ra_deg=10, dec_deg=20, config=_config(), cachebreaker=nonce,
                )
                candidate = {**metadata, "request": request}
                (root / "raw/mast.request.json").write_text(json.dumps(candidate), encoding="utf-8")
                entry = {**candidate, "metadata_file": "raw/mast.request.json"}
                if accepted:
                    _validate_response_registry_entry(
                        root, entry, _config(), TARGET,
                        tool_started_mjd=iso_to_mjd(tool_started),
                    )
                else:
                    with self.assertRaises(MultiwavelengthValidationError):
                        _validate_response_registry_entry(
                            root, entry, _config(), TARGET,
                            tool_started_mjd=iso_to_mjd(tool_started),
                        )


if __name__ == "__main__":
    unittest.main()
