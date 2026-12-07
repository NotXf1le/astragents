from __future__ import annotations

import hashlib
import json
import math
import re
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, Callable
from urllib.parse import parse_qs, unquote, urlsplit
import httpx


@dataclass(frozen=True)
class ProviderResponse:
    provider_id: str
    request_id: str
    request: dict[str, Any]
    status_code: int
    content_type: str
    body: bytes
    started_at_utc: str
    completed_at_utc: str
    attempts: int
    transient_error_codes: tuple[str, ...]
    response_headers: dict[str, str] = field(default_factory=dict)


class ProviderUnavailable(RuntimeError):
    def __init__(self, code: str, detail: str = "", *,
                 responses: tuple[ProviderResponse, ...] = ()) -> None:
        super().__init__(detail or code)
        self.code = code
        self.detail = detail or code
        self.responses = responses


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _retryable_status(status: int) -> bool:
    return status in {408, 429} or 500 <= status <= 599


def _bounded_body(response: httpx.Response, maximum_bytes: int) -> bytes:
    declared = response.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > maximum_bytes:
                raise ProviderUnavailable("PROVIDER_RESPONSE_TOO_LARGE")
        except ValueError:
            pass
    chunks: list[bytes] = []
    size = 0
    for chunk in response.iter_bytes():
        size += len(chunk)
        if size > maximum_bytes:
            raise ProviderUnavailable("PROVIDER_RESPONSE_TOO_LARGE")
        chunks.append(chunk)
    return b"".join(chunks)


