from __future__ import annotations

import platform
import sys
from importlib import metadata
from typing import Any

from . import __version__


RUNTIME_PROVENANCE_VERSION = "scientific-runtime-provenance-v1"
_DIRECT_DISTRIBUTIONS = (
    "astragents-ztf",
    "babamul",
    "httpx",
    "astropy",
    "numpy",
    "Pillow",
    "jsonschema",
)


def _distribution_version(name: str) -> str | None:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        if name == "astragents-ztf":
            return __version__
        return None


def build_runtime_provenance() -> dict[str, Any]:
    """Return exact, path-free runtime metadata needed to reproduce a packet."""
    packages = {name: _distribution_version(name) for name in _DIRECT_DISTRIBUTIONS}
    return {
        "schema_version": "1.0",
        "collector_version": RUNTIME_PROVENANCE_VERSION,
        "python": {
            "implementation": platform.python_implementation(),
            "version": platform.python_version(),
            "major_minor": f"{sys.version_info.major}.{sys.version_info.minor}",
        },
        "platform": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
        },
        "packages": packages,
        "missing_packages": sorted(name for name, version in packages.items() if version is None),
        "reproducibility_state": (
            "EXACT_DIRECT_VERSIONS_RECORDED"
            if all(version is not None for version in packages.values())
            else "PARTIAL_DIRECT_VERSIONS_RECORDED"
        ),
    }


def validate_runtime_provenance(value: object) -> list[str]:
    errors: list[str] = []
    if not isinstance(value, dict):
        return ["runtime_provenance_not_object"]
    if value.get("schema_version") != "1.0":
        errors.append("runtime_provenance_schema_invalid")
    if value.get("collector_version") != RUNTIME_PROVENANCE_VERSION:
        errors.append("runtime_provenance_collector_invalid")
    python = value.get("python")
    if not isinstance(python, dict) or any(
        not isinstance(python.get(field), str) or not python.get(field)
        for field in ("implementation", "version", "major_minor")
    ):
        errors.append("runtime_provenance_python_invalid")
    system = value.get("platform")
    if not isinstance(system, dict) or any(
        not isinstance(system.get(field), str)
        for field in ("system", "release", "machine")
    ):
        errors.append("runtime_provenance_platform_invalid")
    packages = value.get("packages")
    if not isinstance(packages, dict) or set(packages) != set(_DIRECT_DISTRIBUTIONS):
        errors.append("runtime_provenance_packages_invalid")
    elif any(version is not None and (not isinstance(version, str) or not version) for version in packages.values()):
        errors.append("runtime_provenance_package_version_invalid")
    missing = value.get("missing_packages")
    if not isinstance(missing, list) or any(not isinstance(name, str) for name in missing):
        errors.append("runtime_provenance_missing_packages_invalid")
    elif isinstance(packages, dict):
        expected = sorted(name for name, version in packages.items() if version is None)
        if missing != expected:
            errors.append("runtime_provenance_missing_packages_mismatch")
    state = value.get("reproducibility_state")
    if state not in {"EXACT_DIRECT_VERSIONS_RECORDED", "PARTIAL_DIRECT_VERSIONS_RECORDED"}:
        errors.append("runtime_provenance_state_invalid")
    return errors
