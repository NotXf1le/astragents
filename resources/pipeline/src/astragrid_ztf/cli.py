from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from .native_astrometry import IrsaHttpFetcher
from .packet import build_packet
from .release import verify_packet
from .resources import pipeline_root
from .live.scan import cmd_scan_live
from .verifier import verify_science_packet
from .util import write_json

ROOT = pipeline_root()
PACKET_PROGRESS_PREFIX = "ASTRAGENTS_PACKET_PROGRESS "


def _write_packet_progress(event: dict) -> None:
    print(
        PACKET_PROGRESS_PREFIX + json.dumps(event, separators=(",", ":")),
        file=sys.stderr,
        flush=True,
    )


def cmd_doctor(_args):
    import babamul
    import httpx

    print(f"Python: {sys.version.split()[0]}")
    print(f"httpx: {httpx.__version__}")
    print(
        "babamul: "
        f"{getattr(babamul, '__version__', 'unknown')}"
    )
    print(
        "BABAMUL_API_TOKEN: "
        f"{'set' if os.environ.get('BABAMUL_API_TOKEN') else 'not set'}"
    )

    if (
        httpx.__version__ != "0.28.1"
        or not hasattr(httpx, "request")
        or not hasattr(httpx, "RequestError")
    ):
        raise SystemExit("httpx compatibility failed")


def cmd_build_packet(args):
    fetcher = IrsaHttpFetcher() if args.native_astrometry else None
    try:
        result = build_packet(
            object_id=args.object_id,
            output_dir=Path(args.output),
            private_output_dir=(
                Path(args.private_output)
                if args.private_output
                else None
            ),
            snapshot_jd=args.snapshot_jd,
            trigger_candid=args.trigger_candid,
            trigger_jd_tolerance_days=args.trigger_jd_tolerance_days,
            max_cutout_epochs=args.max_cutout_epochs,
            history_days=args.history_days,
            include_broker_scores=args.include_broker_scores,
            secret=args.secret,
            decision_started_at_utc=args.decision_started_at_utc,
            native_astrometry_fetch=fetcher,
            progress=_write_packet_progress,
        )
    finally:
        if fetcher is not None:
            fetcher.close()
    print(json.dumps(result, indent=2))


def cmd_verify_science(args):
    config = json.loads(Path(args.config).read_text(encoding="utf-8"))
    result = verify_science_packet(Path(args.packet_dir), config)
    write_json(Path(args.output), result)
    print(json.dumps(result, indent=2))


def cmd_build_sso_investigation(args):
    from .live.sso.investigation import build_sso_investigation

    result = build_sso_investigation(
        Path(args.packet), Path(args.decision_binding), Path(args.output_dir),
    )
    print(json.dumps(result, indent=2))


def cmd_verify_sso_investigation(args):
    from .live.sso.investigation import verify_sso_investigation

    result = verify_sso_investigation(
        Path(args.artifact), Path(args.packet), Path(args.decision_binding),
    )
    print(json.dumps(result, indent=2))


def cmd_build_multiwavelength_investigation(args):
    from .multiwavelength.investigation import build_multiwavelength_investigation

    result = build_multiwavelength_investigation(
        Path(args.packet), Path(args.decision_binding), Path(args.output_dir),
        domains=args.domain,
        window_before_days=args.window_before_days,
        window_after_days=args.window_after_days,
    )
    print(json.dumps(result, indent=2))


def cmd_verify_multiwavelength_investigation(args):
    from .multiwavelength.investigation import verify_multiwavelength_investigation

    result = verify_multiwavelength_investigation(
        Path(args.artifact), Path(args.packet), Path(args.decision_binding),
    )
    print(json.dumps(result, indent=2))


def cmd_verify_packet(args):
    result = verify_packet(Path(args.packet_dir))
    print(json.dumps(result, indent=2))
    if not result["valid"]:
        raise SystemExit(2)


