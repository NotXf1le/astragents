from __future__ import annotations

import hashlib
import json
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

import jsonschema

from .live.sso.investigation import verify_sso_investigation
from .live.sso.provider import (
    CURRENT_MATCHER_VERSION,
    CURRENT_PARSER_VERSION,
    CURRENT_QUERY_STRATEGY_VERSION,
)
from .release import verify_packet
from .resources import pipeline_root as installed_pipeline_root
from .verifier import verify_science_packet


PROTOCOL_SCHEMA_VERSION = "astragents-protocol-manifest-v2"
ANALYSIS_PROTOCOL_VERSION = "cloud-analysis-protocol-v3"
WINDOWS_DEVICE_NAMES = {
    "aux", "con", "nul", "prn",
    *(f"com{index}" for index in range(1, 10)),
    *(f"lpt{index}" for index in range(1, 10)),
}


def pipeline_root() -> Path:
    return installed_pipeline_root()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _load_json(path: Path, label: str) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RuntimeError(f"{label} is unavailable or invalid") from error
    if not isinstance(value, dict):
        raise RuntimeError(f"{label} must be a JSON object")
    return value


def _validate(value: dict, schema_name: str, label: str, root: Path) -> None:
    schema = _load_json(root / "schemas" / schema_name, f"{label} schema")
    try:
        jsonschema.Draft202012Validator(schema).validate(value)
    except jsonschema.ValidationError as error:
        raise RuntimeError(f"{label} failed schema validation: {error.message}") from error


def load_protocol_manifest(root: Path | None = None) -> dict:
    root = (root or pipeline_root()).resolve()
    manifest = _load_json(root / "config" / "protocol_manifest.json", "protocol manifest")
    _validate(manifest, "protocol_manifest.schema.json", "protocol manifest", root)

    expected_hashes = {
        ("live_filter", "sha256"): root / "config" / "live_filter.json",
        ("packet", "schema_sha256"): root / "schemas" / "packet.schema.json",
        ("sso", "provider_contract_sha256"): root / "config" / "sso_provider_contract.json",
        ("sso", "matcher_policy_sha256"): root / "config" / "sso_matcher.json",
        ("scientist", "policy_sha256"): root / "config" / "live_scientist.json",
        ("scientist", "prompt_sha256"): root / "prompts" / "live_scientist.md",
        ("scientist", "decision_schema_sha256"): root / "schemas" / "live_scientist_decision.schema.json",
        ("scientist", "report_schema_sha256"): root / "schemas" / "live_scientist_report.schema.json",
        ("scientist", "outcome_schema_sha256"): root / "schemas" / "live_scientist_outcome.schema.json",
        ("scientist", "completion_schema_sha256"): root / "schemas" / "live_scientist_completion.schema.json",
    }
    for keys, path in expected_hashes.items():
        declared = manifest[keys[0]][keys[1]]
        actual = sha256_file(path)
        if declared != actual:
            raise RuntimeError(f"protocol manifest hash mismatch: {path.relative_to(root).as_posix()}")

    if (
        manifest["schema_version"] != PROTOCOL_SCHEMA_VERSION
        or manifest["analysis_protocol_version"] != ANALYSIS_PROTOCOL_VERSION
        or manifest["sso"]["parser_version"] != CURRENT_PARSER_VERSION
        or manifest["sso"]["matcher_version"] != CURRENT_MATCHER_VERSION
        or manifest["sso"]["query_strategy_version"] != CURRENT_QUERY_STRATEGY_VERSION
    ):
        raise RuntimeError("protocol manifest does not match the installed scientific implementation")
    return manifest


def _safe_archive_relative(name: str, label: str) -> PurePosixPath:
    normalized = name.replace("\\", "/")
    without_trailing_slash = normalized.rstrip("/")
    relative = PurePosixPath(without_trailing_slash)
    canonical = relative.as_posix()
    expected = f"{canonical}/" if normalized.endswith("/") else canonical
    if (
        not without_trailing_slash
        or normalized.startswith("/")
        or relative.is_absolute()
        or normalized != expected
        or any(part in {"", ".", ".."} for part in relative.parts)
        or any(
            part.endswith((" ", "."))
            or any(ord(character) < 32 or ord(character) == 127 for character in part)
            or any(character in '<>:"|?*' for character in part)
            or part.split(".", 1)[0].casefold() in WINDOWS_DEVICE_NAMES
            for part in relative.parts
        )
    ):
        raise RuntimeError(f"{label} contains an unsafe path")
    return relative


