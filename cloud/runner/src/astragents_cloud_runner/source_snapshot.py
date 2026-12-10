from __future__ import annotations

import hashlib
import json
import math
import re
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any, Callable

from astragrid_ztf.sanitize import HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION


SOURCE_SNAPSHOT_SCHEMA_VERSION = "babamul-packet-source-snapshot-v1"
SOURCE_SNAPSHOT_FORMAT_VERSION = "astragents-source-snapshot-zip-v1"
SOURCE_SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024
SOURCE_SNAPSHOT_MAX_ENTRY_BYTES = 16 * 1024 * 1024
SOURCE_SNAPSHOT_MAX_ENTRIES = 64

_HASH = re.compile(r"^[a-f0-9]{64}$")
_CANDID = re.compile(r"^[0-9]{1,32}$")
_PACKET_ID = re.compile(r"^agpkt_[a-f0-9]{16}$")
_SENSITIVE_KEYS = {
    "authorization",
    "api_token",
    "access_token",
    "refresh_token",
    "password",
    "cookie",
    "credentials",
    "secret",
}


def _sha256(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def _canonical_json(value: Any) -> bytes:
    return (
        json.dumps(
            value,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            allow_nan=False,
        )
        + "\n"
    ).encode("utf-8")


def _plain(value: Any, *, depth: int = 0) -> Any:
    """Convert a pinned provider response without truncating scientific fields."""
    if depth > 20:
        raise RuntimeError("SOURCE_SNAPSHOT_DEPTH_LIMIT_EXCEEDED")
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, str):
        if len(value.encode("utf-8")) > 1024 * 1024:
            raise RuntimeError("SOURCE_SNAPSHOT_STRING_LIMIT_EXCEEDED")
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise RuntimeError("SOURCE_SNAPSHOT_NONFINITE_NUMBER")
        return value
    if isinstance(value, (list, tuple)):
        if len(value) > 100_000:
            raise RuntimeError("SOURCE_SNAPSHOT_ARRAY_LIMIT_EXCEEDED")
        return [_plain(item, depth=depth + 1) for item in value]
    if isinstance(value, dict):
        if len(value) > 10_000:
            raise RuntimeError("SOURCE_SNAPSHOT_OBJECT_LIMIT_EXCEEDED")
        output: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise RuntimeError("SOURCE_SNAPSHOT_NON_STRING_KEY")
            if key in output:
                raise RuntimeError("SOURCE_SNAPSHOT_DUPLICATE_KEY")
            output[key] = _plain(item, depth=depth + 1)
        return output
    if hasattr(value, "model_dump"):
        return _plain(
            value.model_dump(mode="json", by_alias=True),
            depth=depth + 1,
        )
    if hasattr(value, "dict"):
        try:
            serialized = value.dict(by_alias=True)
        except TypeError:
            serialized = value.dict()
        return _plain(serialized, depth=depth + 1)
    if hasattr(value, "__dict__"):
        public = {
            key: item
            for key, item in vars(value).items()
            if isinstance(key, str) and not key.startswith("_")
        }
        return _plain(public, depth=depth + 1)
    raise RuntimeError(f"SOURCE_SNAPSHOT_UNSUPPORTED_VALUE:{type(value).__name__}")


def _value(value: Any, name: str) -> Any:
    if not isinstance(value, dict) or name not in value:
        raise RuntimeError(f"SOURCE_SNAPSHOT_FIELD_MISSING:{name}")
    return value[name]


def _reject_sensitive_content(value: Any) -> None:
    if isinstance(value, dict):
        for key, item in value.items():
            normalized = key.lower().replace("-", "_")
            if normalized in _SENSITIVE_KEYS or normalized.endswith(("_token", "_password", "_secret")):
                raise RuntimeError("SOURCE_SNAPSHOT_SENSITIVE_FIELD_REJECTED")
            _reject_sensitive_content(item)
    elif isinstance(value, list):
        for item in value:
            _reject_sensitive_content(item)
    elif isinstance(value, str) and (
        value.lower().startswith("bearer ")
        or value.startswith("ags_rt_")
    ):
        raise RuntimeError("SOURCE_SNAPSHOT_SENSITIVE_VALUE_REJECTED")