class HttpTransport:
    """Pinned-host, bounded transport with liveness-window retries.

    The liveness window is a process-safety boundary, not a scientific call budget.
    Permanent HTTP and parser errors are never retried.
    """

    def __init__(self, *, timeout_seconds: float, maximum_bytes: int,
                 retry_liveness_seconds: float, retry_initial_seconds: float,
                 retry_maximum_seconds: float) -> None:
        self.timeout_seconds = float(timeout_seconds)
        self.maximum_bytes = int(maximum_bytes)
        self.retry_liveness_seconds = float(retry_liveness_seconds)
        self.retry_initial_seconds = float(retry_initial_seconds)
        self.retry_maximum_seconds = float(retry_maximum_seconds)

    def _request_exchange(self, *, provider_id: str, request_id: str, method: str, url: str,
                          allowed_url: str, headers: dict[str, str] | None = None,
                          params: dict[str, Any] | None = None,
                          json_body: dict[str, Any] | None = None,
                          form: dict[str, Any] | None = None,
                          allow_see_other: bool = False,
                          cancelled: Callable[[], bool] = lambda: False) -> ProviderResponse:
        if url != allowed_url:
            raise ProviderUnavailable("UNPINNED_PROVIDER_URL")
        started = utc_now()
        deadline = time.monotonic() + self.retry_liveness_seconds
        backoff = self.retry_initial_seconds
        transient_errors: list[str] = []
        attempts = 0
        with httpx.Client(follow_redirects=False) as client:
            while True:
                if cancelled():
                    raise InterruptedError("multiwavelength acquisition cancelled")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ProviderUnavailable("PROVIDER_RETRY_LIVENESS_EXHAUSTED")
                # A single request must never outlive the operation-level liveness
                # boundary.  This keeps cancellation and recovery latency bounded
                # even when a retry starts immediately before the deadline.
                attempt_timeout = min(self.timeout_seconds, remaining)
                attempts += 1
                try:
                    with client.stream(
                        method, url, headers=headers, params=params, json=json_body, data=form,
                        timeout=httpx.Timeout(attempt_timeout),
                    ) as response:
                        if 300 <= response.status_code < 400:
                            if response.status_code != 303 or not allow_see_other:
                                raise ProviderUnavailable("PROVIDER_REDIRECT_FORBIDDEN")
                            location = response.headers.get("location")
                            if (not isinstance(location, str) or not location or len(location) > 2048
                                    or any(ord(character) < 32 for character in location)):
                                raise ProviderUnavailable("PROVIDER_REDIRECT_INVALID")
                            body = _bounded_body(response, self.maximum_bytes)
                            return ProviderResponse(
                                provider_id=provider_id,
                                request_id=request_id,
                                request={
                                    "method": method, "url": url, "params": params,
                                    "json": json_body, "form": form,
                                },
                                status_code=response.status_code,
                                content_type=response.headers.get("content-type", "").split(";", 1)[0].strip().lower(),
                                body=body,
                                started_at_utc=started,
                                completed_at_utc=utc_now(),
                                attempts=attempts,
                                transient_error_codes=tuple(transient_errors),
                                response_headers={"location": location},
                            )
                        if _retryable_status(response.status_code):
                            transient_errors.append(f"HTTP_{response.status_code}")
                            if time.monotonic() >= deadline:
                                raise ProviderUnavailable("PROVIDER_RETRY_LIVENESS_EXHAUSTED")
                        elif response.status_code >= 400:
                            raise ProviderUnavailable(f"PROVIDER_HTTP_{response.status_code}")
                        else:
                            body = _bounded_body(response, self.maximum_bytes)
                            return ProviderResponse(
                                provider_id=provider_id,
                                request_id=request_id,
                                request={
                                    "method": method, "url": url, "params": params,
                                    "json": json_body, "form": form,
                                },
                                status_code=response.status_code,
                                content_type=response.headers.get("content-type", "").split(";", 1)[0].strip().lower(),
                                body=body,
                                started_at_utc=started,
                                completed_at_utc=utc_now(),
                                attempts=attempts,
                                transient_error_codes=tuple(transient_errors),
                                response_headers={},
                            )
                except ProviderUnavailable:
                    raise
                except (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError) as exc:
                    transient_errors.append(type(exc).__name__.upper())
                    if time.monotonic() >= deadline:
                        raise ProviderUnavailable("PROVIDER_RETRY_LIVENESS_EXHAUSTED") from exc
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ProviderUnavailable("PROVIDER_RETRY_LIVENESS_EXHAUSTED")
                wait = min(backoff, remaining)
                until = time.monotonic() + wait
                while time.monotonic() < until:
                    if cancelled():
                        raise InterruptedError("multiwavelength acquisition cancelled")
                    time.sleep(min(0.05, max(0.0, until - time.monotonic())))
                backoff = min(self.retry_maximum_seconds, max(backoff * 2.0, self.retry_initial_seconds))

    def request(self, *, provider_id: str, request_id: str, method: str, url: str,
                allowed_url: str, headers: dict[str, str] | None = None,
                params: dict[str, Any] | None = None, json_body: dict[str, Any] | None = None,
                form: dict[str, Any] | None = None,
                cancelled: Callable[[], bool] = lambda: False) -> ProviderResponse:
        return self._request_exchange(
            provider_id=provider_id, request_id=request_id, method=method, url=url,
            allowed_url=allowed_url, headers=headers, params=params, json_body=json_body,
            form=form, cancelled=cancelled,
        )

    def request_chain(self, *, provider_id: str, request_ids: tuple[str, str], method: str,
                      url: str, allowed_url: str, headers: dict[str, str] | None,
                      params: dict[str, Any] | None,
                      maximum_redirects: int,
                      redirect_is_allowed: Callable[[str, int], bool],
                      cancelled: Callable[[], bool]) -> tuple[ProviderResponse, ...]:
        if not 1 <= maximum_redirects <= 2:
            raise ValueError("a bounded CADC chain must allow one or two redirects")
        responses: list[ProviderResponse] = []
        try:
            first = self._request_exchange(
                provider_id=provider_id, request_id=request_ids[0], method=method,
                url=url, allowed_url=allowed_url, headers=headers, params=params,
                allow_see_other=True, cancelled=cancelled,
            )
            responses.append(first)
            location = first.response_headers.get("location")
            if first.status_code != 303 or location is None or not redirect_is_allowed(location, 0):
                if isinstance(location, str):
                    responses[-1] = replace(first, response_headers={
                        "rejected_location_sha256": hashlib.sha256(location.encode("utf-8")).hexdigest(),
                    })
                raise ProviderUnavailable("PROVIDER_REDIRECT_INVALID", responses=tuple(responses))
            current = location
            for redirect_index in range(1, maximum_redirects + 1):
                result = self._request_exchange(
                    provider_id=provider_id, request_id=request_ids[1], method="GET",
                    url=current, allowed_url=current, headers=headers, params=None,
                    allow_see_other=redirect_index < maximum_redirects,
                    cancelled=cancelled,
                )
                if result.status_code == 303:
                    next_location = result.response_headers.get("location")
                    if (next_location is None
                            or not redirect_is_allowed(next_location, redirect_index)):
                        raise ProviderUnavailable("PROVIDER_REDIRECT_INVALID", responses=tuple(responses))
                    current = next_location
                    continue
                # Signed storage capabilities are validated in memory but are not
                # persisted.  The archived final response remains bound to the
                # original packet-derived logical request.
                responses.append(replace(
                    result, request_id=request_ids[1], request=first.request,
                ))
                return tuple(responses)
            raise ProviderUnavailable("PROVIDER_REDIRECT_LIMIT_EXCEEDED", responses=tuple(responses))
        except ProviderUnavailable as exc:
            partial = tuple(responses) if responses else exc.responses
            raise ProviderUnavailable(exc.code, exc.detail, responses=partial) from exc


