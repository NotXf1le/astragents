"""Packet-bound SSO investigation used only by the bounded Live scientist tool.

Python owns provider access, parsing, matching, display projection, and replay.
The model supplies no coordinates or epochs and receives only a verified result.
"""
from __future__ import annotations

import os
import shutil
import tempfile
import time
import zipfile
from pathlib import Path, PurePosixPath
from typing import Callable

from ..decision_binding import (
    INVESTIGATION_BINDING_VERSION, _assert_binding_files, _digest, _parse_binding, _paths,
)
from .provider import (
    CURRENT_MATCHER_VERSION,
    CURRENT_NORMALIZED_RESPONSE_VERSION,
    CURRENT_PARSER_VERSION,
    CURRENT_QUERY_STRATEGY_VERSION,
    _config,
    _contract,
    _fence,
    _http_fetch,
    build_skybot_request,
    match_sso_candidates,
)
from .artifact import (
    SsoArtifactValidationError,
    _acquire_logical_request,
    _artifact_id,
    _assert_trigger_epoch,
    _extract_zip_safe,
    _iso_datetime,
    _load_json,
    _load_public_packet,
    _logical_payload_paths,
    _media_type,
    _payload_registry,
    _query_plan,
    _query_selection,
    _replay_logical,
    _required_query_set,
    _safe_relative,
    _selection_stop_reason,
    _source_manifest_sha256,
    _trigger_has_resolved_compatible_identity,
    _trigger_identity_corroboration_for_candid,
    _validate_schema,
    _write_suppressed_status,
    _write_unqueried_status,
)
from .display import build_sso_display_overlay
from ...identifiers import canonical_candid
from ...util import canonical_json, sha256_bytes, sha256_file, utc_now, write_json


INVESTIGATION_ARTIFACT_VERSION = "sso-investigation-evidence-v1"
INVESTIGATION_SUMMARY_VERSION = "sso-investigation-summary-v1"
INVESTIGATION_KNOWLEDGE_VERSION = "sso-investigation-knowledge-boundary-v1"
INVESTIGATION_VERIFIER_VERSION = "sso-investigation-evidence-verifier-v1"