def _safe_extract_packet(packet_zip: Path, destination: Path) -> None:
    with zipfile.ZipFile(packet_zip) as archive:
        members = archive.infolist()
        if len(members) > 1000:
            raise RuntimeError("packet archive contains too many entries")
        total = 0
        names: set[str] = set()
        portable_names: set[str] = set()
        for member in members:
            relative = _safe_archive_relative(member.filename, "packet archive")
            normalized = relative.as_posix()
            portable = normalized.casefold()
            if normalized in names or portable in portable_names:
                raise RuntimeError("packet archive contains duplicate or non-portable paths")
            names.add(normalized)
            portable_names.add(portable)
            if member.is_dir():
                continue
            if member.file_size > 16 * 1024 * 1024:
                raise RuntimeError("packet archive entry exceeds the size limit")
            total += member.file_size
            if total > 64 * 1024 * 1024:
                raise RuntimeError("packet archive exceeds the size limit")
            target = destination.joinpath(*relative.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, target.open("wb") as output:
                while chunk := source.read(1024 * 1024):
                    output.write(chunk)


def packet_content_sha256(packet_zip: Path) -> str:
    with tempfile.TemporaryDirectory(prefix="astragents-packet-content-") as temporary:
        root = Path(temporary)
        _safe_extract_packet(packet_zip.resolve(), root)
        verification = verify_packet(root)
        if not verification["valid"]:
            raise RuntimeError(f"packet integrity verification failed: {verification['errors']}")
        registry = root / "SHA256SUMS"
        return hashlib.sha256(registry.read_bytes()).hexdigest()


def _read_unique_archive_members(
    archive_path: Path,
    expected_names: set[str],
    maximum_member_bytes: int = 1024 * 1024,
) -> dict[str, bytes]:
    selected: dict[str, bytes] = {}
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        if len(members) > 1000:
            raise RuntimeError("Cloud evidence archive contains too many entries")
        portable_names: set[str] = set()
        for member in members:
            relative = _safe_archive_relative(member.filename, "Cloud evidence archive")
            normalized = relative.as_posix()
            portable_name = normalized.casefold()
            if portable_name in portable_names:
                raise RuntimeError("Cloud evidence archive contains duplicate or non-portable paths")
            portable_names.add(portable_name)
            if normalized not in expected_names:
                continue
            if member.is_dir() or member.file_size > maximum_member_bytes:
                raise RuntimeError(f"Cloud evidence archive member is unavailable: {normalized}")
            payload = archive.read(member)
            if len(payload) != member.file_size:
                raise RuntimeError(f"Cloud evidence archive member is truncated: {normalized}")
            selected[normalized] = payload
    if set(selected) != expected_names:
        raise RuntimeError("Cloud SSO evidence is missing its replay binding or summary")
    return selected


def verify_cloud_bundle(
    bundle_manifest_path: Path,
    artifact_paths: dict[str, Path],
    root: Path | None = None,
) -> dict:
    root = (root or pipeline_root()).resolve()
    bundle = _load_json(bundle_manifest_path.resolve(), "Cloud scientific bundle")
    _validate(bundle, "cloud_bundle.schema.json", "Cloud scientific bundle", root)
    expected_kinds = {item["kind"] for item in bundle["artifacts"]}
    if set(artifact_paths) != expected_kinds:
        raise RuntimeError("Cloud bundle artifact set is incomplete")

    declared_by_kind = {item["kind"]: item for item in bundle["artifacts"]}
    if len(declared_by_kind) != len(bundle["artifacts"]):
        raise RuntimeError("Cloud bundle contains duplicate artifact kinds")
    for kind, path in artifact_paths.items():
        resolved = path.resolve()
        declared = declared_by_kind[kind]
        if not resolved.is_file():
            raise RuntimeError(f"Cloud bundle artifact is missing: {kind}")
        if resolved.stat().st_size != declared["byte_length"] or sha256_file(resolved) != declared["sha256"]:
            raise RuntimeError(f"Cloud bundle artifact hash or length mismatch: {kind}")

    local_protocol = load_protocol_manifest(root)
    bundled_protocol = _load_json(artifact_paths["PROTOCOL_MANIFEST"], "bundled protocol manifest")
    if bundled_protocol != local_protocol:
        raise RuntimeError("Cloud bundle protocol differs from the installed protocol")
    if bundle["protocol_version"] != local_protocol["analysis_protocol_version"]:
        raise RuntimeError("Cloud bundle protocol version mismatch")
    with tempfile.TemporaryDirectory(prefix="astragents-cloud-bundle-") as temporary:
        work = Path(temporary)
        packet_root = work / "packet"
        _safe_extract_packet(artifact_paths["PACKET_ARCHIVE"], packet_root)
        packet_verification = verify_packet(packet_root)
        if not packet_verification["valid"]:
            raise RuntimeError("Cloud bundle packet integrity verification failed")
        packet_manifest = (packet_root / "SHA256SUMS").read_bytes()
        if packet_manifest != artifact_paths["PACKET_MANIFEST"].read_bytes():
            raise RuntimeError("Cloud bundle packet manifest differs from the packet archive")
        content_hash = hashlib.sha256(packet_manifest).hexdigest()
        if content_hash != bundle["packet_content_sha256"]:
            raise RuntimeError("Cloud bundle packet-content hash mismatch")

        scientific_summary = _load_json(artifact_paths["SSO_SUMMARY"], "Cloud scientific summary")
        _validate(scientific_summary, "cloud_scientific_summary.schema.json", "Cloud scientific summary", root)
        declared_verification = scientific_summary["deterministic_verification"]
        _validate(declared_verification, "verification_report.schema.json", "deterministic verification", root)
        recomputed_verification = verify_science_packet(
            packet_root,
            _load_json(root / "config" / "quorum.json", "quorum policy"),
        )
        if json.dumps(declared_verification, sort_keys=True, separators=(",", ":")) != json.dumps(
            recomputed_verification, sort_keys=True, separators=(",", ":"),
        ):
            raise RuntimeError("Cloud bundle deterministic verification differs from local replay")
        if (
            scientific_summary["packet_id"] != bundle["packet_id"]
            or scientific_summary["packet_content_sha256"] != bundle["packet_content_sha256"]
            or declared_verification.get("packet_id") != bundle["packet_id"]
        ):
            raise RuntimeError("Cloud scientific summary does not match the bundle identity")

        sso_members = _read_unique_archive_members(
            artifact_paths["SSO_EVIDENCE"],
            {"decision_binding.json", "summary.json"},
        )
        binding_path = work / "decision_binding.json"
        binding_path.write_bytes(sso_members["decision_binding.json"])
        embedded_sso_summary = json.loads(sso_members["summary.json"].decode("utf-8"))
        binding = _load_json(binding_path, "SSO decision binding")
        if (
            binding.get("packet_id") != bundle["packet_id"]
            or binding.get("packet_sha256") != sha256_file(artifact_paths["PACKET_ARCHIVE"])
            or binding.get("trigger_candid") != bundle["trigger_candid"]
        ):
            raise RuntimeError("Cloud SSO binding does not match the bundle identity")
        sso_verification = verify_sso_investigation(
            artifact_paths["SSO_EVIDENCE"], artifact_paths["PACKET_ARCHIVE"], binding_path,
        )
        if sso_verification.get("status") != "PASS":
            raise RuntimeError("Cloud SSO investigation replay did not pass")
        if embedded_sso_summary != sso_verification.get("summary"):
            raise RuntimeError("Cloud SSO summary differs from the evidence artifact")
        if json.dumps(sso_verification, sort_keys=True, separators=(",", ":")) != json.dumps(
            scientific_summary["sso_verification"], sort_keys=True, separators=(",", ":"),
        ):
            raise RuntimeError("Cloud SSO verification differs from local replay")

    result = dict(bundle)
    result["deterministic_verification"] = recomputed_verification
    result["sso_verification"] = sso_verification
    return result
