from __future__ import annotations

import sys
import tomllib
from importlib import metadata
from pathlib import Path


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: verify_installed_wheel.py SITE_DIR PIPELINE_SOURCE")
    site = Path(sys.argv[1]).resolve()
    pipeline = Path(sys.argv[2]).resolve()
    sys.path.insert(0, str(site))

    project = tomllib.loads(
        (pipeline / "pyproject.toml").read_text(encoding="utf-8")
    )["project"]
    expected_version = project["version"]

    import astragrid_ztf
    from astragrid_ztf.catalog_knowledge import policy as catalog_policy
    from astragrid_ztf.cli import ROOT
    from astragrid_ztf.live.sso.artifact import (
        SsoArtifactValidationError,
        _validate_schema,
    )
    from astragrid_ztf.live.sso.provider import _config as sso_config
    from astragrid_ztf.multiwavelength.investigation import (
        _config as multiwavelength_config,
        _schema_path,
    )
    from astragrid_ztf.native_astrometry import load_native_astrometry_policy
    from astragrid_ztf.packet import _policy as packet_policy
    from astragrid_ztf.protocol import load_protocol_manifest
    from astragrid_ztf.resources import pipeline_root, resource_path
    from astragrid_ztf.verifier import _validate_artifact_schema

    loaded = Path(astragrid_ztf.__file__).resolve()
    if not loaded.is_relative_to(site):
        raise AssertionError(f"package imported outside clean site: {loaded}")
    if astragrid_ztf.__version__ != expected_version:
        raise AssertionError("package import version differs from pyproject")

    installed_root = pipeline_root().resolve()
    expected_root = (site / "astragrid_ztf" / "_pipeline_resources").resolve()
    if installed_root != expected_root or ROOT.resolve() != expected_root:
        raise AssertionError("installed resource resolver escaped the wheel")

    for directory in ("config", "schemas", "prompts"):
        source_root = pipeline / directory
        packaged_root = installed_root / directory
        source_files = {
            path.relative_to(source_root).as_posix(): path.read_bytes()
            for path in source_root.rglob("*")
            if path.is_file()
        }
        packaged_files = {
            path.relative_to(packaged_root).as_posix(): path.read_bytes()
            for path in packaged_root.rglob("*")
            if path.is_file()
        }
        if packaged_files != source_files:
            difference = sorted(set(source_files) ^ set(packaged_files))
            raise AssertionError(f"wheel {directory} drift: {difference}")

    packaged_examples = sorted(path.name for path in (installed_root / "examples").iterdir())
    if packaged_examples != [
        "skybot_basic_numbered.vot",
        "skybot_basic_unnumbered.vot",
        "skybot_complete_empty.vot",
    ]:
        raise AssertionError(f"unexpected packaged examples: {packaged_examples}")
    if (installed_root / "examples" / "sample_private_mapping.json").exists():
        raise AssertionError("private mapping fixture leaked into the wheel")

    for schema in (
        "native_astrometry.schema.json",
        "embedded_field_availability.schema.json",
    ):
        if not resource_path("schemas", schema).is_file():
            raise AssertionError(f"installed schema is absent: {schema}")

    if packet_policy()["detection_rule"]["version"] != "ztf-alert-positive-v1":
        raise AssertionError("packet policy did not load from the wheel")
    if catalog_policy()["schema_version"] != "catalog-knowledge-policy-v1":
        raise AssertionError("catalog policy did not load from the wheel")
    if load_native_astrometry_policy()["schema_version"] != "ztf-native-astrometry-policy-v1":
        raise AssertionError("native astrometry policy did not load from the wheel")
    for schema in (
        "native_astrometry.schema.json",
        "embedded_field_availability.schema.json",
    ):
        if not isinstance(_validate_artifact_schema(schema, {}), list):
            raise AssertionError(f"installed schema did not validate: {schema}")
    if multiwavelength_config()["schema_version"] != "multiwavelength-provider-policy-v2":
        raise AssertionError("multiwavelength config did not load from the wheel")
    if not _schema_path().is_file():
        raise AssertionError("multiwavelength schema did not resolve inside the wheel")
    if sso_config()["schema_version"] != "sso-matcher-policy-v2":
        raise AssertionError("SSO config did not load from the wheel")
    try:
        _validate_schema({}, "sso_investigation.schema.json", "wheel smoke")
    except SsoArtifactValidationError as error:
        if "unavailable" in str(error).lower():
            raise AssertionError("SSO schema is absent from the wheel") from error
    else:
        raise AssertionError("empty SSO document unexpectedly validated")

    protocol = load_protocol_manifest()
    if protocol["pipeline"]["version"] != expected_version:
        raise AssertionError("protocol manifest version differs from pyproject")
    distribution = next(
        item
        for item in metadata.distributions(path=[str(site)])
        if item.metadata["Name"] == project["name"]
    )
    if distribution.version != expected_version:
        raise AssertionError("installed distribution version differs from pyproject")
    print("wheel-runtime-resource-smoke: PASS")


if __name__ == "__main__":
    main()
