"""Configuração compartilhada de pytest para o motor matemático (somente testes)."""

from __future__ import annotations

import os

TEST_INTERNAL_SERVICE_TOKEN = "lotus-pytest-service-token-0123456789abcdef"

os.environ.setdefault("MATH_ENGINE_INTERNAL_TOKEN", TEST_INTERNAL_SERVICE_TOKEN)
