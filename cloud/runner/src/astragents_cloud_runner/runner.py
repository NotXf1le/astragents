"""Python reference for differential and regression tests; not a runtime entrypoint."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import subprocess
import ssl
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

from astragrid_ztf.association_epochs import validate_alert_identity
from astragrid_ztf.babamul_io import client, day_windows, retry_api_call
from astragrid_ztf.live.scan import _passes_post_filters
from astragrid_ztf.live.sso.investigation import build_sso_investigation, verify_sso_investigation
from astragrid_ztf.multiwavelength.investigation import verify_multiwavelength_investigation
from astragrid_ztf.packet import build_packet
from astragrid_ztf.sanitize import HISTORY_NORMALIZATION_VERSION
from astragrid_ztf.protocol import (
    _safe_extract_packet,
    load_protocol_manifest,
    packet_content_sha256,
    pipeline_root,
    sha256_file,
    verify_cloud_bundle,
)
from astragrid_ztf.verifier import verify_science_packet

from .object_identity import object_fingerprint, require_object_fingerprint
from .source_snapshot import PacketSourceRecorder, replay_packet_source_snapshot


HASH = re.compile(r"^[a-f0-9]{64}$")
MACHINE_CODE = re.compile(r"^[A-Z][A-Z0-9_]{0,127}$")
PACKET_ID = re.compile(r"^agpkt_[a-f0-9]{16}$")
CANDID = re.compile(r"^(?:0|[1-9][0-9]{0,31})$")
UUID_PATTERN = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)
MAX_JSON_RESPONSE = 2 * 1024 * 1024
SCIENTIST_SESSION_MAX_ENTRIES = 128
SCIENTIST_SESSION_MAX_UNPACKED_BYTES = 128 * 1024 * 1024
SCIENTIST_REPORT_MAX_BYTES = 4 * 1024 * 1024
SCIENTIST_COMPLETION_MAX_BYTES = 256 * 1024
MULTIWAVELENGTH_DOMAINS = {"X_RAY", "INFRARED", "ULTRAVIOLET", "RADIO"}
BABAMUL_QUERY_WINDOW_DAYS = 0.05
SCIENTIST_SESSION_MEMBER = re.compile(
    r"^(?:scientist-report\.json|scientist-completion\.json|"
    r"attempts/[0-9a-f-]{36}/(?:decision-binding\.json|scientist\.raw\.txt|"
    r"scientist-outcome\.json|scientific-tool-journal\.json|"
    r"scientific-tools/[A-Za-z0-9_.:-]{1,192}\.result\.json))$"
)


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _canonical_bytes(value: Any) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8")


def _require_secret(name: str, minimum: int = 32) -> str:
    value = os.environ.get(name, "")
    if len(value) < minimum:
        raise RuntimeError(f"{name} is missing or too short")
    return value


def _require_uuid(value: object, label: str) -> str:
    if not isinstance(value, str) or not UUID_PATTERN.fullmatch(value):
        raise RuntimeError(f"{label} identifier is invalid")
    return value


@dataclass(frozen=True)
class RunnerConfig:
    cloud_base_url: str
    runner_api_token: str
    runner_id: str
    packet_secret: str
    object_fingerprint_key: str
    work_root: Path
    access_client_id: str | None = None
    access_client_secret: str | None = None
    poll_seconds: float = 5.0

    @classmethod
    def from_environment(cls, work_root: Path, poll_seconds: float) -> "RunnerConfig":
        base = os.environ.get("ASTRAGENTS_CLOUD_BASE_URL", "").rstrip("/")
        parsed = urllib.parse.urlparse(base)
        allow_loopback_http = (
            parsed.scheme == "http"
            and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
            and os.environ.get("ASTRAGENTS_RUNNER_ALLOW_HTTP") == "true"
        )
        if (
            (parsed.scheme != "https" and not allow_loopback_http)
            or not parsed.netloc
            or parsed.username
            or parsed.password
            or parsed.path not in {"", "/"}
            or parsed.params
            or parsed.query
            or parsed.fragment
        ):
            raise RuntimeError("ASTRAGENTS_CLOUD_BASE_URL is invalid")
        runner_id = os.environ.get("ASTRAGENTS_RUNNER_ID", "")
        if not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", runner_id):
            raise RuntimeError("ASTRAGENTS_RUNNER_ID is invalid")
        if not 1 <= poll_seconds <= 60:
            raise RuntimeError("runner poll interval must be between 1 and 60 seconds")
        _require_secret("BABAMUL_API_TOKEN", 1)
        access_client_id = os.environ.get("CF_ACCESS_CLIENT_ID", "")
        access_client_secret = os.environ.get("CF_ACCESS_CLIENT_SECRET", "")
        if not allow_loopback_http and (len(access_client_id) < 16 or len(access_client_secret) < 32):
            raise RuntimeError("Cloudflare Access service-token credentials are required")
        return cls(
            cloud_base_url=base,
            runner_api_token=_require_secret("ASTRAGENTS_RUNNER_API_TOKEN"),
            runner_id=runner_id,
            packet_secret=_require_secret("ASTRAGRID_PACKET_SECRET"),
            object_fingerprint_key=_require_secret("ASTRAGENTS_OBJECT_FINGERPRINT_KEY"),
            work_root=work_root.resolve(),
            access_client_id=access_client_id or None,
            access_client_secret=access_client_secret or None,
            poll_seconds=poll_seconds,
        )


class CloudApiError(RuntimeError):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(f"Cloud API {status} {code}: {message}")
        self.status = status
        self.code = code


def _retryable_network_error(error: Exception) -> bool:
    if isinstance(error, (CloudApiError, urllib.error.URLError, TimeoutError, ConnectionError)):
        return True
    try:
        import httpx
    except ImportError:
        return False
    return isinstance(error, httpx.HTTPError)


def _refill_failure_code(error: Exception, *, cloud_write_started: bool) -> str | None:
    if cloud_write_started or _retryable_network_error(error):
        return None
    if isinstance(error, RuntimeError) and str(error) == "NO_ELIGIBLE_CANDIDATE":
        return "NO_ELIGIBLE_CANDIDATE"
    return "SCIENTIFIC_BUILD_FAILED"


class CloudApiClient:
    def __init__(self, config: RunnerConfig):
        self.config = config
        self.context = ssl.create_default_context()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=self.context),
            _RejectRedirects(),
        )

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: bytes | None = None,
        content_type: str | None = None,
        extra_headers: dict[str, str] | None = None,
        response_limit: int = MAX_JSON_RESPONSE,
    ) -> tuple[bytes, dict[str, str]]:
        if not path.startswith("/"):
            raise RuntimeError("Cloud API path must be absolute")
        headers = {
            "authorization": f"Bearer {self.config.runner_api_token}",
            "x-runner-id": self.config.runner_id,
            "accept": "application/json, application/octet-stream;q=0.9",
            "user-agent": "astragents-private-runner/0.4.0",
        }
        if self.config.access_client_id and self.config.access_client_secret:
            headers["cf-access-client-id"] = self.config.access_client_id
            headers["cf-access-client-secret"] = self.config.access_client_secret
        if content_type:
            headers["content-type"] = content_type
        if extra_headers:
            headers.update(extra_headers)
        request = urllib.request.Request(
            f"{self.config.cloud_base_url}{path}",
            data=body,
            headers=headers,
            method=method,
        )
        try:
            with self.opener.open(request, timeout=60) as response:
                declared = int(response.headers.get("content-length", "0") or 0)
                if declared > response_limit:
                    raise RuntimeError("Cloud response exceeds its declared bound")
                payload = response.read(response_limit + 1)
                if len(payload) > response_limit:
                    raise RuntimeError("Cloud response exceeds its bound")
                return payload, {key.lower(): value for key, value in response.headers.items()}
        except urllib.error.HTTPError as error:
            payload = error.read(MAX_JSON_RESPONSE + 1)
            code, message = "HTTP_ERROR", "Cloud request failed"
            try:
                parsed = json.loads(payload.decode("utf-8"))
                code = str(parsed.get("error", {}).get("code", code))[:128]
                message = str(parsed.get("error", {}).get("message", message))[:512]
            except (UnicodeDecodeError, json.JSONDecodeError, AttributeError):
                pass
            raise CloudApiError(error.code, code, message) from error
        except urllib.error.URLError as error:
            raise RuntimeError("Cloud API is unavailable") from error

    def json(self, method: str, path: str, value: Any | None = None) -> dict[str, Any]:
        body = None if value is None else _canonical_bytes(value)
        payload, _headers = self._request(method, path, body=body, content_type="application/json" if body else None)
        try:
            result = json.loads(payload.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise RuntimeError("Cloud returned invalid JSON") from error
        if not isinstance(result, dict):
            raise RuntimeError("Cloud JSON response is not an object")
        return result

    def upload(self, kind: str, data: bytes, media_type: str) -> str:
        digest = hashlib.sha256(data).hexdigest()
        response = self.json_bytes(
            "PUT",
            f"/api/v1/runner/artifacts/{digest}",
            data,
            media_type,
            {"x-artifact-kind": kind},
        )
        if response.get("sha256") != digest or response.get("kind") != kind:
            raise RuntimeError("Cloud artifact registration response is incoherent")
        return digest

    def json_bytes(
        self, method: str, path: str, body: bytes, media_type: str, headers: dict[str, str],
    ) -> dict[str, Any]:
        payload, _response_headers = self._request(
            method, path, body=body, content_type=media_type, extra_headers=headers,
        )
        try:
            result = json.loads(payload.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise RuntimeError("Cloud returned invalid artifact response") from error
        if not isinstance(result, dict):
            raise RuntimeError("Cloud artifact response is invalid")
        return result

    def download(self, descriptor: dict[str, Any], assignment_id: str | None, destination: Path) -> Path:
        digest = descriptor.get("sha256")
        size = descriptor.get("byteLength")
        if not isinstance(digest, str) or not HASH.fullmatch(digest):
            raise RuntimeError("Cloud artifact descriptor hash is invalid")
        if isinstance(size, bool) or not isinstance(size, int) or not 1 <= size <= 64 * 1024 * 1024:
            raise RuntimeError("Cloud artifact descriptor size is invalid")
        if assignment_id:
            path = f"/api/v1/node/assignments/{assignment_id}/artifacts/{digest}"
        else:
            path = f"/api/v1/runner/artifacts/{digest}"
        payload, headers = self._request("GET", path, response_limit=size)
        if len(payload) != size or hashlib.sha256(payload).hexdigest() != digest:
            raise RuntimeError("Downloaded Cloud artifact failed integrity verification")
        if headers.get("x-content-sha256") != digest:
            raise RuntimeError("Cloud artifact response omitted its integrity binding")
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(payload)
        return destination


def _acquire_trigger(
    excluded: set[str],
    config: dict[str, Any],
) -> tuple[Any, float, float, list[dict[str, Any]], tuple[Any, ...]]:
    provider = client()
    get_alerts, _get_cross, _get_cutouts, _get_object, _profile = provider
    filters = config["filters"]
    post_filters = config.get("post_filters", {})
    scan_windows: list[dict[str, Any]] = []
    for start, end in day_windows(
        float(config.get("window_days", 0.99)),
        width=BABAMUL_QUERY_WINDOW_DAYS,
    ):
        alerts = retry_api_call(lambda: list(get_alerts("ZTF", start_jd=start, end_jd=end, **filters)))
        eligible: list[tuple[float, int, Any]] = []
        for alert in alerts:
            try:
                object_id = str(alert.objectId)
                candid = validate_alert_identity(alert, requested_object_id=object_id)
                trigger_jd = float(alert.candidate.jd)
            except (AttributeError, TypeError, ValueError, OverflowError):
                continue
            if (
                candid in excluded
                or not math.isfinite(trigger_jd)
                or not _passes_post_filters(alert.candidate, post_filters, candid)
            ):
                continue
            eligible.append((trigger_jd, int(candid), alert))
        if eligible:
            _trigger_jd, _candid_number, selected = max(
                eligible,
                key=lambda item: (item[0], item[1]),
            )
            scan_windows.append({
                "start_jd": start,
                "end_jd": end,
                "alerts": alerts,
                "provider_alert_count": len(alerts),
                "capture_scope": "complete",
            })
            return selected, start, end, scan_windows, provider
        scan_windows.append({
            "start_jd": start,
            "end_jd": end,
            "alerts": alerts,
            "provider_alert_count": len(alerts),
            "capture_scope": "complete",
        })
    raise RuntimeError("NO_ELIGIBLE_CANDIDATE")


def _extract_member(archive_path: Path, member_name: str, maximum: int = 2 * 1024 * 1024) -> bytes:
    with zipfile.ZipFile(archive_path) as archive:
        selected = None
        for member in archive.infolist():
            relative = PurePosixPath(member.filename.replace("\\", "/"))
            if relative.is_absolute() or ".." in relative.parts:
                raise RuntimeError("archive contains an unsafe path")
            if relative.as_posix() == member_name:
                if selected is not None:
                    raise RuntimeError(f"archive member is duplicated: {member_name}")
                selected = member
        if selected is None or selected.is_dir() or selected.file_size > maximum:
            raise RuntimeError(f"archive member is unavailable: {member_name}")
        payload = archive.read(selected)
        if len(payload) != selected.file_size:
            raise RuntimeError(f"archive member is truncated: {member_name}")
        return payload


def _extract_scientist_session(archive_path: Path, destination: Path) -> Path:
    destination = destination.resolve()
    destination.mkdir(parents=True, exist_ok=True)
    total = 0
    names: set[str] = set()
    folded: set[str] = set()
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        if not 1 <= len(members) <= SCIENTIST_SESSION_MAX_ENTRIES:
            raise RuntimeError("scientist session archive entry count is invalid")
        for member in members:
            normalized = PurePosixPath(member.filename.replace("\\", "/"))
            name = normalized.as_posix()
            unix_mode = (member.external_attr >> 16) & 0o170000
            if (
                normalized.is_absolute()
                or ".." in normalized.parts
                or member.is_dir()
                or unix_mode == 0o120000
                or not SCIENTIST_SESSION_MEMBER.fullmatch(name)
                or name in names
                or name.casefold() in folded
                or member.file_size < 1
            ):
                raise RuntimeError("scientist session archive entry is invalid")
            total += member.file_size
            if total > SCIENTIST_SESSION_MAX_UNPACKED_BYTES:
                raise RuntimeError("scientist session archive exceeds its unpacked bound")
            names.add(name)
            folded.add(name.casefold())
        root_files = {"scientist-report.json", "scientist-completion.json"}
        attempt_prefixes = {
            "/".join(PurePosixPath(name).parts[:2])
            for name in names
            if name.startswith("attempts/")
        }
        if not root_files.issubset(names) or len(attempt_prefixes) != 1:
            raise RuntimeError("scientist session archive is incomplete")
        attempt_prefix = next(iter(attempt_prefixes))
        required = {
            f"{attempt_prefix}/decision-binding.json",
            f"{attempt_prefix}/scientist.raw.txt",
            f"{attempt_prefix}/scientist-outcome.json",
            f"{attempt_prefix}/scientific-tool-journal.json",
        }
        if not required.issubset(names):
            raise RuntimeError("scientist session archive is incomplete")
        for member in members:
            normalized = PurePosixPath(member.filename.replace("\\", "/"))
            target = destination.joinpath(*normalized.parts).resolve()
            if target.parent != destination and destination not in target.parents:
                raise RuntimeError("scientist session archive path escapes its destination")
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, target.open("wb") as output:
                remaining = member.file_size
                while remaining:
                    chunk = source.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise RuntimeError("scientist session archive entry is truncated")
                    output.write(chunk)
                    remaining -= len(chunk)
                if source.read(1):
                    raise RuntimeError("scientist session archive entry exceeds its declared size")
    return destination / attempt_prefix / "decision-binding.json"


def _read_bounded(path: Path, maximum: int, label: str) -> bytes:
    if not path.is_file() or path.is_symlink():
        raise RuntimeError(f"{label} is missing")
    size = path.stat().st_size
    if not 1 <= size <= maximum:
        raise RuntimeError(f"{label} exceeds its bound")
    payload = path.read_bytes()
    if len(payload) != size:
        raise RuntimeError(f"{label} changed while it was read")
    return payload


def _run_scientist_replay(input_path: Path) -> dict[str, Any]:
    executable = os.environ.get("ASTRAGENTS_NODE_BINARY", "node")
    script = Path(os.environ.get(
        "ASTRAGENTS_SCIENTIST_REPLAY_CLI",
        "/opt/astragents/scripts/verify-cloud-scientist-session.mjs",
    )).resolve()
    if not script.is_file():
        raise RuntimeError("scientist replay CLI is unavailable")
    replay_env = {"PATH": os.environ.get("PATH", ""), "NODE_ENV": "production"}
    if os.name == "nt":
        for name in ("SystemRoot", "WINDIR", "TEMP", "TMP"):
            if value := os.environ.get(name):
                replay_env[name] = value
    completed = subprocess.run(
        [executable, str(script), str(input_path.resolve())],
        cwd=script.parent.parent,
        env=replay_env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=15 * 60,
        check=False,
    )
    if len(completed.stdout) > 16 * 1024:
        raise RuntimeError("scientist replay output exceeds its bound")
    try:
        result = json.loads(completed.stdout.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RuntimeError("scientist replay returned invalid JSON") from error
    if (
        completed.returncode != 0
        or not isinstance(result, dict)
        or result.get("schema_version") != "cloud-scientist-replay-result-v1"
        or result.get("verifier_version") != "cloud-scientist-replay-v1"
        or result.get("status") != "PASS"
    ):
        raise RuntimeError("scientist replay did not pass")
    return result


def _verify_tool_log(path: Path) -> None:
    try:
        value = json.loads(_read_bounded(path, MAX_JSON_RESPONSE, "tool log").decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RuntimeError("tool log is invalid") from error
    if not isinstance(value, dict) or set(value) != {"schemaVersion", "events"}:
        raise RuntimeError("tool log is invalid")
    if value["schemaVersion"] != "cloud-scientist-tool-log-v1" or not isinstance(value["events"], list) or len(value["events"]) > 512:
        raise RuntimeError("tool log is invalid")
    for event in value["events"]:
        if (
            not isinstance(event, dict)
            or set(event) != {"at", "kind", "message"}
            or event.get("kind") not in {"PROGRESS", "WARNING", "RESULT"}
            or not isinstance(event.get("at"), str)
            or not isinstance(event.get("message"), str)
            or not 1 <= len(event["message"]) <= 512
            or any(ord(character) < 32 or ord(character) == 127 for character in event["message"])
        ):
            raise RuntimeError("tool log is invalid")
        try:
            timestamp = datetime.fromisoformat(event["at"].replace("Z", "+00:00"))
            if timestamp.utcoffset() is None:
                raise ValueError
        except ValueError as error:
            raise RuntimeError("tool log is invalid") from error


class ScientificRunner:
    def __init__(self, config: RunnerConfig):
        self.config = config
        self.api = CloudApiClient(config)
        self.root = pipeline_root().resolve()
        self.protocol = load_protocol_manifest(self.root)
        self._prefer_refill = False

    def run_once(self) -> str:
        prefer_refill = getattr(self, "_prefer_refill", False)
        self._prefer_refill = not prefer_refill
        queues = (
            (
                ("/api/v1/runner/refill-jobs/claim", self._build_bundle, "REFILL_COMPLETED"),
                ("/api/v1/runner/validation-jobs/claim", self._validate_submission, "VALIDATION_COMPLETED"),
            )
            if prefer_refill
            else (
                ("/api/v1/runner/validation-jobs/claim", self._validate_submission, "VALIDATION_COMPLETED"),
                ("/api/v1/runner/refill-jobs/claim", self._build_bundle, "REFILL_COMPLETED"),
            )
        )
        for path, handler, outcome in queues:
            claimed = self.api.json("POST", path)
            if claimed.get("status") == "CLAIMED":
                job = claimed["job"]
                job_id = _require_uuid(job.get("id") if isinstance(job, dict) else None, "runner job")
                kind = "refill-jobs" if "refill-jobs" in path else "validation-jobs"
                self._run_with_lease_heartbeat(kind, job_id, handler, job)
                return outcome
        return "IDLE"

    def _run_with_lease_heartbeat(
        self,
        kind: str,
        job_id: str,
        handler: Any,
        job: dict[str, Any],
    ) -> None:
        stopped = threading.Event()

        def renew() -> None:
            while not stopped.wait(300):
                try:
                    self.api.json("POST", f"/api/v1/runner/{kind}/{job_id}/renew")
                except Exception as error:
                    print(json.dumps({
                        "level": "warning",
                        "event": "RUNNER_LEASE_RENEWAL_FAILED",
                        "job_kind": kind,
                        "error_type": type(error).__name__,
                    }, separators=(",", ":")), flush=True)

        heartbeat = threading.Thread(
            target=renew,
            name=f"astragents-{kind}-heartbeat",
            daemon=True,
        )
        heartbeat.start()
        try:
            handler(job)
        finally:
            stopped.set()
            heartbeat.join(timeout=1)

    def _build_bundle(self, job: dict[str, Any]) -> None:
        job_id = _require_uuid(job.get("id"), "refill job")
        cloud_write_started = False
        try:
            with tempfile.TemporaryDirectory(prefix=f"refill-{job_id}-", dir=self.config.work_root) as temporary:
                work = Path(temporary)
                filter_path = self.root / "config" / "live_filter.json"
                live_filter = json.loads(filter_path.read_text(encoding="utf-8"))
                excluded = {str(value) for value in job.get("excludedTriggerCandids", [])}
                alert, query_start, query_end, scan_windows, provider = _acquire_trigger(
                    excluded,
                    live_filter,
                )
                object_id = str(alert.objectId)
                candid = str(int(alert.candid))
                trigger_jd = float(alert.candidate.jd)
                fingerprint = object_fingerprint(
                    self.config.object_fingerprint_key,
                    source="BABAMUL",
                    survey="ZTF",
                    source_object_id=object_id,
                )
                fetched_at = _utc_now()
                packet_parameters = {
                    "object_id": object_id,
                    "snapshot_jd": trigger_jd,
                    "trigger_candid": candid,
                    "trigger_jd_tolerance_days": 1e-7,
                    "max_cutout_epochs": 12,
                    "history_days": 365.0,
                    "include_broker_scores": True,
                    "decision_started_at_utc": fetched_at,
                    "known_history_partial_reasons": [],
                    "history_normalization": HISTORY_NORMALIZATION_VERSION,
                }
                source_recorder = PacketSourceRecorder(
                    provider_client=provider,
                    selected_trigger_alert=alert,
                    scan_windows=scan_windows,
                    query={
                        "start_jd": query_start,
                        "end_jd": query_end,
                        "filters": live_filter["filters"],
                        "post_filters": live_filter.get("post_filters", {}),
                        "excluded_trigger_candids": sorted(excluded),
                    },
                    fetched_at_utc=fetched_at,
                )
                packet_result = build_packet(
                    **packet_parameters,
                    output_dir=work / "packets",
                    private_output_dir=work / "private",
                    secret=self.config.packet_secret,
                    provider_client=source_recorder.provider_client(),
                )
                packet_zip = Path(packet_result["public_zip"]).resolve()
                packet_id = str(packet_result["packet_id"])
                packet_content_hash = packet_content_sha256(packet_zip)
                packet_manifest_bytes = _extract_member(packet_zip, "SHA256SUMS")
                snapshot_path = source_recorder.write(
                    work / "source-snapshot.zip",
                    packet_parameters=packet_parameters,
                    packet_id=packet_id,
                    packet_content_sha256=packet_content_hash,
                    packet_manifest=packet_manifest_bytes,
                    packet_counts=packet_result["counts"],
                )
                replay_packet_source_snapshot(
                    snapshot_path,
                    output_dir=work / "replay-packets",
                    private_output_dir=work / "replay-private",
                    secret=self.config.packet_secret,
                )
                snapshot_bytes = snapshot_path.read_bytes()
                attempt_id = str(uuid.uuid4())
                binding = {
                    "schema_version": "live-decision-binding-v2",
                    "mode": "live",
                    "packet_id": packet_id,
                    "packet_sha256": sha256_file(packet_zip),
                    "trigger_candid": candid,
                    "trigger_jd": trigger_jd,
                    "object_fingerprint": fingerprint,
                    "session_id": job_id,
                    "decision_attempt_id": attempt_id,
                    "provider_contract_sha256": self.protocol["sso"]["provider_contract_sha256"],
                    "matcher_policy_sha256": self.protocol["sso"]["matcher_policy_sha256"],
                    "created_at_utc": fetched_at,
                }
                binding_path = work / "sso-decision-binding.json"
                binding_path.write_bytes(_canonical_bytes(binding))
                sso_output_dir = work / "sso"
                sso_result = build_sso_investigation(packet_zip, binding_path, sso_output_dir)
                sso_zip = (sso_output_dir / str(sso_result["artifact_file"])).resolve()
                if sso_zip.parent != sso_output_dir.resolve():
                    raise RuntimeError("SSO investigation artifact path is invalid")
                verification = verify_sso_investigation(sso_zip, packet_zip, binding_path)
                if verification.get("status") != "PASS":
                    raise RuntimeError("SSO_EVIDENCE_REPLAY_FAILED")
                packet_root = work / "verified-packet"
                _safe_extract_packet(packet_zip, packet_root)
                deterministic_verification = verify_science_packet(
                    packet_root,
                    json.loads((self.root / "config" / "quorum.json").read_text(encoding="utf-8")),
                )
                scientific_summary = {
                    "schema_version": "cloud-scientific-summary-v2",
                    "packet_id": packet_id,
                    "packet_content_sha256": packet_content_hash,
                    "deterministic_verification": deterministic_verification,
                    "sso_verification": verification,
                }
                sso_summary_bytes = _canonical_bytes(scientific_summary)
                protocol_path = self.root / "config" / "protocol_manifest.json"
                protocol_bytes = protocol_path.read_bytes()
                # Once a Cloud write begins, any later failure is transport or
                # control-plane state. Leave the lease retryable rather than
                # recording it as a scientific build failure.
                cloud_write_started = True
                artifacts = {
                    "snapshot": self.api.upload("SOURCE_SNAPSHOT", snapshot_bytes, "application/zip"),
                    "packet": self.api.upload("PACKET_ARCHIVE", packet_zip.read_bytes(), "application/zip"),
                    "packet_manifest": self.api.upload("PACKET_MANIFEST", packet_manifest_bytes, "text/plain"),
                    "sso": self.api.upload("SSO_EVIDENCE", sso_zip.read_bytes(), "application/zip"),
                    "sso_summary": self.api.upload("SSO_SUMMARY", sso_summary_bytes, "application/json"),
                    "protocol": self.api.upload("PROTOCOL_MANIFEST", protocol_bytes, "application/json"),
                }
                receipt_id = str(uuid.uuid4())
                receipt = {
                    "schema_version": "babamul-source-receipt-v1",
                    "id": receipt_id,
                    "source": "BABAMUL",
                    "survey": "ZTF",
                    "source_object_id": object_id,
                    "object_fingerprint": fingerprint,
                    "trigger_candid": candid,
                    "trigger_jd": trigger_jd,
                    "query_window_start_jd": query_start,
                    "query_window_end_jd": query_end,
                    "live_filter_version": live_filter["schema_version"],
                    "live_filter_sha256": sha256_file(filter_path),
                    "snapshot_artifact_sha256": artifacts["snapshot"],
                    "fetched_at_utc": fetched_at,
                }
                receipt_bytes = _canonical_bytes(receipt)
                artifacts["receipt"] = self.api.upload("SOURCE_RECEIPT", receipt_bytes, "application/json")
                self.api.json("POST", f"/api/v1/runner/refill-jobs/{job_id}/complete", {
                    "protocolVersion": self.protocol["analysis_protocol_version"],
                    "protocolRelease": {
                        "manifestSha256": artifacts["protocol"],
                        "pipelinePackageVersion": self.protocol["pipeline"]["version"],
                        "requiredModel": self.protocol["scientist"]["required_model"],
                        "reasoningEffort": self.protocol["scientist"]["reasoning_effort"],
                    },
                    "sourceReceipt": {
                        "id": receipt_id,
                        "sourceObjectId": object_id,
                        "objectFingerprint": fingerprint,
                        "triggerCandid": candid,
                        "triggerJd": trigger_jd,
                        "queryWindowStartJd": query_start,
                        "queryWindowEndJd": query_end,
                        "liveFilterVersion": live_filter["schema_version"],
                        "liveFilterSha256": sha256_file(filter_path),
                        "receiptArtifactSha256": artifacts["receipt"],
                        "snapshotArtifactSha256": artifacts["snapshot"],
                        "fetchedAt": fetched_at,
                    },
                    "bundle": {
                        "objectRoundId": str(uuid.uuid4()),
                        "packetId": packet_id,
                        "packetContentSha256": packet_content_hash,
                        "packetArchiveSha256": artifacts["packet"],
                        "packetManifestSha256": artifacts["packet_manifest"],
                        "ssoEvidenceSha256": artifacts["sso"],
                        "ssoSummarySha256": artifacts["sso_summary"],
                    },
                })
        except Exception as error:
            failure_code = _refill_failure_code(
                error,
                cloud_write_started=cloud_write_started,
            )
            if failure_code is not None:
                try:
                    self.api.json(
                        "POST",
                        f"/api/v1/runner/refill-jobs/{job_id}/fail",
                        {"failureCode": failure_code},
                    )
                except Exception:
                    pass
            raise

    def _validate_submission(self, job: dict[str, Any]) -> None:
        if not isinstance(job, dict):
            raise RuntimeError("validation job is invalid")
        job_id = _require_uuid(job.get("id"), "validation job")
        assignment_id = _require_uuid(job.get("assignmentId"), "assignment")
        object_round_id = _require_uuid(job.get("objectRoundId"), "object round")
        packet_id = job.get("packetId")
        if not isinstance(packet_id, str) or not PACKET_ID.fullmatch(packet_id):
            raise RuntimeError("validation packet identifier is invalid")
        packet_content_hash = job.get("packetContentSha256")
        if not isinstance(packet_content_hash, str) or not HASH.fullmatch(packet_content_hash):
            raise RuntimeError("validation packet-content hash is invalid")
        protocol_version = job.get("protocolVersion")
        if protocol_version != self.protocol["analysis_protocol_version"]:
            raise RuntimeError("validation protocol version is invalid")
        trigger_candid = job.get("triggerCandid")
        if not isinstance(trigger_candid, str) or not CANDID.fullmatch(trigger_candid):
            raise RuntimeError("validation trigger candid is invalid")
        trigger_jd = job.get("triggerJd")
        if isinstance(trigger_jd, bool) or not isinstance(trigger_jd, (int, float)) or not math.isfinite(float(trigger_jd)):
            raise RuntimeError("validation trigger Julian date is invalid")
        fingerprint_value = job.get("objectFingerprint")
        if fingerprint_value is None:
            fingerprint_value = object_fingerprint(
                self.config.object_fingerprint_key,
                source="BABAMUL",
                survey="ZTF",
                source_object_id=job.get("sourceObjectId"),
            )
        else:
            fingerprint_value = require_object_fingerprint(fingerprint_value)
        deterministic_replay_in_progress = False
        try:
            with tempfile.TemporaryDirectory(prefix=f"validation-{job_id}-", dir=self.config.work_root) as temporary:
                work = Path(temporary)
                descriptors = job.get("artifacts")
                if not isinstance(descriptors, list) or not 7 <= len(descriptors) <= 11:
                    raise RuntimeError("validation artifact set is invalid")
                base_files = {
                    "PACKET_ARCHIVE": "packet.zip",
                    "PACKET_MANIFEST": "packet-manifest.txt",
                    "SSO_EVIDENCE": "sso-evidence.zip",
                    "SSO_SUMMARY": "sso-summary.json",
                    "PROTOCOL_MANIFEST": "protocol-manifest.json",
                    "TOOL_LOG": "tool-log.json",
                }
                by_kind: dict[str, dict[str, Any]] = {}
                scientist_descriptor: dict[str, Any] | None = None
                multiwavelength_descriptors: dict[str, dict[str, Any]] = {}
                for descriptor in descriptors:
                    if not isinstance(descriptor, dict) or not isinstance(descriptor.get("kind"), str):
                        raise RuntimeError("validation artifact descriptor is invalid")
                    kind = descriptor["kind"]
                    if kind in base_files:
                        if kind in by_kind:
                            raise RuntimeError("validation artifact kind is duplicated")
                        by_kind[kind] = descriptor
                    elif kind == "SCIENTIST_SESSION":
                        if scientist_descriptor is not None or descriptor.get("role") != kind or descriptor.get("domain") is not None:
                            raise RuntimeError("scientist session descriptor is invalid")
                        scientist_descriptor = descriptor
                    elif kind == "MULTIWAVELENGTH_EVIDENCE":
                        domain = descriptor.get("domain")
                        if descriptor.get("role") != kind or domain not in MULTIWAVELENGTH_DOMAINS or domain in multiwavelength_descriptors:
                            raise RuntimeError("multiwavelength descriptor is invalid")
                        multiwavelength_descriptors[domain] = descriptor
                    else:
                        raise RuntimeError("validation artifact kind is invalid")
                if set(by_kind) != set(base_files) or scientist_descriptor is None:
                    raise RuntimeError("validation artifact set is incomplete")
                paths = {
                    kind: self.api.download(descriptor, None, work / filename)
                    for kind, filename in base_files.items()
                    for descriptor in [by_kind[kind]]
                }
                _verify_tool_log(paths["TOOL_LOG"])
                scientist_zip = self.api.download(
                    scientist_descriptor, None, work / "scientist-session.zip",
                )
                multiwavelength_paths = {
                    domain: self.api.download(
                        descriptor, None, work / f"multiwavelength-{domain.lower()}.zip",
                    )
                    for domain, descriptor in multiwavelength_descriptors.items()
                }
                bundle_kinds = {"PACKET_ARCHIVE", "PACKET_MANIFEST", "SSO_EVIDENCE", "SSO_SUMMARY", "PROTOCOL_MANIFEST"}
                bundle = {
                    "schema_version": "cloud-scientific-bundle-v2",
                    "object_round_id": object_round_id,
                    "packet_id": packet_id,
                    "packet_content_sha256": packet_content_hash,
                    "protocol_version": protocol_version,
                    "trigger_candid": trigger_candid,
                    "created_at_utc": _utc_now(),
                    "artifacts": [
                        {
                            "kind": kind,
                            "sha256": by_kind[kind]["sha256"],
                            "media_type": by_kind[kind]["mediaType"],
                            "byte_length": by_kind[kind]["byteLength"],
                        }
                        for kind in sorted(bundle_kinds)
                    ],
                }
                bundle_path = work / "bundle.json"
                bundle_path.write_bytes(_canonical_bytes(bundle))
                deterministic_replay_in_progress = True
                bundle_verification = verify_cloud_bundle(
                    bundle_path,
                    {kind: paths[kind] for kind in bundle_kinds},
                    self.root,
                )
                session_root = work / "scientist-session"
                decision_binding_path = _extract_scientist_session(scientist_zip, session_root)
                for domain, artifact_path in multiwavelength_paths.items():
                    verification = verify_multiwavelength_investigation(
                        artifact_path, paths["PACKET_ARCHIVE"], decision_binding_path,
                    )
                    if verification.get("status") != "PASS" or verification.get("artifact_sha256") != sha256_file(artifact_path):
                        raise RuntimeError(f"multiwavelength replay did not pass for {domain}")
                replay_input = {
                    "reportRoot": str(session_root),
                    "pipelineSource": str(self.root),
                    "packetArchiveFile": str(paths["PACKET_ARCHIVE"]),
                    "assignment": {
                        "assignmentId": assignment_id,
                        "packetId": packet_id,
                        "packetArchiveSha256": by_kind["PACKET_ARCHIVE"]["sha256"],
                        "protocolVersion": protocol_version,
                        "triggerCandid": trigger_candid,
                        "triggerJd": float(trigger_jd),
                        "objectFingerprint": fingerprint_value,
                    },
                    "ssoVerification": bundle_verification["sso_verification"],
                    "multiwavelength": [
                        {
                            "domain": domain,
                            "sha256": multiwavelength_descriptors[domain]["sha256"],
                            "file": str(path),
                        }
                        for domain, path in sorted(multiwavelength_paths.items())
                    ],
                }
                replay_input_path = work / "scientist-replay-input.json"
                replay_input_path.write_bytes(_canonical_bytes(replay_input))
                replay_result = _run_scientist_replay(replay_input_path)
                if replay_result.get("packet_id") != packet_id:
                    raise RuntimeError("scientist replay result is not bound to the packet")
                report_bytes = _read_bounded(
                    session_root / "scientist-report.json", SCIENTIST_REPORT_MAX_BYTES, "scientist report",
                )
                marker_bytes = _read_bounded(
                    session_root / "scientist-completion.json", SCIENTIST_COMPLETION_MAX_BYTES, "scientist completion",
                )
                deterministic_replay_in_progress = False
                report_sha = self.api.upload("CANONICAL_REPORT", report_bytes, "application/json")
                marker_sha = self.api.upload("COMPLETION_MARKER", marker_bytes, "application/json")
                self.api.json("POST", f"/api/v1/runner/validation-jobs/{job_id}/complete", {
                    "status": "ACCEPTED",
                    "validationCode": "PASS",
                    "canonicalReportSha256": report_sha,
                    "completionMarkerSha256": marker_sha,
                })
        except Exception:
            # Only a failure inside local deterministic bundle replay/finalization
            # is a scientific rejection. Cloud/R2 transport failures leave the
            # leased job to retry and must never become negative evidence.
            if deterministic_replay_in_progress:
                self.api.json("POST", f"/api/v1/runner/validation-jobs/{job_id}/complete", {
                    "status": "REJECTED",
                    "validationCode": "SCIENTIFIC_REPLAY_FAILED",
                })
            raise

    def run_forever(self) -> None:
        consecutive_failures = 0
        while True:
            try:
                outcome = self.run_once()
            except Exception as error:
                consecutive_failures += 1
                retry_seconds = min(
                    60.0,
                    self.config.poll_seconds * (2 ** min(consecutive_failures - 1, 6)),
                )
                print(json.dumps({
                    "level": "error",
                    "event": "RUNNER_ITERATION_FAILED",
                    "error_type": type(error).__name__,
                    "retry_seconds": retry_seconds,
                }, separators=(",", ":")), flush=True)
                time.sleep(retry_seconds)
                continue
            consecutive_failures = 0
            if outcome == "IDLE":
                time.sleep(self.config.poll_seconds)
