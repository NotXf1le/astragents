from __future__ import annotations

import unittest
from unittest.mock import patch

import httpx
from babamul import config as babamul_config
from babamul.exceptions import APIError

from astragrid_ztf.babamul_io import _configure_api_base_url, retry_api_call


class RetryApiCallTests(unittest.TestCase):
    def test_retries_transient_transport_failure(self):
        attempts = 0

        def operation():
            nonlocal attempts
            attempts += 1
            if attempts < 3:
                raise httpx.ConnectError(
                    "temporary",
                    request=httpx.Request("GET", "https://example.invalid"),
                )
            return "ok"

        self.assertEqual(
            retry_api_call(operation, attempts=3, base_delay=0),
            "ok",
        )
        self.assertEqual(attempts, 3)

    def test_retries_transport_error_wrapped_by_pinned_babamul_client(self):
        attempts = 0

        def operation():
            nonlocal attempts
            attempts += 1
            if attempts < 2:
                raise APIError("Request failed: connection timed out")
            return "ok"

        self.assertEqual(retry_api_call(operation, attempts=2, base_delay=0), "ok")
        self.assertEqual(attempts, 2)

    def test_does_not_retry_non_transient_http_status(self):
        attempts = 0

        def operation():
            nonlocal attempts
            attempts += 1
            request = httpx.Request("GET", "https://example.invalid")
            response = httpx.Response(400, request=request)
            raise httpx.HTTPStatusError(
                "bad request",
                request=request,
                response=response,
            )

        with self.assertRaises(httpx.HTTPStatusError):
            retry_api_call(operation, attempts=3, base_delay=0)
        self.assertEqual(attempts, 1)


class BabamulEndpointTests(unittest.TestCase):
    def test_runner_can_select_only_the_official_backup_endpoint(self):
        original = babamul_config.API_URLS["production"]
        try:
            with patch.dict(
                "os.environ",
                {"BABAMUL_API_BASE_URL": "https://babamul.umn.edu/api/babamul/"},
            ):
                _configure_api_base_url()
            self.assertEqual(
                babamul_config.API_URLS["production"],
                "https://babamul.umn.edu/api/babamul",
            )
        finally:
            babamul_config.API_URLS["production"] = original

    def test_runner_rejects_an_untrusted_api_endpoint(self):
        with patch.dict(
            "os.environ",
            {"BABAMUL_API_BASE_URL": "https://provider.invalid/api/babamul"},
        ):
            with self.assertRaisesRegex(RuntimeError, "official Babamul API endpoint"):
                _configure_api_base_url()


if __name__ == "__main__":
    unittest.main()
