from __future__ import annotations

from pathlib import Path


RESOURCE_DIRECTORIES = ("config", "schemas", "prompts", "examples")


def pipeline_root() -> Path:
    """Resolve canonical runtime assets in a source tree or installed wheel."""
    source_root = Path(__file__).resolve().parents[2]
    if all((source_root / directory).is_dir() for directory in ("config", "schemas")):
        return source_root
    packaged_root = Path(__file__).resolve().parent / "_pipeline_resources"
    if all((packaged_root / directory).is_dir() for directory in ("config", "schemas")):
        return packaged_root
    raise RuntimeError("Bundled Astragents pipeline resources are unavailable")


def resource_path(directory: str, *parts: str) -> Path:
    if directory not in RESOURCE_DIRECTORIES:
        raise ValueError(f"Unsupported pipeline resource directory: {directory}")
    return pipeline_root().joinpath(directory, *parts)