def swift_lsxps_request_value(*, ra_deg: float, dec_deg: float, config: dict) -> dict[str, Any]:
    endpoint = config["providers"]["swift_lsxps"]["endpoint"]
    payload = {
        "APIFunc": "getSXPSUL",
        "APIVersion": config["providers"]["swift_lsxps"]["api_version"],
        "catalogue": config["providers"]["swift_lsxps"]["catalog"],
        "bands": ["total"],
        "whichData": "all",
        "timeFormat": "mjd",
        "sigma": 3.0,
        "detectionsAsRates": True,
        "skipDetections": False,
        "useCatValues": False,
        "RA": float(ra_deg),
        "Dec": float(dec_deg),
    }
    return {"method": "POST", "url": endpoint, "params": None, "json": payload, "form": None}


def swift_lsxps_request(*, ra_deg: float, dec_deg: float, config: dict,
                        transport: HttpTransport, cancelled: Callable[[], bool]) -> ProviderResponse:
    request = swift_lsxps_request_value(ra_deg=ra_deg, dec_deg=dec_deg, config=config)
    return transport.request(
        provider_id="SWIFT_LSXPS", request_id="swift_lsxps_upper_limits",
        method=request["method"], url=request["url"], allowed_url=request["url"],
        headers={"Accept": "application/json", "Content-Type": "application/json"},
        params=request["params"], json_body=request["json"], form=request["form"], cancelled=cancelled,
    )


def _tap_query_url(config: dict) -> str:
    return config["providers"]["irsa_tap"]["endpoint"]


def allwise_request_value(*, ra_deg: float, dec_deg: float, config: dict) -> dict[str, Any]:
    provider = config["providers"]["irsa_tap"]
    radius_arcsec = float(provider["allwise_local_density_radius_arcsec"])
    max_records = int(provider["maximum_rows"])
    radius_deg = radius_arcsec / 3600.0
    # IRSA TAP's DISTANCE result is already expressed in arcseconds.  Numeric
    # multiplication of its geometry result is rejected by the Oracle backend.
    distance = (
        "DISTANCE("
        f"POINT(ra,dec),POINT({float(ra_deg):.12f},{float(dec_deg):.12f})"
        ")"
    )
    columns = (
        f"{distance} AS target_distance_arcsec,"
        "designation,ra,dec,sigra,sigdec,sigradec,"
        "w1mpro,w1sigmpro,w2mpro,w2sigmpro,"
        "w3mpro,w3sigmpro,w4mpro,w4sigmpro,ph_qual,cc_flags,ext_flg,var_flg,"
        "w1mjdmin,w1mjdmax,w1mjdmean,w2mjdmin,w2mjdmax,w2mjdmean,"
        "w3mjdmin,w3mjdmax,w3mjdmean,w4mjdmin,w4mjdmax,w4mjdmean"
    )
    query = (
        f"SELECT TOP {max_records} {columns} FROM {provider['allwise_catalog']} "
        f"WHERE 1=CONTAINS(POINT('ICRS',ra,dec),"
        f"CIRCLE('ICRS',{float(ra_deg):.12f},{float(dec_deg):.12f},{radius_deg:.12f})) "
        "ORDER BY target_distance_arcsec ASC, ra ASC, dec ASC"
    )
    endpoint = _tap_query_url(config)
    return {
        "method": "GET", "url": endpoint,
        "params": {
            "REQUEST": "doQuery", "LANG": "ADQL", "QUERY": query,
            "FORMAT": "CSV", "MAXREC": str(max_records),
        },
        "json": None, "form": None,
    }


