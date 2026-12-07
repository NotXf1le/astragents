"""Shared validation for immutable Live decision bindings.

This module is dependency-light so every packet-bound scientific tool can
verify the same decision identity without importing a domain-specific display
or astrometry stack.
"""
from __future__ import annotations

import math
import re
import uuid
from pathlib import Path

from ..identifiers import canonical_candid
from ..resources import resource_path
from ..util import sha256_file
from .sso.artifact import SsoArtifactValidationError, _iso_datetime, _load_json, _validate_schema

INVESTIGATION_BINDING_VERSION = "live-decision-binding-v2"


def _digest(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(item in "0123456789abcdef" for item in value)


def _parse_binding(path: Path) -> tuple[dict, str]:
    binding = _load_json(path, "Live decision binding")
    expected = {
        "schema_version", "mode", "packet_id", "packet_sha256", "trigger_candid",
        "trigger_jd", "object_fingerprint", "session_id", "decision_attempt_id",
        "provider_contract_sha256", "matcher_policy_sha256", "created_at_utc",
    }
    try:
        canonical_attempt = str(uuid.UUID(str(binding.get("decision_attempt_id"))))
        canonical_trigger = canonical_candid(binding.get("trigger_candid"))
        _iso_datetime(str(binding.get("created_at_utc")))
    except (ValueError, TypeError) as exc:
        raise SsoArtifactValidationError("Live decision binding identity or timestamp is invalid") from exc
    if (
        set(binding) != expected
        or binding.get("schema_version") != INVESTIGATION_BINDING_VERSION
        or binding.get("mode") != "live"
        or not isinstance(binding.get("packet_id"), str)
        or not re.fullmatch(r"agpkt_[a-f0-9]{16}", binding["packet_id"])
        or canonical_trigger != binding.get("trigger_candid")
        or isinstance(binding.get("trigger_jd"), bool)
        or not isinstance(binding.get("trigger_jd"), (int, float))
        or not math.isfinite(float(binding["trigger_jd"]))
        or not isinstance(binding.get("object_fingerprint"), str)
        or not re.fullmatch(r"[a-f0-9]{64}", binding["object_fingerprint"])
        or not isinstance(binding.get("session_id"), str) or not binding["session_id"]
        or canonical_attempt != binding.get("decision_attempt_id")
        or not all(_digest(binding.get(key)) for key in (
            "packet_sha256", "provider_contract_sha256", "matcher_policy_sha256"
        ))
    ):
        raise SsoArtifactValidationError("Live decision binding is invalid")
    _validate_schema(binding, "sso_investigation.schema.json", "Live decision binding")
    return binding, sha256_file(path)


def _paths() -> tuple[Path, Path]:
    return (
        resource_path("config", "sso_provider_contract.json"),
        resource_path("config", "sso_matcher.json"),
    )


def _assert_binding_files(binding: dict) -> None:
    contract_path, policy_path = _paths()
    if binding["provider_contract_sha256"] != sha256_file(contract_path):
        raise SsoArtifactValidationError("Live decision binding provider contract hash differs")
    if binding["matcher_policy_sha256"] != sha256_file(policy_path):
        raise SsoArtifactValidationError("Live decision binding matcher policy hash differs")
