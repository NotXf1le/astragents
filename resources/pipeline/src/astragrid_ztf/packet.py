from __future__ import annotations

import os
import json
import shutil
import zipfile
from pathlib import Path
from typing import Any, Callable

from .association_epochs import (
    build_association_epoch_index,
    prepare_alert_history,
    validate_alert_identity,
)
from .babamul_io import client, retry_api_call
from .catalog_knowledge import build_catalog_knowledge
from .detection_reconciliation import (
    DETECTION_EVENT_RECONCILIATION_VERSION,
    canonical_candid as _canonical_candid,
    reconcile_detection_sources,
)
from .episode import EPISODE_SUMMARY_VERSION, build_episode_summary
from .measurements import (
    DETECTION_RULE_VERSION,
    derive_alert_position_covariance,
    detection_row,
    epoch_metric_row,
    fit_astrometric_motion,
    positive_difference,
    value,
)
from .native_astrometry import (
    NATIVE_ASTROMETRY_ALGORITHM_VERSION,
    NATIVE_ASTROMETRY_POLICY_VERSION,
    NATIVE_PRODUCT_PROVIDER_VERSION,
    acquire_native_astrometry,
    load_native_astrometry_policy,
    native_astrometry_policy_sha256,
)
from .render import (
    write_annotated_preview,
    write_preview,
    write_sanitized_fits,
)
from .resources import resource_path
from .runtime_provenance import RUNTIME_PROVENANCE_VERSION, build_runtime_provenance
from .sanitize import (
    LIVE_SANITIZED_CANDIDATE_FIELDS,
    HISTORY_NORMALIZATION_VERSION,
    LEGACY_HISTORY_NORMALIZATION,
    NATIVE_HISTORY_FIELDS,
    candidate_public,
    photometry_row,
    reduced_crossmatches,
)
from .timeline import CUTOUT_SELECTION_VERSION, dedupe_photometry_rows
from .ztf_context import build_field_availability_matrix
from .util import (
    build_sha256sums,
    opaque_packet_id,
    packet_secret,
    select_evenly,
    sha256_file,
    utc_now,
    write_csv,
    write_json,
)


PACKET_BUILD_PROGRESS_VERSION = "live-packet-build-progress-v1"
PacketBuildProgressCallback = Callable[[dict[str, Any]], None]


def _report_packet_build_progress(
    callback: PacketBuildProgressCallback | None,
    *,
    stage: str,
    completed_epochs: int,
    total_epochs: int,
) -> None:
    if callback is None:
        return
    callback(
        {
            "schema_version": PACKET_BUILD_PROGRESS_VERSION,
            "stage": stage,
            "completed_epochs": completed_epochs,
            "total_epochs": total_epochs,
        }
    )


def _value(obj, name):
    if isinstance(obj, dict):
        return obj[name]
    return getattr(obj, name)


def _optional_value(obj, name, default=None):
    return value(obj, name, default)


def _policy() -> dict:
    path = resource_path("config", "quorum.json")
    return json.loads(path.read_text(encoding="utf-8"))


def _candidate(alert):
    return _value(alert, "candidate")


def _jd(alert) -> float:
    return float(_value(_candidate(alert), "jd"))


def _candid(alert) -> int:
    return int(_value(alert, "candid"))