def allwise_request(*, ra_deg: float, dec_deg: float, config: dict,
                    transport: HttpTransport, cancelled: Callable[[], bool]) -> ProviderResponse:
    request = allwise_request_value(ra_deg=ra_deg, dec_deg=dec_deg, config=config)
    return transport.request(
        provider_id="IRSA_ALLWISE", request_id="irsa_allwise_local_cone",
        method=request["method"], url=request["url"], allowed_url=request["url"],
        headers={"Accept": "text/csv"},
        params=request["params"], json_body=request["json"], form=request["form"], cancelled=cancelled,
    )


def mast_galex_request_value(*, ra_deg: float, dec_deg: float, config: dict,
                             cachebreaker: str | None = None) -> dict[str, Any]:
    provider = config["providers"]["mast_caom"]
    endpoint = provider["endpoint"]
    request = {
        "service": "Mast.Caom.Cone",
        "params": {
            "ra": float(ra_deg), "dec": float(dec_deg),
            "radius": float(provider["radius_degrees"]),
        },
        "format": "json",
        "pagesize": int(provider["maximum_rows"]),
        "page": 1,
        "removenullcolumns": False,
        "cachebreaker": cachebreaker if cachebreaker is not None else utc_now(),
    }
    return {
        "method": "POST", "url": endpoint, "params": None, "json": None,
        "form": {"request": json.dumps(request, sort_keys=True, separators=(",", ":"))},
    }


def mast_galex_request(*, ra_deg: float, dec_deg: float, config: dict,
                       transport: HttpTransport, cancelled: Callable[[], bool]) -> ProviderResponse:
    request = mast_galex_request_value(ra_deg=ra_deg, dec_deg=dec_deg, config=config)
    return transport.request(
        provider_id="MAST_CAOM", request_id="mast_galex_coverage",
        method=request["method"], url=request["url"], allowed_url=request["url"],
        headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
        params=request["params"], json_body=request["json"], form=request["form"], cancelled=cancelled,
    )


_VOTABLE_NS = {"v": "http://www.ivoa.net/xml/VOTable/v1.3"}
_VLASS_OBSERVATION_ID = re.compile(r"^VLASS(?P<epoch>[1-9][0-9]*\.[0-9]+)\.[A-Za-z0-9+._-]{1,96}$")
_CADC_JOB_PATH = re.compile(r"^/argus/sync/[a-z0-9]{8,64}/run$")
_CADC_SUBSET = re.compile(r"^\[0\]\[[0-9]+:[0-9]+,[0-9]+:[0-9]+,\*,\*\]$")


def _votable_result_rows(raw: bytes, *, maximum_rows: int) -> tuple[list[dict[str, str]], bool]:
    if b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("provider VOTable declarations are forbidden")
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise ValueError("provider VOTable is malformed") from exc
    resources = [item for item in root.findall("v:RESOURCE", _VOTABLE_NS) if item.get("type") == "results"]
    if len(resources) != 1:
        raise ValueError("provider VOTable result resource is invalid")
    resource = resources[0]
    statuses = [
        (item.get("value") or "").upper()
        for item in resource.findall("v:INFO", _VOTABLE_NS)
        if item.get("name") == "QUERY_STATUS"
    ]
    if not statuses or any(item == "ERROR" for item in statuses):
        raise ValueError("provider VOTable query did not complete successfully")
    table = resource.find("v:TABLE", _VOTABLE_NS)
    if table is None:
        raise ValueError("provider VOTable table is missing")
    fields = [item.get("name") for item in table.findall("v:FIELD", _VOTABLE_NS)]
    if not fields or any(not isinstance(item, str) or not item for item in fields) or len(set(fields)) != len(fields):
        raise ValueError("provider VOTable fields are invalid")
    tabledata = table.find("v:DATA/v:TABLEDATA", _VOTABLE_NS)
    if tabledata is None:
        raise ValueError("provider VOTable must use bounded TABLEDATA serialization")
    rows: list[dict[str, str]] = []
    for raw_row in tabledata.findall("v:TR", _VOTABLE_NS):
        values = [(item.text or "").strip() for item in raw_row.findall("v:TD", _VOTABLE_NS)]
        if len(values) != len(fields):
            raise ValueError("provider VOTable row width is invalid")
        rows.append(dict(zip(fields, values, strict=True)))
        if len(rows) > maximum_rows:
            raise ValueError("provider VOTable exceeds the declared row bound")
    return rows, "OVERFLOW" in statuses