def _alert_identity(alert: Any) -> tuple[str, str, float]:
    if not isinstance(alert, dict):
        raise RuntimeError("SOURCE_SNAPSHOT_ALERT_INVALID")
    candidate = alert.get("candidate")
    if not isinstance(candidate, dict):
        raise RuntimeError("SOURCE_SNAPSHOT_ALERT_INVALID")
    object_id = alert.get("objectId", alert.get("object_id"))
    candid = alert.get("candid", candidate.get("candid"))
    jd = candidate.get("jd")
    if not isinstance(object_id, str) or not object_id:
        raise RuntimeError("SOURCE_SNAPSHOT_ALERT_IDENTITY_INVALID")
    if isinstance(jd, bool) or not isinstance(jd, (int, float)) or not math.isfinite(float(jd)):
        raise RuntimeError("SOURCE_SNAPSHOT_ALERT_IDENTITY_INVALID")
    return object_id, _canonical_candid(candid), float(jd)


def _canonical_candid(value: Any) -> str:
    if isinstance(value, bool):
        raise RuntimeError("SOURCE_SNAPSHOT_CANDID_INVALID")
    try:
        candid = str(int(value))
    except (TypeError, ValueError, OverflowError) as exc:
        raise RuntimeError("SOURCE_SNAPSHOT_CANDID_INVALID") from exc
    if not _CANDID.fullmatch(candid):
        raise RuntimeError("SOURCE_SNAPSHOT_CANDID_INVALID")
    return candid


def _cutout_bytes(value: Any, name: str) -> bytes:
    if isinstance(value, dict):
        payload = value.get(name)
    else:
        payload = getattr(value, name, None)
    if not isinstance(payload, (bytes, bytearray, memoryview)):
        raise RuntimeError(f"SOURCE_SNAPSHOT_CUTOUT_INVALID:{name}")
    output = bytes(payload)
    if not output or len(output) > SOURCE_SNAPSHOT_MAX_ENTRY_BYTES:
        raise RuntimeError(f"SOURCE_SNAPSHOT_CUTOUT_SIZE_INVALID:{name}")
    return output


def _deterministic_archive(destination: Path, entries: dict[str, bytes]) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{destination.name}.tmp")
    try:
        with zipfile.ZipFile(
            temporary,
            "w",
            compression=zipfile.ZIP_DEFLATED,
            compresslevel=9,
        ) as archive:
            for name in sorted(entries):
                info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o100644 << 16
                archive.writestr(info, entries[name])
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
    return destination