def _zip_directory(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{destination.name}.{os.getpid()}.tmp")
    try:
        with zipfile.ZipFile(
            temporary,
            "w",
            zipfile.ZIP_DEFLATED,
            compresslevel=9,
        ) as archive:
            for path in sorted(source.rglob("*")):
                if path.is_file():
                    archive.write(path, path.relative_to(source))
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def build_packet(
    *,
    object_id: str,
    output_dir: Path,
    private_output_dir: Path | None = None,
    snapshot_jd: float | None = None,
    trigger_candid: str | None = None,
    trigger_jd_tolerance_days: float = 1e-7,
    max_cutout_epochs: int = 12,
    history_days: float = 365.0,
    include_broker_scores: bool | None = None,
    secret: str | None = None,
    decision_started_at_utc: str | None = None,
    known_history_partial_reasons: tuple[str, ...] = (),
    native_astrometry_fetch=None,
    provider_client: tuple[Callable[..., Any], ...] | None = None,
    progress: PacketBuildProgressCallback | None = None,
    history_normalization: str = HISTORY_NORMALIZATION_VERSION,
) -> dict[str, Any]:
    if history_normalization not in (HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION):
        raise ValueError("HISTORY_NORMALIZATION_INVALID")
    if max_cutout_epochs <= 0:
        raise ValueError("max_cutout_epochs must be positive")
    if history_days <= 0:
        raise ValueError("history_days must be positive")
    if trigger_jd_tolerance_days < 0:
        raise ValueError("trigger_jd_tolerance_days must be non-negative")
    if include_broker_scores is None:
        include_broker_scores = True
    packet_created_at_utc = decision_started_at_utc or utc_now()

    secret_value = packet_secret(secret)

    policy = _policy()
    native_astrometry_policy = load_native_astrometry_policy()
    detection_rule = policy.get("detection_rule", {})
    if detection_rule.get("version") != DETECTION_RULE_VERSION:
        raise RuntimeError("Configured detection rule version does not match the implementation")

    provider = provider_client or client()
    if len(provider) != 5:
        raise ValueError("provider_client must contain the five pinned provider operations")
    get_alerts, _get_cross_matches, get_cutouts, get_object, _ = provider
    full = retry_api_call(lambda: get_object("ZTF", object_id))
    validate_alert_identity(full, requested_object_id=object_id)
    returned_alerts = retry_api_call(
        lambda: list(get_alerts("ZTF", object_id=object_id))
    )
    alerts, history_summary = prepare_alert_history(
        returned_alerts,
        fallback_alert=full,
        requested_object_id=object_id,
    )
    unique = {str(_candid(alert)): alert for alert in alerts}

    trigger_alert = None
    if trigger_candid is not None:
        trigger_candid = _canonical_candid(trigger_candid)
        trigger_alert = unique.get(trigger_candid)
        if trigger_alert is None:
            raise RuntimeError("TRIGGER_CANDID_NOT_FOUND")
        trigger_jd = _jd(trigger_alert)
        if snapshot_jd is None:
            snapshot_jd = trigger_jd
        if abs(trigger_jd - float(snapshot_jd)) > trigger_jd_tolerance_days:
            raise RuntimeError("TRIGGER_JD_MISMATCH")

    if snapshot_jd is None:
        snapshot_jd = max(_jd(alert) for alert in alerts)

    visible_alerts = [
        alert
        for alert in alerts
        if _jd(alert) <= snapshot_jd + 1e-9
    ]
    if not visible_alerts:
        raise RuntimeError("No positive alert exists before snapshot_jd")

    if trigger_alert is None:
        trigger_alert = visible_alerts[-1]
        trigger_candid = str(_candid(trigger_alert))

    earlier = [alert for alert in visible_alerts if _candid(alert) != _candid(trigger_alert)]
    chosen_alerts = (
        select_evenly(earlier, max_cutout_epochs - 1)
        if earlier and max_cutout_epochs > 1
        else []
    )
    chosen_alerts = sorted(
        [*chosen_alerts, trigger_alert],
        key=lambda alert: (_jd(alert), _candid(alert)),
    )
    cutout_roles: dict[str, list[str]] = {
        str(_candid(alert)): ["TIMELINE_SAMPLE"]
        for alert in chosen_alerts
    }
    if chosen_alerts:
        cutout_roles[str(_candid(chosen_alerts[0]))].append("EARLIEST_SELECTED")
    cutout_roles[str(_candid(trigger_alert))].append("TRIGGER")
    packet_id = opaque_packet_id(
        secret_value,
        object_id,
        snapshot_jd,
        trigger_candid,
    )

    output_dir.mkdir(parents=True, exist_ok=True)
    private_output_dir = private_output_dir or (output_dir / "_private")
    private_output_dir.mkdir(parents=True, exist_ok=True)

    work = output_dir / f".{packet_id}.work"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir()

    try:
        first_candidate = _candidate(visible_alerts[0])
        first_ra = _optional_value(first_candidate, "ra")
        first_dec = _optional_value(first_candidate, "dec")
        first_ra = float(first_ra) if first_ra is not None else None
        first_dec = float(first_dec) if first_dec is not None else None
        epoch_private = []
        epoch_metrics = []
        total_epochs = len(chosen_alerts)
        for index, alert in enumerate(chosen_alerts, start=1):
            _report_packet_build_progress(
                progress,
                stage="acquiring_epoch",
                completed_epochs=index - 1,
                total_epochs=total_epochs,
            )
            candid = _candid(alert)
            folder = work / "observations" / f"epoch_{index:03d}"
            folder.mkdir(parents=True)

            cutouts = retry_api_call(
                lambda: get_cutouts("ZTF", candid)
            )
            source_meta = {}
            difference_metrics = {}

            for plane, blob in [
                ("science", _value(cutouts, "cutoutScience")),
                ("template", _value(cutouts, "cutoutTemplate")),
                ("difference", _value(cutouts, "cutoutDifference")),
            ]:
                fits_path = folder / f"{plane}.fits"
                source_meta[plane] = write_sanitized_fits(
                    blob,
                    fits_path,
                    epoch=index,
                    plane=plane,
                    preserve_celestial_wcs=True,
                )
                write_preview(
                    fits_path,
                    folder / f"{plane}.png",
                    difference=plane == "difference",
                )
                if plane == "difference":
                    difference_metrics = source_meta[plane]
                    write_annotated_preview(
                        fits_path,
                        folder / "difference_annotated.png",
                        difference=True,
                    )

            quality_row = detection_row(
                _candidate(alert),
                candid=candid,
                rule=detection_rule,
            )
            native_astrometry = acquire_native_astrometry(
                _candidate(alert),
                epoch_id=f"epoch_{index:03d}",
                candid=str(candid),
                folder=folder,
                eligible=bool(quality_row["valid_alert_positive_detection"]),
                fetch=native_astrometry_fetch,
                policy=native_astrometry_policy,
            )
            position_measurement = (
                native_astrometry.get("measurement")
                if isinstance(native_astrometry, dict)
                else None
            )
            if (
                not isinstance(position_measurement, dict)
                and quality_row["valid_alert_positive_detection"]
            ):
                position_measurement = derive_alert_position_covariance(
                    _candidate(alert)
                )
            metric = epoch_metric_row(
                alert,
                epoch_id=f"epoch_{index:03d}",
                first_ra_deg=first_ra,
                first_dec_deg=first_dec,
                render_metrics=difference_metrics,
                position_measurement=position_measurement,
            )
            metric["quality_rule_version"] = quality_row["quality_rule_version"]
            metric["valid_alert_positive_detection"] = quality_row[
                "valid_alert_positive_detection"
            ]
            metric["quality_rejection_reasons"] = quality_row[
                "quality_rejection_reasons"
            ]
            metric["candid"] = str(candid)
            epoch_metrics.append(metric)
            alert_public = {
                "epoch_id": f"epoch_{index:03d}",
                "candid": _canonical_candid(candid),
                "selection_roles": cutout_roles.get(str(candid), []),
                "candidate": candidate_public(
                    _candidate(alert),
                    include_broker_scores=include_broker_scores,
                ),
            }
            write_json(folder / "alert.json", alert_public)
            epoch_private.append(
                {
                    "epoch_id": f"epoch_{index:03d}",
                    "candid": _canonical_candid(candid),
                    "jd": _jd(alert),
                    "source_cutouts": source_meta,
                }
            )
            _report_packet_build_progress(
                progress,
                stage="epoch_completed",
                completed_epochs=index,
                total_epochs=total_epochs,
            )

        _report_packet_build_progress(
            progress,
            stage="finalizing_packet",
            completed_epochs=total_epochs,
            total_epochs=total_epochs,
        )

        lower_jd = snapshot_jd - history_days
        candidate_points = list(_optional_value(full, "prv_candidates", None) or [])
        current_candidate = _candidate(full)

        nondetection_points = list(
            _optional_value(full, "prv_nondetections", None) or []
        )
        forced_points = list(_optional_value(full, "fp_hists", None) or [])

        def eligible(point):
            jd = float(_value(point, "jd"))
            return lower_jd <= jd <= snapshot_jd + 1e-9

        detection_source_records = [
            (
                "get_alerts",
                _candidate(alert),
                _optional_value(
                    alert,
                    "candid",
                    _optional_value(_candidate(alert), "candid"),
                ),
            )
            for alert in returned_alerts
            if eligible(_candidate(alert))
        ]
        current_candid = _optional_value(
            full,
            "candid",
            _optional_value(current_candidate, "candid"),
        )
        if eligible(current_candidate):
            detection_source_records.append(
                ("get_object_current", current_candidate, current_candid)
            )
        detection_source_records.extend(
            (
                "prv_candidate",
                point,
                _optional_value(point, "candid"),
            )
            for point in candidate_points
            if eligible(point)
        )
        detection_records, detection_source_ledger = reconcile_detection_sources(
            detection_source_records
        )
        detection_rows = []
        for point, candid, canonical_event_id in detection_records:
            row = detection_row(
                point,
                candid=candid,
                rule=detection_rule,
            )
            row["canonical_event_id"] = canonical_event_id
            row["candid"] = candid
            detection_rows.append(row)
        nondetection_rows = [
            photometry_row(point, history_normalization=history_normalization)
            for point in nondetection_points
            if eligible(point)
        ]
        forced_rows = [
            photometry_row(point, source="forced", history_normalization=history_normalization)
            for point in forced_points
            if eligible(point)
        ]

        nondetection_rows = dedupe_photometry_rows(nondetection_rows)
        forced_rows = dedupe_photometry_rows(forced_rows)

        detection_fieldnames = [
            "canonical_event_id",
            "time",
            "jd",
            "band",
            "candid",
            "pid",
            "field",
            "rcid",
            "magpsf",
            "sigmapsf",
            "diffmaglim",
            "isdiffpos",
            "psfFlux",
            "psfFluxErr",
            "snr_psf",
            "nbad",
            "nneg",
            "mindtoedge_px",
            "drb",
            "drb_version",
            "quality_rule_version",
            "valid_alert_positive_detection",
            "quality_rejection_reasons",
        ]
        photometry_fieldnames = [
            "time",
            "band",
            "magpsf",
            "sigmapsf",
            "diffmaglim",
            "isdiffpos",
            "psfFlux",
            "psfFluxErr",
            "snr",
            "field",
            "ccdid",
            "qid",
            "pid",
            "rfid",
            "programid",
            "procstatus",
            "infobitssci",
            "sciinpseeing",
            "scisigpix",
            "zpdiff",
            "zpmaginpsci",
        ]
        if history_normalization == HISTORY_NORMALIZATION_VERSION:
            photometry_fieldnames.extend(NATIVE_HISTORY_FIELDS)
        write_csv(
            work / "timeline" / "detections.csv",
            detection_rows,
            detection_fieldnames,
        )
        write_csv(
            work / "timeline" / "nondetections.csv",
            nondetection_rows,
            photometry_fieldnames,
        )
        write_csv(
            work / "timeline" / "forced_photometry.csv",
            forced_rows,
            photometry_fieldnames,
        )
        write_json(
            work / "verification" / "detection_source_ledger.json",
            detection_source_ledger,
        )
        write_json(
            work / "timeline" / "cutout_selection.json",
            {
                "schema_version": CUTOUT_SELECTION_VERSION,
                "policy": "EVENLY_SPACED_WITH_TRIGGER_PINNED",
                "roles_by_candid": cutout_roles,
                "selected_candids": [
                    str(_candid(alert)) for alert in chosen_alerts
                ],
            },
        )
        write_json(
            work / "timeline" / "episode_summary.json",
            build_episode_summary(
                detection_rows,
                nondetection_rows,
                forced_rows,
                trigger_candid=trigger_candid,
                trigger_jd=snapshot_jd,
            ),
        )

        motion_fit = fit_astrometric_motion(
            epoch_metrics,
            default_uncertainty_arcsec=float(
                policy.get("motion_policy", {}).get(
                    "default_position_uncertainty_arcsec", 0.5
                )
            ),
            minimum_motion_arcsec_per_day=float(
                policy.get("motion_policy", {}).get(
                    "minimum_motion_arcsec_per_day", 0.3
                )
            ),
            minimum_delta_bic=float(
                policy.get("motion_policy", {}).get(
                    "minimum_delta_bic", 6.0
                )
            ),
            enforce_epoch_eligibility=True,
        )
        public_epoch_metrics = [dict(row) for row in epoch_metrics]
        metric_fields = list(public_epoch_metrics[0]) if public_epoch_metrics else []
        write_json(
            work / "timeline" / "epoch_metrics.json",
            {
                "schema_version": "1.0",
                "time_basis": "absolute_jd",
                "null_policy": "unavailable or deliberately blinded values are explicit JSON null",
                "fields": metric_fields,
                "epochs": public_epoch_metrics,
            },
        )
        write_csv(
            work / "timeline" / "epoch_metrics.csv",
            [
                {key: ("null" if value is None else value) for key, value in row.items()}
                for row in public_epoch_metrics
            ],
            metric_fields,
        )
        write_json(work / "timeline" / "motion_fit.json", motion_fit)

        if history_summary is None:
            raise RuntimeError("Live alert history summary is unavailable")
        association_epoch_index = build_association_epoch_index(
            alerts,
            requested_object_id=object_id,
            cutoff_jd=snapshot_jd,
            detection_rule=detection_rule,
            source_summary=history_summary,
            cutout_selected_candids=(str(_candid(alert)) for alert in chosen_alerts),
            known_partial_reasons=known_history_partial_reasons,
            position_evidence_by_candid={
                str(row["candid"]): {
                    field: row.get(field)
                    for field in (
                        "position_uncertainty_arcsec",
                        "position_uncertainty_origin",
                        "position_uncertainty_provenance",
                        "position_sigma_ra_cosdec_arcsec",
                        "position_sigma_dec_arcsec",
                        "position_correlation",
                        "position_covariance_arcsec2",
                    )
                }
                for row in epoch_metrics
                if row.get("candid") is not None
            },
        )
        field_availability = build_field_availability_matrix(
            visible_alerts,
            sanitized_candidate_fields=LIVE_SANITIZED_CANDIDATE_FIELDS,
        )
        catalog_knowledge = build_catalog_knowledge(
            observation_evidence_cutoff_jd=snapshot_jd,
            decision_started_at_utc=packet_created_at_utc,
        )
        write_json(
            work / "timeline" / "association_epoch_index.json",
            association_epoch_index,
        )
        write_json(
            work / "context" / "embedded_field_availability.json",
            field_availability,
        )
        write_json(
            work / "context" / "catalog_snapshot.json",
            reduced_crossmatches(),
        )

        write_json(
            work / "context" / "broker_context.json",
            {
                "available": False,
                "reason_code": "CURRENT_BROKER_CONTEXT_EXCLUDED_NOT_AS_OF_TRIGGER",
            },
        )

        coordinates = {
            "ra_deg": first_ra,
            "dec_deg": first_dec,
        }

        valid_positive_rows = [
            row
            for row in detection_rows
            if row["valid_alert_positive_detection"]
        ]
        negative_rows = [
            row
            for row in detection_rows
            if positive_difference(row.get("isdiffpos")) is False
        ]
        # In historical replay, get_object() may describe a later alert than the
        # cutoff. Keep ndethist tied to the latest visible alert so it cannot
        # leak post-snapshot broker state.
        snapshot_candidate = _candidate(trigger_alert or visible_alerts[-1])
        ndethist = _optional_value(snapshot_candidate, "ndethist")
        ndethist = int(ndethist) if ndethist is not None else 0

        packet = {
            "schema_version": "2.2",
            "packet_id": packet_id,
            "survey": "ZTF",
            "mode": "live",
            "created_at_utc": packet_created_at_utc,
            "snapshot": {
                "time_basis": "absolute_jd",
                "cutoff": snapshot_jd,
                "cutoff_jd": snapshot_jd,
                "trigger_candid": trigger_candid,
                "trigger_jd_tolerance_days": trigger_jd_tolerance_days,
            },
            "coordinates": coordinates,
            **({"catalog_knowledge": catalog_knowledge} if catalog_knowledge else {}),
            "counts": {
                "alert_positive_detections": len(valid_positive_rows),
                "alert_negative_detections": len(negative_rows),
                "upper_limits": len(nondetection_rows),
                "forced_photometry_measurements": len(forced_rows),
                "ndethist": ndethist,
                "cutout_epochs": len(chosen_alerts),
                "distinct_nights": len(
                    {
                        int(float(row["jd"]) + 0.5)
                        for row in valid_positive_rows
                        if row.get("jd") is not None
                    }
                ),
            },
            "policy": {
                "quality_rule_version": DETECTION_RULE_VERSION,
                "detection_event_reconciliation_version": DETECTION_EVENT_RECONCILIATION_VERSION,
                "motion_model_version": motion_fit["model_version"],
                "motion_eligibility_rule_version": motion_fit["eligibility_rule_version"],
                "position_uncertainty_policy_version": motion_fit["uncertainty_policy_version"],
                "native_astrometry_algorithm_version": NATIVE_ASTROMETRY_ALGORITHM_VERSION,
                "native_astrometry_policy_version": NATIVE_ASTROMETRY_POLICY_VERSION,
                "native_astrometry_policy_sha256": native_astrometry_policy_sha256(native_astrometry_policy),
                "native_astrometry_provider_version": NATIVE_PRODUCT_PROVIDER_VERSION,
                "association_epoch_index_version": association_epoch_index["schema_version"],
                "embedded_field_matrix_version": field_availability["schema_version"],
                "episode_summary_version": EPISODE_SUMMARY_VERSION,
                "runtime_provenance_version": RUNTIME_PROVENANCE_VERSION,
                "cutout_selection_policy": "EVENLY_SPACED_WITH_TRIGGER_PINNED",
                "scientist_evidence_contract_version": "live-scientist-evidence-v1",
                "broker_scores_included": include_broker_scores,
                "internet_allowed": True,
                "max_cutout_epochs": max_cutout_epochs,
                "timeline_history_days": history_days,
                "catalog_snapshot_is_historical": False,
                **({"history_normalization": history_normalization} if history_normalization == HISTORY_NORMALIZATION_VERSION else {}),
            },
            "files": [],
        }

        write_json(
            work / "integrity" / "runtime_provenance.json",
            build_runtime_provenance(),
        )

        packet["files"] = sorted(
            path.relative_to(work).as_posix()
            for path in work.rglob("*")
            if path.is_file()
            and path.name not in {"packet.json", "SHA256SUMS"}
        )
        write_json(work / "packet.json", packet)
        (work / "SHA256SUMS").write_text(
            build_sha256sums(work),
            encoding="utf-8",
        )

        public_zip = output_dir / f"{packet_id}.zip"
        _zip_directory(work, public_zip)

        private = {
            "schema_version": "1.1",
            "packet_id": packet_id,
            "ztf_object_id": object_id,
            "snapshot_jd": snapshot_jd,
            "trigger_candid": trigger_candid,
            "secret_was_generated": (
                secret is None
                and not os.environ.get("ASTRAGRID_PACKET_SECRET")
            ),
            "source_epochs": epoch_private,
            "public_zip_sha256": sha256_file(public_zip),
        }
        private_path = (
            private_output_dir
            / f"{packet_id}.private_mapping.json"
        )
        write_json(private_path, private)

        return {
            "packet_id": packet_id,
            "public_zip": str(public_zip),
            "private_mapping": str(private_path),
            "counts": packet["counts"],
            "snapshot_jd": snapshot_jd,
            "trigger_candid": trigger_candid,
        }
    finally:
        if work.exists():
            shutil.rmtree(work)
