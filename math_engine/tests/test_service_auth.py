"""Testes de autenticação serviço a serviço Node.js -> Python FastAPI (F-03).

Executa com:
- `python3 -m unittest tests/test_service_auth.py` (apenas stdlib Python, sem FastAPI)
- `pytest tests/test_service_auth.py` (inclui testes HTTP FastAPI quando instalado)
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.core.service_auth import (  # noqa: E402
    MIN_SERVICE_TOKEN_LENGTH,
    SERVICE_TOKEN_HEADER,
    verify_service_token_headers,
)

VALID_TEST_TOKEN = "lotus-test-service-token-0123456789abcdef"


class ServiceAuthHelperTests(unittest.TestCase):
    def test_accepts_valid_service_token_case_insensitive_header(self):
        ok, status, detail = verify_service_token_headers(
            {"X-Lotus-Service-Token": VALID_TEST_TOKEN},
            configured_token=VALID_TEST_TOKEN,
        )
        self.assertTrue(ok)
        self.assertEqual(status, 200)
        self.assertEqual(detail, "")

        ok_lower, status_lower, _ = verify_service_token_headers(
            {SERVICE_TOKEN_HEADER: VALID_TEST_TOKEN},
            configured_token=VALID_TEST_TOKEN,
        )
        self.assertTrue(ok_lower)
        self.assertEqual(status_lower, 200)

    def test_rejects_missing_service_token(self):
        ok, status, detail = verify_service_token_headers(
            {},
            configured_token=VALID_TEST_TOKEN,
        )
        self.assertFalse(ok)
        self.assertEqual(status, 401)
        self.assertNotIn(VALID_TEST_TOKEN, detail)

    def test_rejects_invalid_service_token_without_leaking_secret(self):
        wrong = "wrong-service-token-0123456789abcdef0000"
        ok, status, detail = verify_service_token_headers(
            {"X-Lotus-Service-Token": wrong},
            configured_token=VALID_TEST_TOKEN,
        )
        self.assertFalse(ok)
        self.assertEqual(status, 401)
        self.assertNotIn(VALID_TEST_TOKEN, detail)
        self.assertNotIn(wrong, detail)

    def test_rejects_firebase_authorization_bearer_as_substitute(self):
        ok, status, detail = verify_service_token_headers(
            {"Authorization": f"Bearer {VALID_TEST_TOKEN}"},
            configured_token=VALID_TEST_TOKEN,
        )
        self.assertFalse(ok)
        self.assertEqual(status, 401)
        self.assertNotIn(VALID_TEST_TOKEN, detail)

    def test_fail_closed_when_server_token_missing_or_short(self):
        ok_missing, status_missing, _ = verify_service_token_headers(
            {"X-Lotus-Service-Token": VALID_TEST_TOKEN},
            configured_token="",
        )
        self.assertFalse(ok_missing)
        self.assertEqual(status_missing, 503)

        short = "a" * (MIN_SERVICE_TOKEN_LENGTH - 1)
        ok_short, status_short, detail_short = verify_service_token_headers(
            {"X-Lotus-Service-Token": short},
            configured_token=short,
        )
        self.assertFalse(ok_short)
        self.assertEqual(status_short, 503)
        self.assertNotIn(short, detail_short)


try:
    from fastapi.testclient import TestClient as _FastApiTestClient  # noqa: F401
    _HAS_FASTAPI_TESTCLIENT = True
except ImportError:
    _HAS_FASTAPI_TESTCLIENT = False


class ServiceAuthFastApiMiddlewareTests(unittest.TestCase):
    @unittest.skipUnless(
        _HAS_FASTAPI_TESTCLIENT,
        "FastAPI/TestClient (httpx) não estão instalados neste ambiente.",
    )
    def test_fastapi_middleware_enforces_service_token(self):
        from fastapi.testclient import TestClient

        prev = os.environ.get("MATH_ENGINE_INTERNAL_TOKEN")
        try:
            os.environ["MATH_ENGINE_INTERNAL_TOKEN"] = VALID_TEST_TOKEN
            from app.main import app

            client = TestClient(app)

            # Sem cabeçalho de serviço -> 401
            self.assertEqual(client.get("/health").status_code, 401)
            self.assertEqual(
                client.post(
                    "/v1/probabilities/theoretical",
                    json={
                        "lottery_code": "mega-sena",
                        "universe_size": 60,
                        "drawn_count": 6,
                        "chosen_count": 6,
                    },
                ).status_code,
                401,
            )

            # Token Firebase em Authorization não substitui credencial interna -> 401
            self.assertEqual(
                client.get(
                    "/health",
                    headers={"Authorization": f"Bearer {VALID_TEST_TOKEN}"},
                ).status_code,
                401,
            )

            # Credencial incorreta -> 401
            self.assertEqual(
                client.get(
                    "/health",
                    headers={"X-Lotus-Service-Token": "invalid-credential-0123456789abcdef"},
                ).status_code,
                401,
            )

            # Credencial válida -> 200
            ok_res = client.get(
                "/health",
                headers={"X-Lotus-Service-Token": VALID_TEST_TOKEN},
            )
            self.assertEqual(ok_res.status_code, 200)

            # Fail-closed quando servidor perde configuração -> 503
            os.environ.pop("MATH_ENGINE_INTERNAL_TOKEN", None)
            self.assertEqual(
                client.get(
                    "/health",
                    headers={"X-Lotus-Service-Token": VALID_TEST_TOKEN},
                ).status_code,
                503,
            )
        finally:
            if prev is None:
                os.environ.pop("MATH_ENGINE_INTERNAL_TOKEN", None)
            else:
                os.environ["MATH_ENGINE_INTERNAL_TOKEN"] = prev


if __name__ == "__main__":
    unittest.main()