class PacketSourceRecorder:
    """Record the exact provider values consumed by one packet build."""

    def __init__(
        self,
        *,
        provider_client: tuple[Callable[..., Any], ...],
        selected_trigger_alert: Any,
        scan_windows: list[dict[str, Any]],
        query: dict[str, Any],
        fetched_at_utc: str,
    ) -> None:
        if len(provider_client) != 5:
            raise RuntimeError("SOURCE_SNAPSHOT_PROVIDER_CLIENT_INVALID")
        self._provider = provider_client
        self._selected_trigger_alert = _plain(selected_trigger_alert)
        self._scan_windows = _plain(scan_windows)
        self._query = _plain(query)
        self._fetched_at_utc = fetched_at_utc
        self._object_response: Any | None = None
        self._alerts_response: list[Any] | None = None
        self._crossmatch_response: Any | None = None
        self._cutouts: dict[str, dict[str, bytes]] = {}
        self._object_request: dict[str, Any] | None = None
        self._alerts_request: dict[str, Any] | None = None
        self._crossmatch_request: dict[str, Any] | None = None

    def provider_client(self) -> tuple[Callable[..., Any], ...]:
        get_alerts, get_cross_matches, get_cutouts, get_object, get_profile = self._provider

        def recorded_alerts(survey: str, *args: Any, **kwargs: Any) -> list[Any]:
            response = list(get_alerts(survey, *args, **kwargs))
            request = {"survey": survey, "args": _plain(list(args)), "kwargs": _plain(kwargs)}
            plain = _plain(response)
            if self._alerts_response is not None and (
                request != self._alerts_request or plain != self._alerts_response
            ):
                raise RuntimeError("SOURCE_SNAPSHOT_ALERTS_REQUEST_REPEATED_INCOHERENTLY")
            self._alerts_request = request
            self._alerts_response = plain
            return response

        def recorded_cross_matches(survey: str, *args: Any, **kwargs: Any) -> Any:
            response = get_cross_matches(survey, *args, **kwargs)
            request = {"survey": survey, "args": _plain(list(args)), "kwargs": _plain(kwargs)}
            plain = _plain(response)
            if self._crossmatch_request is not None and (
                request != self._crossmatch_request or plain != self._crossmatch_response
            ):
                raise RuntimeError("SOURCE_SNAPSHOT_CROSSMATCH_REQUEST_REPEATED_INCOHERENTLY")
            self._crossmatch_request = request
            self._crossmatch_response = plain
            return response

        def recorded_cutouts(survey: str, candid: Any, *args: Any, **kwargs: Any) -> Any:
            if survey != "ZTF" or args or kwargs:
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_REQUEST_INVALID")
            response = get_cutouts(survey, candid)
            canonical = _canonical_candid(candid)
            planes = {
                "science": _cutout_bytes(response, "cutoutScience"),
                "template": _cutout_bytes(response, "cutoutTemplate"),
                "difference": _cutout_bytes(response, "cutoutDifference"),
            }
            previous = self._cutouts.get(canonical)
            if previous is not None and previous != planes:
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_REPEATED_INCOHERENTLY")
            self._cutouts[canonical] = planes
            return response

        def recorded_object(survey: str, *args: Any, **kwargs: Any) -> Any:
            response = get_object(survey, *args, **kwargs)
            request = {"survey": survey, "args": _plain(list(args)), "kwargs": _plain(kwargs)}
            plain = _plain(response)
            if self._object_response is not None and (
                request != self._object_request or plain != self._object_response
            ):
                raise RuntimeError("SOURCE_SNAPSHOT_OBJECT_REQUEST_REPEATED_INCOHERENTLY")
            self._object_request = request
            self._object_response = plain
            return response

        return (
            recorded_alerts,
            recorded_cross_matches,
            recorded_cutouts,
            recorded_object,
            get_profile,
        )

    def write(
        self,
        destination: Path,
        *,
        packet_parameters: dict[str, Any],
        packet_id: str,
        packet_content_sha256: str,
        packet_manifest: bytes,
        packet_counts: dict[str, Any],
    ) -> Path:
        if "history_normalization" in packet_parameters and packet_parameters["history_normalization"] != HISTORY_NORMALIZATION_VERSION:
            raise RuntimeError("SOURCE_SNAPSHOT_PACKET_BUILD_INVALID")
        if self._object_response is None or self._object_request is None:
            raise RuntimeError("SOURCE_SNAPSHOT_OBJECT_RESPONSE_MISSING")
        if self._alerts_response is None or self._alerts_request is None:
            raise RuntimeError("SOURCE_SNAPSHOT_ALERTS_RESPONSE_MISSING")
        if not self._cutouts:
            raise RuntimeError("SOURCE_SNAPSHOT_CUTOUTS_MISSING")
        if not _HASH.fullmatch(packet_content_sha256):
            raise RuntimeError("SOURCE_SNAPSHOT_PACKET_HASH_INVALID")
        if _sha256(packet_manifest) != packet_content_sha256:
            raise RuntimeError("SOURCE_SNAPSHOT_PACKET_MANIFEST_INVALID")
        try:
            packet_manifest_text = packet_manifest.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise RuntimeError("SOURCE_SNAPSHOT_PACKET_MANIFEST_INVALID") from exc

        entries: dict[str, bytes] = {}
        cutout_manifest: dict[str, dict[str, dict[str, Any]]] = {}
        for candid, planes in sorted(self._cutouts.items()):
            cutout_manifest[candid] = {}
            for plane, payload in sorted(planes.items()):
                path = f"cutouts/{candid}/{plane}.fits"
                entries[path] = payload
                cutout_manifest[candid][plane] = {
                    "path": path,
                    "sha256": _sha256(payload),
                    "byte_length": len(payload),
                }

        source = {
            "schema_version": SOURCE_SNAPSHOT_SCHEMA_VERSION,
            "archive_format": SOURCE_SNAPSHOT_FORMAT_VERSION,
            "source": "BABAMUL",
            "survey": "ZTF",
            "fetched_at_utc": self._fetched_at_utc,
            "selection_query": self._query,
            "scan_windows": self._scan_windows,
            "selected_trigger_alert": self._selected_trigger_alert,
            "provider_requests": {
                "object": self._object_request,
                "alerts": self._alerts_request,
                "cross_matches": self._crossmatch_request,
            },
            "provider_responses": {
                "object": self._object_response,
                "alerts": self._alerts_response,
                "cross_matches": self._crossmatch_response,
                "cutouts": cutout_manifest,
            },
            "packet_build": {
                **_plain(packet_parameters),
                "native_astrometry_fetch": False,
                "expected_packet_id": packet_id,
                "expected_packet_content_sha256": packet_content_sha256,
                "expected_packet_manifest": packet_manifest_text,
                "expected_counts": _plain(packet_counts),
            },
        }
        _reject_sensitive_content(source)
        entries["source.json"] = _canonical_json(source)
        registry = "".join(
            f"{_sha256(payload)}  {name}\n"
            for name, payload in sorted(entries.items())
        ).encode("utf-8")
        entries["SHA256SUMS"] = registry
        total = sum(len(payload) for payload in entries.values())
        if any(len(payload) > SOURCE_SNAPSHOT_MAX_ENTRY_BYTES for payload in entries.values()):
            raise RuntimeError("SOURCE_SNAPSHOT_ENTRY_SIZE_EXCEEDED")
        if len(entries) > SOURCE_SNAPSHOT_MAX_ENTRIES or total > SOURCE_SNAPSHOT_MAX_BYTES:
            raise RuntimeError("SOURCE_SNAPSHOT_SIZE_LIMIT_EXCEEDED")
        return _deterministic_archive(destination, entries)