def _acquire(
    *, staging: Path, attempt_id: str, plan: dict, fetch: Callable[[dict], dict],
    cancelled: Callable[[], bool], config: dict,
) -> dict:
    contract = _contract()
    planned = plan["planned"]
    midpoint_values = [float(item["midpoint_jd"]) for item in planned]
    request_order = 1
    if planned:
        status_before_attempts, status_before = _write_suppressed_status(
            staging, staging / "status" / "before", request_order, attempt_id,
            reason="POSITIVE_ONLY_QUERY_STRATEGY", requested_epoch_count=len(midpoint_values),
        )
    else:
        status_before_attempts, status_before = _write_unqueried_status(
            staging, staging / "status" / "before", request_order, attempt_id,
        )
    request_order += 1
    searches: list[dict] = []
    records: list[dict] = []
    normalized_queries: list[dict] = []
    attempt_documents: list[dict] = []
    remaining = int(config["bounds"]["max_candidates_total"])
    selected: list[dict] = []
    epochs = list(planned[:1])
    trigger_match = False
    stop_reason = "TRIGGER_NOT_QUERYABLE" if not planned else "TRIGGER_QUERY_NOT_COMPLETE"
    position = 0
    while position < len(epochs):
        if cancelled():
            raise InterruptedError("SSO investigation acquisition cancelled")
        epoch = epochs[position]
        logical = staging / "epochs" / f"{position + 1:03d}_{epoch['candid']}"
        attempts, normalized = _acquire_logical_request(
            root=staging, logical_dir=logical, request=build_skybot_request(epoch),
            request_order=request_order, attempt_id=attempt_id, kind="cone",
            requested_epochs=midpoint_values, fetch=fetch, cancelled=cancelled,
        )
        request_order += 1
        count = len(normalized.get("candidates", []))
        if count > remaining:
            normalized = {
                "schema_version": CURRENT_NORMALIZED_RESPONSE_VERSION,
                "parse_state": "BOUND_EXCEEDED", "response_completeness": "partial",
                "row_count": 0, "candidates": [], "query_state": "INCOMPLETE",
            }
            write_json(logical / "normalized_candidates.json", normalized)
            remaining = 0
        else:
            remaining -= count
        state = str(normalized.get("query_state") or "UNAVAILABLE")
        searches.append({"candid": str(epoch["candid"]), "query_state": state, "candidates": normalized.get("candidates", [])})
        records.append({
            "request_order": attempts["request_order"], "candid": str(epoch["candid"]),
            "query_state": state, "response_completeness": normalized.get("response_completeness", "unknown"),
            "candidate_count": len(normalized.get("candidates", [])),
            "request_artifact_id": _artifact_id(staging, logical / "request.json"),
            "attempts_artifact_id": _artifact_id(staging, logical / "attempts.json"),
            "normalized_artifact_id": _artifact_id(staging, logical / "normalized_candidates.json"),
        })
        normalized_queries.append(normalized)
        attempt_documents.append(attempts)
        selected.append(epoch)
        if position == 0:
            trigger_match = _trigger_has_resolved_compatible_identity(epoch, searches[-1], config)
        stop_reason = _selection_stop_reason(plan, selected, searches, trigger_match, config)
        if stop_reason == "MORE_CONFIRMATION_REQUIRED" and len(epochs) < len(planned):
            epochs.append(planned[len(epochs)])
        position += 1
        interval = int(config["bounds"]["minimum_request_interval_milliseconds"]) / 1000.0
        deadline = time.monotonic() + interval
        while interval and position < len(epochs) and time.monotonic() < deadline:
            if cancelled():
                raise InterruptedError("SSO investigation acquisition cancelled")
            time.sleep(min(0.05, max(0.0, deadline - time.monotonic())))
    if planned:
        status_after_attempts, status_after = _write_suppressed_status(
            staging, staging / "status" / "after", request_order, attempt_id,
            reason="POSITIVE_ONLY_QUERY_STRATEGY", requested_epoch_count=len(midpoint_values),
        )
    else:
        status_after_attempts, status_after = _write_unqueried_status(
            staging, staging / "status" / "after", request_order, attempt_id,
        )
    before, after = dict(status_before), dict(status_after)
    if not status_before.get("all_requested_epochs_covered") or not status_after.get("all_requested_epochs_covered"):
        before["available"] = False
        after["available"] = False
    fence = _fence(before, after)
    stop_reason = _selection_stop_reason(plan, selected, searches, trigger_match, config)
    selection = _query_selection(plan, selected, trigger_match, stop_reason)
    required_hash = sha256_bytes(canonical_json(_required_query_set(selected)))
    matcher = match_sso_candidates(selected, searches, provider_state_fence=fence, config=config)
    matcher.update({
        "attempt_id": attempt_id, "decision_eligibility": "scientist_tool_only",
        "observer_code": contract["observer"]["code"], "queries": records,
        "skipped_epochs": plan["skipped"], "required_query_set_sha256": required_hash,
        "query_selection": selection,
    })
    _validate_schema(matcher, "sso_matcher_report.schema.json", "SSO investigation matcher report")
    return {
        "matcher": matcher, "selected": selected, "records": records,
        "normalized": normalized_queries, "attempts": attempt_documents,
        "logical_attempts": [status_before_attempts, *attempt_documents, status_after_attempts],
        "provider_fence": fence, "required_hash": required_hash, "selection": selection,
    }


def _summary(*, binding: dict, packet: dict, index: dict, plan: dict, acquisition: dict) -> dict:
    matcher = acquisition["matcher"]
    records = acquisition["records"]
    normalized = acquisition["normalized"]
    return {
        "schema_version": INVESTIGATION_SUMMARY_VERSION,
        "decision_attempt_id": binding["decision_attempt_id"],
        "base_packet_id": packet["packet_id"],
        "trigger_candid": binding["trigger_candid"],
        "decision_eligibility": "scientist_tool_only",
        "conclusion": matcher["conclusion"],
        "diagnostic_conclusion": matcher["diagnostic_conclusion"],
        "query_scope": (
            "complete" if records and all(item["query_state"] == "COMPLETE" for item in records)
            else "unavailable" if not records or all(item["query_state"] == "UNAVAILABLE" for item in records)
            else "partial"
        ),
        "catalog_domain": "skybot_known_natural_sso",
        "physical_track_completeness": "not_established",
        "provider_snapshot_guarantee": False,
        "counts": {
            "association_eligible_epochs": int(index["counts"]["eligible_epoch_count"]),
            "planned_query_epochs": len(plan["planned"]),
            "queried_epochs": len(records),
            "complete_queries": sum(item["query_state"] == "COMPLETE" for item in records),
            "empty_queries": sum(item.get("query_state") == "COMPLETE" and not item.get("candidates") for item in normalized),
            "candidates_returned": sum(len(item.get("candidates", [])) for item in normalized),
            "identities_evaluated": int(matcher.get("identities_evaluated", 0)),
        },
        "query_selection": acquisition["selection"],
        "required_query_set_sha256": acquisition["required_hash"],
        "provider_state_fence": acquisition["provider_fence"],
        "accuracy_claims_allowed": False,
        "automatic_external_action": False,
    }


