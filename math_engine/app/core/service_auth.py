"""Autenticação serviço a serviço Node.js -> Python FastAPI (F-03).

Utiliza segredo compartilhado forte via variável de ambiente `MATH_ENGINE_INTERNAL_TOKEN`
(injetado via Secret Manager em produção) no cabeçalho dedicado `X-Lotus-Service-Token`.

Regras de segurança:
- Fail-closed: recusa tráfego com HTTP 503 se o segredo não estiver configurado ou for curto demais.
- Comparação em tempo constante via `hmac.compare_digest`.
- Nunca aceita token Firebase (`Authorization: Bearer ...`) como substituto.
- Nunca registra o valor do segredo em respostas ou logs.
"""

from __future__ import annotations

import hmac
import os
from typing import Mapping, Optional, Tuple

SERVICE_TOKEN_HEADER = "x-lotus-service-token"
SERVICE_TOKEN_ENV_VAR = "MATH_ENGINE_INTERNAL_TOKEN"
MIN_SERVICE_TOKEN_LENGTH = 32


def verify_service_token_headers(
    headers: Mapping[str, str],
    configured_token: Optional[str] = None,
) -> Tuple[bool, int, str]:
    """Valida a credencial serviço a serviço presente nos cabeçalhos HTTP.

    Retorna `(ok, status_code, detail)`.
    """
    raw_expected = configured_token if configured_token is not None else os.getenv(SERVICE_TOKEN_ENV_VAR)
    expected = (raw_expected or "").strip()

    if len(expected) < MIN_SERVICE_TOKEN_LENGTH:
        return (False, 503, "Service authentication is not configured.")

    # Busca case-insensitive pelo cabeçalho dedicado (ignora Authorization/Firebase).
    provided = ""
    for key, value in headers.items():
        if key.lower() == SERVICE_TOKEN_HEADER:
            provided = (value or "").strip()
            break

    if not provided:
        return (False, 401, "Missing internal service authentication header.")

    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        return (False, 401, "Invalid internal service authentication credential.")

    return (True, 200, "")