class PacketSourceReplay:
    def __init__(self, source: dict[str, Any], entries: dict[str, bytes]) -> None:
        self.source = source
        self.entries = entries
        self.packet_build = _value(source, "packet_build")
        responses = _value(source, "provider_responses")
        requests = _value(source, "provider_requests")
        self._object = _value(responses, "object")
        self._alerts = _value(responses, "alerts")
        self._cross_matches = responses.get("cross_matches")
        self._object_request = _value(requests, "object")
        self._alerts_request = _value(requests, "alerts")
        self._cross_request = requests.get("cross_matches")
        self._cutout_manifest = _value(responses, "cutouts")
        self._object_called = False
        self._alerts_called = False
        self._cross_called = False
        self._cutouts_called: set[str] = set()

    @staticmethod
    def _request(survey: str, args: tuple[Any, ...], kwargs: dict[str, Any]) -> dict[str, Any]:
        return {"survey": survey, "args": _plain(list(args)), "kwargs": _plain(kwargs)}

    def provider_client(self) -> tuple[Callable[..., Any], ...]:
        def replay_alerts(survey: str, *args: Any, **kwargs: Any) -> list[Any]:
            if self._request(survey, args, kwargs) != self._alerts_request:
                raise RuntimeError("SOURCE_SNAPSHOT_ALERTS_REQUEST_MISMATCH")
            self._alerts_called = True
            return list(self._alerts)

        def replay_cross_matches(survey: str, *args: Any, **kwargs: Any) -> Any:
            if self._cross_request is None or self._request(survey, args, kwargs) != self._cross_request:
                raise RuntimeError("SOURCE_SNAPSHOT_CROSSMATCH_REQUEST_MISMATCH")
            self._cross_called = True
            return self._cross_matches

        def replay_cutouts(survey: str, candid: Any, *args: Any, **kwargs: Any) -> dict[str, bytes]:
            if survey != "ZTF" or args or kwargs:
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_REQUEST_MISMATCH")
            canonical = _canonical_candid(candid)
            manifest = self._cutout_manifest.get(canonical)
            if not isinstance(manifest, dict):
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_NOT_CAPTURED")
            self._cutouts_called.add(canonical)
            return {
                "cutoutScience": self.entries[_value(_value(manifest, "science"), "path")],
                "cutoutTemplate": self.entries[_value(_value(manifest, "template"), "path")],
                "cutoutDifference": self.entries[_value(_value(manifest, "difference"), "path")],
            }

        def replay_object(survey: str, *args: Any, **kwargs: Any) -> Any:
            if self._request(survey, args, kwargs) != self._object_request:
                raise RuntimeError("SOURCE_SNAPSHOT_OBJECT_REQUEST_MISMATCH")
            self._object_called = True
            return self._object

        def no_profile(*_args: Any, **_kwargs: Any) -> Any:
            raise RuntimeError("SOURCE_SNAPSHOT_PROFILE_REQUEST_NOT_CAPTURED")

        return replay_alerts, replay_cross_matches, replay_cutouts, replay_object, no_profile

    def assert_consumed(self) -> None:
        expected_cutouts = set(self._cutout_manifest)
        if not self._object_called or not self._alerts_called:
            raise RuntimeError("SOURCE_SNAPSHOT_REQUIRED_RESPONSE_NOT_REPLAYED")
        if self._cutouts_called != expected_cutouts:
            raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_SET_NOT_REPLAYED")
        if self._cross_request is not None and not self._cross_called:
            raise RuntimeError("SOURCE_SNAPSHOT_CROSSMATCH_NOT_REPLAYED")