def cmd_verify_cloud_bundle(args):
    from .protocol import verify_cloud_bundle

    artifacts = {
        "PACKET_ARCHIVE": Path(args.packet),
        "PACKET_MANIFEST": Path(args.packet_manifest),
        "SSO_EVIDENCE": Path(args.sso_evidence),
        "SSO_SUMMARY": Path(args.sso_summary),
        "PROTOCOL_MANIFEST": Path(args.protocol_manifest),
    }
    result = verify_cloud_bundle(Path(args.bundle), artifacts)
    print(json.dumps(result, separators=(",", ":")))


def main():
    parser = argparse.ArgumentParser(prog="astragents-ztf")
    sub = parser.add_subparsers(
        dest="command",
        required=True,
    )

    command = sub.add_parser("doctor")
    command.set_defaults(func=cmd_doctor)

    command = sub.add_parser("verify-cloud-bundle")
    command.add_argument("--bundle", required=True)
    command.add_argument("--packet", required=True)
    command.add_argument("--packet-manifest", required=True)
    command.add_argument("--sso-evidence", required=True)
    command.add_argument("--sso-summary", required=True)
    command.add_argument("--protocol-manifest", required=True)
    command.set_defaults(func=cmd_verify_cloud_bundle)

    command = sub.add_parser("build-packet")
    command.add_argument("--object-id", required=True)
    command.add_argument("--output", required=True)
    command.add_argument("--private-output")
    command.add_argument("--snapshot-jd", type=float)
    command.add_argument("--trigger-candid")
    command.add_argument("--trigger-jd-tolerance-days", type=float, default=1e-7)
    command.add_argument("--decision-started-at-utc")
    command.add_argument(
        "--max-cutout-epochs",
        type=int,
        default=12,
    )
    command.add_argument(
        "--history-days",
        type=float,
        default=365,
    )
    command.add_argument(
        "--include-broker-scores",
        action=argparse.BooleanOptionalAction,
        default=None,
    )
    command.add_argument(
        "--native-astrometry",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Acquire bounded public IRSA native products for Live positional covariance.",
    )
    command.add_argument("--secret")
    command.set_defaults(func=cmd_build_packet)

    command = sub.add_parser("scan-live")
    command.add_argument("--start-jd", type=float, required=True)
    command.add_argument("--end-jd", type=float, required=True)
    command.add_argument(
        "--filter",
        default=str(ROOT / "config" / "live_filter.json"),
    )
    command.add_argument("--output", required=True)
    command.set_defaults(func=cmd_scan_live)

    command = sub.add_parser("build-sso-investigation")
    command.add_argument("--packet", required=True)
    command.add_argument("--decision-binding", required=True)
    command.add_argument("--output-dir", required=True)
    command.set_defaults(func=cmd_build_sso_investigation)

    command = sub.add_parser("verify-sso-investigation")
    command.add_argument("--artifact", required=True)
    command.add_argument("--packet", required=True)
    command.add_argument("--decision-binding", required=True)
    command.set_defaults(func=cmd_verify_sso_investigation)

    command = sub.add_parser("build-multiwavelength-investigation")
    command.add_argument("--packet", required=True)
    command.add_argument("--decision-binding", required=True)
    command.add_argument("--output-dir", required=True)
    command.add_argument(
        "--domain", action="append", required=True,
        choices=["X_RAY", "INFRARED", "ULTRAVIOLET", "RADIO"],
    )
    command.add_argument("--window-before-days", required=True, type=float)
    command.add_argument("--window-after-days", required=True, type=float)
    command.set_defaults(func=cmd_build_multiwavelength_investigation)

    command = sub.add_parser("verify-multiwavelength-investigation")
    command.add_argument("--artifact", required=True)
    command.add_argument("--packet", required=True)
    command.add_argument("--decision-binding", required=True)
    command.set_defaults(func=cmd_verify_multiwavelength_investigation)

    command = sub.add_parser("verify-packet")
    command.add_argument("--packet-dir", required=True)
    command.set_defaults(func=cmd_verify_packet)

    command = sub.add_parser("verify-science")
    command.add_argument("--packet-dir", required=True)
    command.add_argument(
        "--config",
        default=str(ROOT / "config" / "quorum.json"),
    )
    command.add_argument("--output", required=True)
    command.set_defaults(func=cmd_verify_science)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