def _finalize(staging: Path, output_dir: Path, manifest: dict) -> Path:
    config = _config()
    manifest["files"] = _payload_registry(staging)
    _validate_schema(manifest, "sso_investigation.schema.json", "SSO investigation manifest")
    write_json(staging / "manifest.json", manifest)
    paths = [item["path"] for item in manifest["files"]] + ["manifest.json"]
    (staging / "SHA256SUMS").write_text("".join(
        f"{sha256_file(staging.joinpath(*PurePosixPath(relative).parts))}  {relative}\n"
        for relative in sorted(paths)
    ), encoding="utf-8", newline="\n")
    files = sorted(item for item in staging.rglob("*") if item.is_file())
    if len(files) > int(config["bounds"]["max_artifact_entries"]):
        raise SsoArtifactValidationError("SSO investigation artifact entry bound exceeded")
    if sum(item.stat().st_size for item in files) > int(config["bounds"]["max_artifact_bytes"]):
        raise SsoArtifactValidationError("SSO investigation artifact byte bound exceeded")
    filename = f"sso-investigation-{manifest['base_packet_id']}-{manifest['decision_attempt_id']}.zip"
    destination = output_dir / filename
    temporary = output_dir / f".{filename}.{os.getpid()}.tmp"
    output_dir.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        raise SsoArtifactValidationError("SSO investigation artifact destination already exists")
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for item in files:
                archive.write(item, _artifact_id(staging, item))
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return destination


def build_sso_investigation(
    packet_zip: Path, binding_path: Path, output_dir: Path, *,
    fetch: Callable[[dict], dict] | None = None,
    cancelled: Callable[[], bool] | None = None,
) -> dict:
    config, contract = _config(), _contract()
    binding, binding_sha256 = _parse_binding(binding_path)
    _assert_binding_files(binding)
    attempt_id = binding["decision_attempt_id"]
    staging = output_dir.resolve() / f".sso-investigation-{binding['packet_id']}-{attempt_id}.work"
    if staging.exists():
        raise SsoArtifactValidationError("SSO investigation staging directory already exists")
    staging.mkdir(parents=True)
    public_root = Path(tempfile.mkdtemp(prefix="astragents-sso-investigation-base-"))
    started_at = utc_now()
    fetch = fetch or (lambda request: _http_fetch(request, config=config))
    cancelled = cancelled or (lambda: False)
    try:
        packet, index, packet_sha256, index_sha256 = _load_public_packet(packet_zip, public_root)
        snapshot = packet.get("snapshot") or {}
        if (
            binding["packet_id"] != packet["packet_id"]
            or binding["packet_sha256"] != packet_sha256
            or binding["trigger_candid"] != canonical_candid(snapshot.get("trigger_candid"))
        ):
            raise SsoArtifactValidationError("SSO investigation binding does not bind the packet trigger")
        _assert_trigger_epoch(index, binding["trigger_candid"], binding["trigger_jd"])
        plan = _query_plan(index, binding["trigger_candid"], config)
        if plan["strategy_version"] != CURRENT_QUERY_STRATEGY_VERSION:
            raise SsoArtifactValidationError("SSO investigation evidence requires the current trigger-first strategy")
        acquisition = _acquire(
            staging=staging, attempt_id=attempt_id, plan=plan, fetch=fetch,
            cancelled=cancelled, config=config,
        )
        completed_at = utc_now()
        knowledge = {
            "schema_version": INVESTIGATION_KNOWLEDGE_VERSION,
            "catalog_state_mode": "live_current_at_decision_query",
            "observation_evidence_cutoff_jd": float(index["observation_evidence_cutoff_jd"]),
            "decision_attempt_created_at_utc": binding["created_at_utc"],
            "query_started_at_utc": started_at, "query_completed_at_utc": completed_at,
            "provider_snapshot_guarantee": False, "ztf_time_scale": contract["ztf_time"],
        }
        _validate_schema(knowledge, "sso_investigation.schema.json", "SSO investigation knowledge boundary")
        summary = _summary(binding=binding, packet=packet, index=index, plan=plan, acquisition=acquisition)
        shutil.copyfile(binding_path.resolve(), staging / "decision_binding.json")
        write_json(staging / "knowledge_boundary.json", knowledge)
        write_json(staging / "matcher_report.json", acquisition["matcher"])
        write_json(staging / "summary.json", summary)
        _, policy_path = _paths()
        manifest = {
            "schema_version": INVESTIGATION_ARTIFACT_VERSION,
            "decision_attempt_id": attempt_id, "base_packet_id": packet["packet_id"],
            "base_packet_sha256": packet_sha256, "decision_binding_sha256": binding_sha256,
            "association_epoch_index_sha256": index_sha256,
            "provider_contract_version": contract["provider_contract_version"],
            "provider_adapter_version": config["adapter_version"],
            "parser_version": config["parser_version"], "matcher_version": config["matcher_version"],
            "uncertainty_policy_version": config["uncertainty_policy_version"],
            "threshold_policy_version": config["threshold_policy_version"],
            "matcher_policy_sha256": sha256_file(policy_path),
            "source_manifest_sha256": _source_manifest_sha256(),
            "created_at_utc": started_at, "finalized_at_utc": utc_now(), "files": [],
        }
        destination = _finalize(staging, output_dir.resolve(), manifest)
        result = {
            "schema_version": "sso-investigation-build-result-v1",
            "decision_attempt_id": attempt_id, "base_packet_id": packet["packet_id"],
            "artifact_file": destination.name, "artifact_sha256": sha256_file(destination),
            "conclusion": acquisition["matcher"]["conclusion"],
            "diagnostic_conclusion": acquisition["matcher"]["diagnostic_conclusion"],
        }
        _validate_schema(result, "sso_investigation.schema.json", "SSO investigation build result")
        return result
    finally:
        shutil.rmtree(public_root, ignore_errors=True)
        shutil.rmtree(staging, ignore_errors=True)