def load_packet_source_snapshot(path: Path) -> PacketSourceReplay:
    resolved = path.resolve()
    if not resolved.is_file() or resolved.stat().st_size > SOURCE_SNAPSHOT_MAX_BYTES:
        raise RuntimeError("SOURCE_SNAPSHOT_ARCHIVE_INVALID")
    entries: dict[str, bytes] = {}
    with zipfile.ZipFile(resolved) as archive:
        members = archive.infolist()
        if len(members) > SOURCE_SNAPSHOT_MAX_ENTRIES:
            raise RuntimeError("SOURCE_SNAPSHOT_ENTRY_LIMIT_EXCEEDED")
        total = 0
        for member in members:
            relative = PurePosixPath(member.filename.replace("\\", "/"))
            name = relative.as_posix()
            if (
                member.is_dir()
                or relative.is_absolute()
                or not relative.parts
                or ".." in relative.parts
                or name in entries
            ):
                raise RuntimeError("SOURCE_SNAPSHOT_ARCHIVE_PATH_INVALID")
            if member.file_size > SOURCE_SNAPSHOT_MAX_ENTRY_BYTES:
                raise RuntimeError("SOURCE_SNAPSHOT_ENTRY_SIZE_EXCEEDED")
            total += member.file_size
            if total > SOURCE_SNAPSHOT_MAX_BYTES:
                raise RuntimeError("SOURCE_SNAPSHOT_SIZE_LIMIT_EXCEEDED")
            payload = archive.read(member)
            if len(payload) != member.file_size:
                raise RuntimeError("SOURCE_SNAPSHOT_ENTRY_TRUNCATED")
            entries[name] = payload

    if set(entries) < {"source.json", "SHA256SUMS"}:
        raise RuntimeError("SOURCE_SNAPSHOT_REQUIRED_ENTRY_MISSING")
    try:
        registry_text = entries["SHA256SUMS"].decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RuntimeError("SOURCE_SNAPSHOT_REGISTRY_INVALID") from exc
    registry: dict[str, str] = {}
    for line in registry_text.splitlines():
        if len(line) < 67 or line[64:66] != "  ":
            raise RuntimeError("SOURCE_SNAPSHOT_REGISTRY_INVALID")
        digest, name = line[:64], line[66:]
        if not _HASH.fullmatch(digest) or name in registry:
            raise RuntimeError("SOURCE_SNAPSHOT_REGISTRY_INVALID")
        registry[name] = digest
    expected_names = set(entries) - {"SHA256SUMS"}
    if set(registry) != expected_names or list(registry) != sorted(registry):
        raise RuntimeError("SOURCE_SNAPSHOT_REGISTRY_INCOHERENT")
    for name, digest in registry.items():
        if _sha256(entries[name]) != digest:
            raise RuntimeError("SOURCE_SNAPSHOT_ENTRY_HASH_MISMATCH")

    try:
        source = json.loads(entries["source.json"].decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError("SOURCE_SNAPSHOT_MANIFEST_INVALID") from exc
    if not isinstance(source, dict):
        raise RuntimeError("SOURCE_SNAPSHOT_MANIFEST_INVALID")
    if (
        source.get("schema_version") != SOURCE_SNAPSHOT_SCHEMA_VERSION
        or source.get("archive_format") != SOURCE_SNAPSHOT_FORMAT_VERSION
        or source.get("source") != "BABAMUL"
        or source.get("survey") != "ZTF"
    ):
        raise RuntimeError("SOURCE_SNAPSHOT_VERSION_INVALID")
    build = _value(source, "packet_build")
    if not isinstance(build, dict) or build.get("native_astrometry_fetch") is not False:
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_BUILD_INVALID")
    expected_build_fields = {
        "object_id",
        "snapshot_jd",
        "trigger_candid",
        "trigger_jd_tolerance_days",
        "max_cutout_epochs",
        "history_days",
        "include_broker_scores",
        "decision_started_at_utc",
        "known_history_partial_reasons",
        "native_astrometry_fetch",
        "expected_packet_id",
        "expected_packet_content_sha256",
        "expected_packet_manifest",
        "expected_counts",
    }
    if "history_normalization" in build:
        if build["history_normalization"] != HISTORY_NORMALIZATION_VERSION:
            raise RuntimeError("SOURCE_SNAPSHOT_PACKET_BUILD_INVALID")
        expected_build_fields.add("history_normalization")
    if set(build) != expected_build_fields:
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_BUILD_INVALID")
    if (
        not isinstance(build.get("object_id"), str)
        or not build["object_id"]
        or not _CANDID.fullmatch(str(build.get("trigger_candid", "")))
        or isinstance(build.get("snapshot_jd"), bool)
        or not isinstance(build.get("snapshot_jd"), (int, float))
        or not math.isfinite(float(build["snapshot_jd"]))
        or not _PACKET_ID.fullmatch(str(build.get("expected_packet_id", "")))
        or build.get("decision_started_at_utc") != source.get("fetched_at_utc")
        or not isinstance(build.get("known_history_partial_reasons"), list)
        or not all(isinstance(item, str) for item in build["known_history_partial_reasons"])
    ):
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_BUILD_INVALID")
    if not _HASH.fullmatch(str(build.get("expected_packet_content_sha256", ""))):
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_HASH_INVALID")
    expected_packet_manifest = build.get("expected_packet_manifest")
    if (
        not isinstance(expected_packet_manifest, str)
        or _sha256(expected_packet_manifest.encode("utf-8"))
        != build["expected_packet_content_sha256"]
    ):
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_MANIFEST_INVALID")
    responses = _value(source, "provider_responses")
    selected = _value(source, "selected_trigger_alert")
    selected_object, selected_candid, selected_jd = _alert_identity(selected)
    if (
        selected_object != build["object_id"]
        or selected_candid != build["trigger_candid"]
        or abs(selected_jd - float(build["snapshot_jd"]))
        > float(build["trigger_jd_tolerance_days"])
    ):
        raise RuntimeError("SOURCE_SNAPSHOT_TRIGGER_BINDING_INVALID")
    scan_windows = _value(source, "scan_windows")
    if not isinstance(scan_windows, list) or not scan_windows:
        raise RuntimeError("SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID")
    selected_occurrences = 0
    for window in scan_windows:
        if not isinstance(window, dict):
            raise RuntimeError("SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID")
        fields = set(window)
        bounded_fields = {"start_jd", "end_jd", "alerts", "provider_alert_count", "capture_scope"}
        if fields != bounded_fields:
            raise RuntimeError("SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID")
        window_alerts = window.get("alerts")
        if not isinstance(window_alerts, list):
            raise RuntimeError("SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID")
        provider_alert_count = window.get("provider_alert_count")
        capture_scope = window.get("capture_scope")
        if (
            isinstance(provider_alert_count, bool)
            or not isinstance(provider_alert_count, int)
            or provider_alert_count < len(window_alerts)
            or capture_scope not in {"complete", "consumed_prefix"}
            or (capture_scope == "complete" and provider_alert_count != len(window_alerts))
            or (capture_scope == "consumed_prefix" and provider_alert_count <= len(window_alerts))
        ):
            raise RuntimeError("SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID")
        selected_indexes: list[int] = []
        for index, alert in enumerate(window_alerts):
            identity = _alert_identity(alert)
            if identity[:2] == (selected_object, selected_candid):
                if alert != selected:
                    raise RuntimeError("SOURCE_SNAPSHOT_TRIGGER_REPRESENTATION_MISMATCH")
                selected_indexes.append(index)
                selected_occurrences += 1
        if capture_scope == "consumed_prefix" and selected_indexes != [len(window_alerts) - 1]:
            raise RuntimeError("SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID")
    if selected_occurrences != 1:
        raise RuntimeError("SOURCE_SNAPSHOT_TRIGGER_NOT_IN_SCAN_RESPONSE")
    cutouts = _value(responses, "cutouts")
    if not isinstance(cutouts, dict) or not cutouts:
        raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID")
    referenced = {"source.json"}
    for candid, planes in cutouts.items():
        if not isinstance(candid, str) or not _CANDID.fullmatch(candid) or not isinstance(planes, dict):
            raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID")
        if set(planes) != {"science", "template", "difference"}:
            raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID")
        for plane, descriptor in planes.items():
            if not isinstance(descriptor, dict):
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID")
            member = descriptor.get("path")
            expected_path = f"cutouts/{candid}/{plane}.fits"
            if member != expected_path or member not in entries:
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID")
            payload = entries[member]
            if (
                descriptor.get("sha256") != _sha256(payload)
                or descriptor.get("byte_length") != len(payload)
            ):
                raise RuntimeError("SOURCE_SNAPSHOT_CUTOUT_HASH_MISMATCH")
            referenced.add(member)
    if expected_names != referenced:
        raise RuntimeError("SOURCE_SNAPSHOT_UNREFERENCED_ENTRY")
    _reject_sensitive_content(source)
    return PacketSourceReplay(source, entries)


def replay_packet_source_snapshot(
    snapshot_path: Path,
    *,
    output_dir: Path,
    private_output_dir: Path,
    secret: str,
) -> dict[str, Any]:
    replay = load_packet_source_snapshot(snapshot_path)
    build = replay.packet_build
    from astragrid_ztf.packet import build_packet
    from astragrid_ztf.protocol import packet_content_sha256

    result = build_packet(
        object_id=str(_value(build, "object_id")),
        output_dir=output_dir,
        private_output_dir=private_output_dir,
        snapshot_jd=float(_value(build, "snapshot_jd")),
        trigger_candid=str(_value(build, "trigger_candid")),
        trigger_jd_tolerance_days=float(_value(build, "trigger_jd_tolerance_days")),
        max_cutout_epochs=int(_value(build, "max_cutout_epochs")),
        history_days=float(_value(build, "history_days")),
        include_broker_scores=bool(_value(build, "include_broker_scores")),
        secret=secret,
        decision_started_at_utc=str(_value(build, "decision_started_at_utc")),
        known_history_partial_reasons=tuple(build.get("known_history_partial_reasons", [])),
        history_normalization=build.get("history_normalization", LEGACY_HISTORY_NORMALIZATION),
        native_astrometry_fetch=None,
        provider_client=replay.provider_client(),
    )
    replay.assert_consumed()
    packet_zip = Path(result["public_zip"])
    if result.get("packet_id") != build.get("expected_packet_id"):
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_ID_REPLAY_MISMATCH")
    if result.get("counts") != build.get("expected_counts"):
        raise RuntimeError("SOURCE_SNAPSHOT_PACKET_COUNTS_REPLAY_MISMATCH")
    if packet_content_sha256(packet_zip) != build.get("expected_packet_content_sha256"):
        from zipfile import ZipFile

        with ZipFile(packet_zip) as archive:
            actual_manifest = archive.read("SHA256SUMS").decode("utf-8")
        expected_rows = {
            line[66:]: line[:64]
            for line in str(build["expected_packet_manifest"]).splitlines()
            if len(line) >= 67
        }
        actual_rows = {
            line[66:]: line[:64]
            for line in actual_manifest.splitlines()
            if len(line) >= 67
        }
        changed = sorted(
            name
            for name in set(expected_rows) | set(actual_rows)
            if expected_rows.get(name) != actual_rows.get(name)
        )
        detail = ",".join(changed[:8]) or "manifest"
        raise RuntimeError(f"SOURCE_SNAPSHOT_PACKET_HASH_REPLAY_MISMATCH:{detail}")
    return result
