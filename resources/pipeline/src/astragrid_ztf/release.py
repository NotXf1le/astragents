from __future__ import annotations

import hashlib
import tempfile
import zipfile
from pathlib import Path


def verify_packet(packet_dir: Path) -> dict:
    sums = packet_dir / "SHA256SUMS"
    if not sums.exists():
        return {
            "valid": False,
            "checked": 0,
            "errors": [{"file": "SHA256SUMS", "error": "missing"}],
        }

    errors = []
    checked = 0
    expected_files = set()

    for line_number, line in enumerate(
        sums.read_text(encoding="utf-8").splitlines(),
        start=1,
    ):
        if not line.strip():
            continue
        if "  " not in line:
            errors.append(
                {
                    "line": line_number,
                    "error": "malformed_checksum_line",
                }
            )
            continue

        expected, rel = line.split("  ", 1)
        rel_path = Path(rel)

        if rel_path.is_absolute() or ".." in rel_path.parts:
            errors.append(
                {
                    "file": rel,
                    "error": "unsafe_path",
                }
            )
            continue

        expected_files.add(rel_path.as_posix())
        path = packet_dir / rel_path

        if not path.exists():
            errors.append({"file": rel, "error": "missing"})
            continue

        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        checked += 1
        if actual != expected:
            errors.append(
                {
                    "file": rel,
                    "expected": expected,
                    "actual": actual,
                }
            )

    actual_files = {
        path.relative_to(packet_dir).as_posix()
        for path in packet_dir.rglob("*")
        if path.is_file() and path.name != "SHA256SUMS"
    }
    for extra in sorted(actual_files - expected_files):
        errors.append({"file": extra, "error": "unexpected_file"})

    return {
        "valid": not errors,
        "checked": checked,
        "errors": errors,
    }


def verify_packet_zip(packet_zip: Path) -> dict:
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        with zipfile.ZipFile(packet_zip) as archive:
            for member in archive.infolist():
                target = (root / member.filename).resolve()
                if root.resolve() not in target.parents and target != root.resolve():
                    raise RuntimeError("Unsafe path in packet ZIP")
            archive.extractall(root)
        return verify_packet(root)
