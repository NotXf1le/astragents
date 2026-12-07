from __future__ import annotations

import json
from datetime import datetime

from .resources import resource_path


CATALOG_KNOWLEDGE_SCHEMA_VERSION = "catalog-knowledge-v1"


def policy() -> dict:
    path = resource_path("config", "catalog_knowledge.json")
    value = json.loads(path.read_text(encoding="utf-8"))
    if (
        value.get("schema_version") != "catalog-knowledge-policy-v1"
        or value.get("activation_state") != "task_5a_public"
        or value.get("task_5a_mode") != "trigger_embedded"
        or value.get("allowed_modes") != ["trigger_embedded"]
        or value.get("trigger_embedded_freshness_policy_version") != "catalog-freshness-disabled-v1"
    ):
        raise RuntimeError("Task 5A catalog-knowledge policy is invalid")
    return value


def _utc_timestamp(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError("decision_started_at_utc must be an explicit UTC timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("decision_started_at_utc is invalid") from exc
    if parsed.utcoffset() is None or parsed.utcoffset().total_seconds() != 0:
        raise ValueError("decision_started_at_utc must be UTC")
    return parsed.isoformat().replace("+00:00", "Z")


def build_catalog_knowledge(
    *,
    observation_evidence_cutoff_jd: float,
    decision_started_at_utc: str,
) -> dict:
    configured = policy()
    return {
        "schema_version": CATALOG_KNOWLEDGE_SCHEMA_VERSION,
        "mode": "trigger_embedded",
        "observation_evidence_cutoff_jd": float(observation_evidence_cutoff_jd),
        "decision_started_at_utc": _utc_timestamp(decision_started_at_utc),
        "catalog_knowledge_cutoff_utc": None,
        "trigger_to_decision_lag_seconds": None,
        "freshness_policy_version": configured["trigger_embedded_freshness_policy_version"],
        "freshness_state": "not_applicable",
    }