def _cadc_timestamp_mjd(value: str) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    candidate = value.strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).timestamp() / 86400.0 + 40587.0


def _finite_number(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _separation_degrees(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    ra1r, dec1r, ra2r, dec2r = map(math.radians, (ra1, dec1, ra2, dec2))
    cosine = math.sin(dec1r) * math.sin(dec2r) + math.cos(dec1r) * math.cos(dec2r) * math.cos(ra1r - ra2r)
    return math.degrees(math.acos(max(-1.0, min(1.0, cosine))))


def vlass_sia_request_value(*, ra_deg: float, dec_deg: float, config: dict) -> dict[str, Any]:
    radio = config["providers"]["radio"]
    return {
        "method": "GET",
        "url": radio["sia_endpoint"],
        "params": {
            "POS": (
                f"CIRCLE {float(ra_deg):.12f} {float(dec_deg):.12f} "
                f"{float(radio['search_radius_degrees']):.12f}"
            ),
            "COLLECTION": radio["collection"],
            "MAXREC": str(int(radio["maximum_sia_rows"])),
        },
        "json": None,
        "form": None,
    }


def vlass_datalink_request_value(*, publisher_id: str, config: dict) -> dict[str, Any]:
    return {
        "method": "GET",
        "url": config["providers"]["radio"]["datalink_endpoint"],
        "params": {"ID": publisher_id},
        "json": None,
        "form": None,
    }


def vlass_soda_request_value(*, dataset_id: str, ra_deg: float, dec_deg: float,
                             config: dict) -> dict[str, Any]:
    radio = config["providers"]["radio"]
    return {
        "method": "GET",
        "url": radio["soda_endpoint"],
        "params": {
            "ID": dataset_id,
            "CIRCLE": (
                f"{float(ra_deg):.12f} {float(dec_deg):.12f} "
                f"{float(radio['cutout_radius_arcsec']) / 3600.0:.12f}"
            ),
        },
        "json": None,
        "form": None,
    }


def vlass_data_request_value(*, dataset_id: str, subset: str,
                             config: dict) -> dict[str, Any]:
    prefix = "nrao:VLASS/"
    if not dataset_id.startswith(prefix):
        raise ValueError("VLASS dataset identifier is invalid")
    filename = dataset_id[len(prefix):]
    if not filename or "/" in filename or "\\" in filename or len(filename) > 220:
        raise ValueError("VLASS dataset filename is invalid")
    return {
        "method": "GET",
        "url": f"{config['providers']['radio']['data_endpoint']}/{filename}",
        "params": {"cutout": subset},
        "json": None,
        "form": None,
    }


def vlass_sia_redirect_is_allowed(location: str, config: dict) -> bool:
    parsed = urlsplit(location)
    return (
        parsed.scheme == "https"
        and parsed.hostname == config["providers"]["radio"]["sia_redirect_host"]
        and parsed.username is None
        and parsed.password is None
        and parsed.port in (None, 443)
        and _CADC_JOB_PATH.fullmatch(parsed.path) is not None
        and not parsed.query
        and not parsed.fragment
    )


def vlass_cutout_redirect_is_allowed(location: str, dataset_id: str, config: dict) -> bool:
    parsed = urlsplit(location)
    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
    return (
        parsed.scheme == "https"
        and parsed.hostname == config["providers"]["radio"]["cutout_redirect_host"]
        and parsed.username is None
        and parsed.password is None
        and parsed.port in (None, 443)
        and unquote(parsed.path) == f"/raven/files/{dataset_id}"
        and set(query) == {"SUB"}
        and len(query["SUB"]) == 1
        and _CADC_SUBSET.fullmatch(query["SUB"][0]) is not None
        and not parsed.fragment
    )


def vlass_soda_subset(location: str, dataset_id: str, config: dict) -> str:
    if not vlass_cutout_redirect_is_allowed(location, dataset_id, config):
        raise ValueError("VLASS SODA subset redirect is invalid")
    values = parse_qs(urlsplit(location).query, keep_blank_values=True, strict_parsing=True)["SUB"]
    return values[0]


def vlass_storage_redirect_is_allowed(location: str, dataset_id: str, config: dict) -> bool:
    parsed = urlsplit(location)
    query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
    suffix = "/" + dataset_id
    prefix = "/minoc/files/"
    if not parsed.path.startswith(prefix) or not unquote(parsed.path).endswith(suffix):
        return False
    capability = parsed.path[len(prefix):len(parsed.path) - len(suffix)]
    return (
        parsed.scheme == "https"
        and parsed.hostname == config["providers"]["radio"]["storage_redirect_host"]
        and parsed.username is None and parsed.password is None
        and parsed.port in (None, 443)
        and 64 <= len(capability) <= 4096
        and re.fullmatch(r"[A-Za-z0-9_~=.-]+", capability) is not None
        and set(query) == {"SUB"} and len(query["SUB"]) == 1
        and _CADC_SUBSET.fullmatch(query["SUB"][0]) is not None
        and not parsed.fragment
    )


def _sanitized_storage_response(response: ProviderResponse, *, location: str,
                                dataset_id: str, subset: str, config: dict) -> ProviderResponse:
    if not vlass_storage_redirect_is_allowed(location, dataset_id, config):
        raise ProviderUnavailable("PROVIDER_REDIRECT_INVALID")
    return replace(response, response_headers={
        "location_sha256": hashlib.sha256(location.encode("utf-8")).hexdigest(),
        "redirect_host": config["providers"]["radio"]["storage_redirect_host"],
        "dataset_id": dataset_id,
        "subset": subset,
    })


def selected_vlass_observations(raw: bytes, *, target_ra: float, target_dec: float,
                                trigger_mjd: float, query_started_at_utc: str,
                                config: dict) -> tuple[list[dict[str, Any]], list[str]]:
    radio = config["providers"]["radio"]
    rows, overflow = _votable_result_rows(raw, maximum_rows=int(radio["maximum_sia_rows"]))
    if overflow:
        raise ValueError("VLASS discovery result is incomplete")
    query_mjd = _cadc_timestamp_mjd(query_started_at_utc)
    if query_mjd is None:
        raise ValueError("VLASS query timestamp is invalid")
    required = {
        "obs_publisher_did", "obs_collection", "facility_name", "obs_id",
        "dataproduct_type", "calib_level", "obs_release_date", "s_ra", "s_dec",
        "t_min", "t_max", "t_exptime", "access_url", "access_format",
    }
    by_epoch: dict[str, dict[str, Any]] = {}
    overlap = False
    for row in rows:
        if not required.issubset(row):
            raise ValueError("VLASS discovery fields are incomplete")
        match = _VLASS_OBSERVATION_ID.fullmatch(row["obs_id"])
        start = _finite_number(row["t_min"])
        stop = _finite_number(row["t_max"])
        center_ra = _finite_number(row["s_ra"])
        center_dec = _finite_number(row["s_dec"])
        calibration = _finite_number(row["calib_level"])
        if (
            match is None
            or row["obs_collection"] != radio["collection"]
            or row["facility_name"] not in {"EVLA", "VLA"}
            or row["dataproduct_type"] != "image"
            or calibration is None or calibration < 2
            or start is None or stop is None or stop < start
            or center_ra is None or center_dec is None
            or not row["access_format"].startswith("application/x-votable+xml")
        ):
            continue
        publisher_id = row["obs_publisher_did"]
        expected_publisher_id = f"ivo://cadc.nrc.ca/VLASS?{row['obs_id']}/{row['obs_id']}.quicklook"
        if publisher_id != expected_publisher_id:
            continue
        access = urlsplit(row["access_url"])
        endpoint = urlsplit(radio["datalink_endpoint"])
        access_query = parse_qs(access.query, keep_blank_values=True)
        if (
            access.scheme != endpoint.scheme or access.netloc != endpoint.netloc or access.path != endpoint.path
            or set(access_query) != {"ID"} or access_query["ID"] != [publisher_id]
        ):
            continue
        provider_release_mjd = _cadc_timestamp_mjd(row["obs_release_date"])
        if stop > query_mjd + 1e-9 or (provider_release_mjd is not None and provider_release_mjd > query_mjd + 1e-9):
            continue
        epoch_id = match.group("epoch")
        candidate = {
            "epoch_id": epoch_id,
            "publisher_id": publisher_id,
            "observation_id": row["obs_id"],
            "start_mjd": start,
            "stop_mjd": stop,
            "exposure_seconds": _finite_number(row["t_exptime"]),
            # CADC exposes VLASS quicklook rows through a public DataLink, but
            # obs_release_date tracks the observation boundary in sampled rows
            # rather than a reproducible product-publication timestamp.
            "release_mjd": None,
            "tile_center_distance_degrees": _separation_degrees(
                target_ra, target_dec, center_ra, center_dec,
            ),
        }
        prior = by_epoch.get(epoch_id)
        if prior is not None:
            overlap = True
        if prior is None or (
            candidate["tile_center_distance_degrees"], candidate["observation_id"]
        ) < (
            prior["tile_center_distance_degrees"], prior["observation_id"]
        ):
            by_epoch[epoch_id] = candidate
    limitations: list[str] = []
    if overlap:
        limitations.append("VLASS_OVERLAPPING_TILES_DEDUPLICATED")
    candidates = list(by_epoch.values())
    maximum_epochs = int(radio["maximum_epochs"])
    candidates.sort(key=lambda item: (
        abs(((item["start_mjd"] + item["stop_mjd"]) / 2.0) - trigger_mjd),
        item["start_mjd"], item["observation_id"],
    ))
    if len(candidates) > maximum_epochs:
        candidates = candidates[:maximum_epochs]
        limitations.append("VLASS_EPOCHS_TRUNCATED_TO_POLICY_MAXIMUM")
    candidates.sort(key=lambda item: (item["start_mjd"], item["observation_id"]))
    if not candidates:
        limitations.append("NO_VLASS_COVERAGE_AVAILABLE_AT_QUERY")
    return candidates, limitations


def vlass_soda_descriptor(raw: bytes, *, observation_id: str, config: dict) -> dict[str, str]:
    if b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("VLASS DataLink declarations are forbidden")
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise ValueError("VLASS DataLink response is malformed") from exc
    descriptors: list[dict[str, str]] = []
    for resource in root.findall("v:RESOURCE", _VOTABLE_NS):
        params = {
            item.get("name"): item.get("value")
            for item in resource.findall("v:PARAM", _VOTABLE_NS)
            if item.get("name")
        }
        if params.get("standardID") != "ivo://ivoa.net/std/SODA#sync-1.0":
            continue
        dataset_id = None
        for group in resource.findall("v:GROUP", _VOTABLE_NS):
            if group.get("name") != "inputParams":
                continue
            for item in group.findall("v:PARAM", _VOTABLE_NS):
                if item.get("name") == "ID":
                    dataset_id = item.get("value")
        if isinstance(params.get("accessURL"), str) and isinstance(dataset_id, str):
            descriptors.append({"access_url": params["accessURL"], "dataset_id": dataset_id})
    if len(descriptors) != 1:
        raise ValueError("VLASS DataLink SODA descriptor is ambiguous")
    descriptor = descriptors[0]
    parts = observation_id.split(".", 2)
    expected_prefix = f"nrao:VLASS/{parts[0]}.{parts[1]}.ql.{parts[2]}."
    if (
        descriptor["access_url"] != config["providers"]["radio"]["soda_endpoint"]
        or not descriptor["dataset_id"].startswith(expected_prefix)
        or not descriptor["dataset_id"].endswith(".I.iter1.image.pbcor.tt0.subim.fits")
        or len(descriptor["dataset_id"]) > 256
    ):
        raise ValueError("VLASS DataLink SODA dataset is outside the pinned product contract")
    return descriptor


def vlass_epoch_key(publisher_id: str) -> str:
    return hashlib.sha256(publisher_id.encode("utf-8")).hexdigest()[:12]


def vlass_request(*, ra_deg: float, dec_deg: float, trigger_mjd: float, config: dict,
                  transport: HttpTransport, cancelled: Callable[[], bool]) -> tuple[ProviderResponse, ...]:
    sia = vlass_sia_request_value(ra_deg=ra_deg, dec_deg=dec_deg, config=config)
    try:
        responses = list(transport.request_chain(
            provider_id="RADIO_LOCAL_RMS",
            request_ids=("vlass_sia_query", "vlass_sia_result"),
            method=sia["method"], url=sia["url"], allowed_url=sia["url"],
            headers={"Accept": "application/x-votable+xml"}, params=sia["params"],
            maximum_redirects=1,
            redirect_is_allowed=lambda location, _index: vlass_sia_redirect_is_allowed(location, config),
            cancelled=cancelled,
        ))
    except ProviderUnavailable as exc:
        if exc.responses:
            return exc.responses
        raise
    try:
        observations, _limitations = selected_vlass_observations(
            responses[-1].body,
            target_ra=ra_deg, target_dec=dec_deg, trigger_mjd=trigger_mjd,
            query_started_at_utc=responses[0].started_at_utc, config=config,
        )
    except ValueError:
        return tuple(responses)
    for observation in observations:
        if cancelled():
            raise InterruptedError("multiwavelength acquisition cancelled")
        key = vlass_epoch_key(observation["publisher_id"])
        datalink = vlass_datalink_request_value(
            publisher_id=observation["publisher_id"], config=config,
        )
        try:
            datalink_response = transport.request(
                provider_id="RADIO_LOCAL_RMS", request_id=f"vlass_datalink_{key}",
                method=datalink["method"], url=datalink["url"], allowed_url=datalink["url"],
                headers={"Accept": "application/x-votable+xml"}, params=datalink["params"],
                cancelled=cancelled,
            )
        except ProviderUnavailable:
            continue
        responses.append(datalink_response)
        try:
            descriptor = vlass_soda_descriptor(
                datalink_response.body, observation_id=observation["observation_id"], config=config,
            )
        except ValueError:
            continue
        soda = vlass_soda_request_value(
            dataset_id=descriptor["dataset_id"], ra_deg=ra_deg, dec_deg=dec_deg, config=config,
        )
        try:
            soda_response = transport._request_exchange(
                provider_id="RADIO_LOCAL_RMS", request_id=f"vlass_soda_{key}",
                method=soda["method"], url=soda["url"], allowed_url=soda["url"],
                headers={"Accept": "application/fits"}, params=soda["params"],
                allow_see_other=True, cancelled=cancelled,
            )
            responses.append(soda_response)
            soda_location = soda_response.response_headers.get("location")
            if not isinstance(soda_location, str):
                continue
            subset = vlass_soda_subset(
                soda_location, descriptor["dataset_id"], config,
            )
            data_request = vlass_data_request_value(
                dataset_id=descriptor["dataset_id"], subset=subset, config=config,
            )
            cutout_responses = list(transport.request_chain(
                provider_id="RADIO_LOCAL_RMS",
                request_ids=(f"vlass_data_{key}", f"vlass_cutout_{key}"),
                method=data_request["method"], url=data_request["url"],
                allowed_url=data_request["url"], headers={"Accept": "application/fits"},
                params=data_request["params"], maximum_redirects=1,
                redirect_is_allowed=lambda location, _index, dataset_id=descriptor["dataset_id"]: (
                    vlass_storage_redirect_is_allowed(location, dataset_id, config)
                ),
                cancelled=cancelled,
            ))
            data_location = cutout_responses[0].response_headers.get("location")
            if not isinstance(data_location, str):
                continue
            cutout_responses[0] = _sanitized_storage_response(
                cutout_responses[0], location=data_location,
                dataset_id=descriptor["dataset_id"], subset=subset, config=config,
            )
            responses.extend(cutout_responses)
        except ProviderUnavailable as exc:
            partial = list(exc.responses)
            if partial:
                data_location = partial[0].response_headers.get("location")
                if isinstance(data_location, str):
                    try:
                        partial[0] = _sanitized_storage_response(
                            partial[0], location=data_location, dataset_id=descriptor["dataset_id"],
                            subset=subset, config=config,
                        )
                    except ProviderUnavailable:
                        partial[0] = replace(partial[0], response_headers={
                            "rejected_location_sha256": hashlib.sha256(data_location.encode("utf-8")).hexdigest(),
                        })
            responses.extend(partial)
        except ValueError:
            if responses and responses[-1].request_id == f"vlass_soda_{key}":
                rejected_location = responses[-1].response_headers.get("location")
                if isinstance(rejected_location, str):
                    responses[-1] = replace(responses[-1], response_headers={
                        "rejected_location_sha256": hashlib.sha256(
                            rejected_location.encode("utf-8")
                        ).hexdigest(),
                    })
            continue
    return tuple(responses)