def _verify_registry(root: Path, files: list[str]) -> dict:
    manifest = _load_json(root / "manifest.json", "SSO investigation manifest")
    _validate_schema(manifest, "sso_investigation.schema.json", "SSO investigation manifest")
    lines = (root / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
    declared: dict[str, str] = {}
    for line in lines:
        if "  " not in line:
            raise SsoArtifactValidationError("SSO investigation checksum registry is malformed")
        digest, relative = line.split("  ", 1)
        relative = _safe_relative(relative)
        if relative in declared or not _digest(digest):
            raise SsoArtifactValidationError("SSO investigation checksum registry is invalid")
        declared[relative] = digest
    if set(declared) != set(files) - {"SHA256SUMS"}:
        raise SsoArtifactValidationError("SSO investigation checksum registry is incomplete")
    for relative, digest in declared.items():
        if sha256_file(root.joinpath(*PurePosixPath(relative).parts)) != digest:
            raise SsoArtifactValidationError(f"SSO investigation checksum mismatch: {relative}")
    registry = manifest["files"]
    if {item["path"] for item in registry} != set(files) - {"manifest.json", "SHA256SUMS"}:
        raise SsoArtifactValidationError("SSO investigation manifest registry is incomplete")
    for item in registry:
        target = root.joinpath(*PurePosixPath(item["path"]).parts)
        if item != {
            "path": item["path"], "media_type": _media_type(item["path"]),
            "bytes": target.stat().st_size, "sha256": sha256_file(target),
        }:
            raise SsoArtifactValidationError(f"SSO investigation manifest metadata mismatch: {item['path']}")
    return manifest


def verify_sso_investigation(artifact_zip: Path, packet_zip: Path, binding_path: Path) -> dict:
    config, contract = _config(), _contract()
    binding, binding_sha256 = _parse_binding(binding_path)
    _assert_binding_files(binding)
    root = Path(tempfile.mkdtemp(prefix="astragents-sso-investigation-replay-"))
    public_root = Path(tempfile.mkdtemp(prefix="astragents-sso-investigation-base-"))
    try:
        files = _extract_zip_safe(
            artifact_zip, root, max_entries=int(config["bounds"]["max_artifact_entries"]),
            max_bytes=int(config["bounds"]["max_artifact_bytes"]),
        )
        manifest = _verify_registry(root, files)
        packet, index, packet_sha256, index_sha256 = _load_public_packet(packet_zip, public_root)
        if any((
            manifest["decision_attempt_id"] != binding["decision_attempt_id"],
            manifest["base_packet_id"] != binding["packet_id"],
            manifest["base_packet_sha256"] != packet_sha256,
            manifest["decision_binding_sha256"] != binding_sha256,
            manifest["association_epoch_index_sha256"] != index_sha256,
            manifest["matcher_policy_sha256"] != binding["matcher_policy_sha256"],
            manifest["parser_version"] != CURRENT_PARSER_VERSION,
            manifest["matcher_version"] != CURRENT_MATCHER_VERSION,
        )):
            raise SsoArtifactValidationError("SSO investigation manifest binding or version differs")
        if _load_json(root / "decision_binding.json", "embedded decision binding") != binding:
            raise SsoArtifactValidationError("embedded SSO investigation binding differs")
        _assert_trigger_epoch(index, binding["trigger_candid"], binding["trigger_jd"])
        plan = _query_plan(index, binding["trigger_candid"], config)
        planned = plan["planned"]
        midpoint_values = [float(item["midpoint_jd"]) for item in planned]
        before_request, before_attempts, status_before, _ = _replay_logical(
            root, root / "status" / "before", kind="status", requested_epochs=midpoint_values,
            config=config, parser_version=CURRENT_PARSER_VERSION,
            normalized_response_schema_version=CURRENT_NORMALIZED_RESPONSE_VERSION,
        )
        expected_paths = {"decision_binding.json", "knowledge_boundary.json", "matcher_report.json", "summary.json"}
        expected_paths.update(_logical_payload_paths(root, root / "status" / "before", before_attempts, "normalized.json"))
        searches: list[dict] = []
        records: list[dict] = []
        normalized_queries: list[dict] = []
        attempt_documents: list[dict] = []
        orders = [int(before_request["request_order"])]
        remaining = int(config["bounds"]["max_candidates_total"])
        selected: list[dict] = []
        epochs = list(planned[:1])
        trigger_match = False
        stop_reason = "TRIGGER_NOT_QUERYABLE" if not planned else "TRIGGER_QUERY_NOT_COMPLETE"
        position = 0
        while position < len(epochs):
            epoch = epochs[position]
            logical = root / "epochs" / f"{position + 1:03d}_{epoch['candid']}"
            declared_request = _load_json(logical / "request.json", "SSO investigation request")
            expected_request = build_skybot_request(epoch)
            if any(declared_request.get(key) != value for key, value in expected_request.items()):
                raise SsoArtifactValidationError("SSO investigation request differs from epoch substrate")
            request, attempts, normalized, parsed = _replay_logical(
                root, logical, kind="cone", requested_epochs=midpoint_values,
                candidate_capacity=remaining, config=config, parser_version=CURRENT_PARSER_VERSION,
                normalized_response_schema_version=CURRENT_NORMALIZED_RESPONSE_VERSION,
            )
            expected_paths.update(_logical_payload_paths(root, logical, attempts, "normalized_candidates.json"))
            remaining = remaining - parsed if parsed <= remaining else 0
            orders.append(int(request["request_order"]))
            state = str(normalized.get("query_state"))
            searches.append({"candid": str(epoch["candid"]), "query_state": state, "candidates": normalized.get("candidates", [])})
            records.append({
                "request_order": attempts["request_order"], "candid": str(epoch["candid"]),
                "query_state": state, "response_completeness": normalized.get("response_completeness", "unknown"),
                "candidate_count": len(normalized.get("candidates", [])),
                "request_artifact_id": _artifact_id(root, logical / "request.json"),
                "attempts_artifact_id": _artifact_id(root, logical / "attempts.json"),
                "normalized_artifact_id": _artifact_id(root, logical / "normalized_candidates.json"),
            })
            normalized_queries.append(normalized)
            attempt_documents.append(attempts)
            selected.append(epoch)
            if position == 0:
                trigger_match = _trigger_has_resolved_compatible_identity(epoch, searches[-1], config)
            stop_reason = _selection_stop_reason(plan, selected, searches, trigger_match, config)
            if stop_reason == "MORE_CONFIRMATION_REQUIRED" and len(epochs) < len(planned):
                epochs.append(planned[len(epochs)])
            position += 1
        after_request, after_attempts, status_after, _ = _replay_logical(
            root, root / "status" / "after", kind="status", requested_epochs=midpoint_values,
            config=config, parser_version=CURRENT_PARSER_VERSION,
            normalized_response_schema_version=CURRENT_NORMALIZED_RESPONSE_VERSION,
        )
        expected_paths.update(_logical_payload_paths(root, root / "status" / "after", after_attempts, "normalized.json"))
        orders.append(int(after_request["request_order"]))
        if orders != list(range(1, len(orders) + 1)):
            raise SsoArtifactValidationError("SSO investigation request order is not contiguous")
        if {item["path"] for item in manifest["files"]} != expected_paths:
            raise SsoArtifactValidationError("SSO investigation artifact has unexpected payloads")
        before, after = dict(status_before), dict(status_after)
        if not status_before.get("all_requested_epochs_covered") or not status_after.get("all_requested_epochs_covered"):
            before["available"] = False
            after["available"] = False
        fence = _fence(before, after)
        stop_reason = _selection_stop_reason(plan, selected, searches, trigger_match, config)
        selection = _query_selection(plan, selected, trigger_match, stop_reason)
        required_hash = sha256_bytes(canonical_json(_required_query_set(selected)))
        recomputed = match_sso_candidates(selected, searches, provider_state_fence=fence, config=config)
        recomputed.update({
            "attempt_id": binding["decision_attempt_id"], "decision_eligibility": "scientist_tool_only",
            "observer_code": contract["observer"]["code"], "queries": records,
            "skipped_epochs": plan["skipped"], "required_query_set_sha256": required_hash,
            "query_selection": selection,
        })
        declared_matcher = _load_json(root / "matcher_report.json", "SSO investigation matcher report")
        if canonical_json(recomputed) != canonical_json(declared_matcher):
            raise SsoArtifactValidationError("SSO investigation matcher differs from deterministic replay")
        acquisition = {
            "matcher": recomputed, "selected": selected, "records": records,
            "normalized": normalized_queries, "attempts": attempt_documents,
            "logical_attempts": [before_attempts, *attempt_documents, after_attempts],
            "provider_fence": fence, "required_hash": required_hash, "selection": selection,
        }
        expected_summary = _summary(binding=binding, packet=packet, index=index, plan=plan, acquisition=acquisition)
        declared_summary = _load_json(root / "summary.json", "SSO investigation summary")
        if canonical_json(expected_summary) != canonical_json(declared_summary):
            raise SsoArtifactValidationError("SSO investigation summary differs from deterministic replay")
        knowledge = _load_json(root / "knowledge_boundary.json", "SSO investigation knowledge boundary")
        _validate_schema(knowledge, "sso_investigation.schema.json", "SSO investigation knowledge boundary")
        binding_created = _iso_datetime(binding["created_at_utc"])
        query_started = _iso_datetime(knowledge["query_started_at_utc"])
        query_completed = _iso_datetime(knowledge["query_completed_at_utc"])
        manifest_created = _iso_datetime(manifest["created_at_utc"])
        manifest_finalized = _iso_datetime(manifest["finalized_at_utc"])
        if (
            knowledge.get("schema_version") != INVESTIGATION_KNOWLEDGE_VERSION
            or knowledge.get("catalog_state_mode") != "live_current_at_decision_query"
            or knowledge.get("provider_snapshot_guarantee") is not False
            or knowledge.get("ztf_time_scale") != contract["ztf_time"]
            or knowledge.get("decision_attempt_created_at_utc") != binding["created_at_utc"]
            or float(knowledge.get("observation_evidence_cutoff_jd"))
            != float(index["observation_evidence_cutoff_jd"])
            or not (binding_created <= query_started <= query_completed <= manifest_finalized)
            or manifest_created != query_started
        ):
            raise SsoArtifactValidationError("SSO investigation knowledge boundary is invalid")
        result = {
            "schema_version": "sso-investigation-verification-result-v1",
            "verifier_version": INVESTIGATION_VERIFIER_VERSION, "status": "PASS",
            "decision_attempt_id": binding["decision_attempt_id"], "base_packet_id": packet["packet_id"],
            "artifact_sha256": sha256_file(artifact_zip),
            "conclusion": recomputed["conclusion"],
            "diagnostic_conclusion": recomputed["diagnostic_conclusion"],
            "trigger_identity_corroboration": _trigger_identity_corroboration_for_candid(
                root=public_root, packet=packet, trigger_candid=binding["trigger_candid"], matcher=recomputed,
            ),
            "display_overlay": build_sso_display_overlay(public_root, recomputed),
            "summary": declared_summary,
        }
        _validate_schema(result, "sso_investigation.schema.json", "SSO investigation verification result")
        return result
    finally:
        shutil.rmtree(root, ignore_errors=True)
        shutil.rmtree(public_root, ignore_errors=True)
