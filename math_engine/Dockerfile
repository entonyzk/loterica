# syntax=docker/dockerfile:1

# Imagem do uv parametrizável para permitir fixação por tag/digest no CI/Cloud Build.
# O uv.lock atual utiliza version = 1 e revision = 5; use uma versão compatível do uv.
ARG UV_IMAGE=ghcr.io/astral-sh/uv:latest
FROM ${UV_IMAGE} AS uv_bin

# ------------------------------------------------------------------------------
# Estágio 1: Builder — resolve e instala exclusivamente dependências de runtime
# ------------------------------------------------------------------------------
FROM python:3.11-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /app

COPY --from=uv_bin /uv /bin/uv

# Copia apenas manifestos de dependência para maximizar cache de camada.
COPY pyproject.toml uv.lock ./

# --frozen: falha se uv.lock divergir de pyproject.toml.
# --no-dev: exclui pytest e httpx da imagem de produção.
# --no-install-project: evita depender de README.md / build wheel do pacote raiz;
# o código em /app/app é copiado no estágio final e executado via `uvicorn app.main:app`.
RUN uv sync --frozen --no-dev --no-install-project --no-cache

# ------------------------------------------------------------------------------
# Estágio 2: Runtime — imagem mínima, usuário não-root, sem uv/pip/dev deps
# ------------------------------------------------------------------------------
FROM python:3.11-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH" \
    PORT=8080

# Cria grupo e usuário não-root sem shell interativo.
RUN groupadd --system --gid 10001 lotus \
    && useradd --system --uid 10001 --gid lotus --home-dir /app --no-create-home --shell /usr/sbin/nologin lotus

WORKDIR /app

# Copia exclusivamente o virtualenv de runtime e o código da aplicação.
COPY --from=builder --chown=lotus:lotus /app/.venv /app/.venv
COPY --chown=lotus:lotus app ./app

USER lotus

EXPOSE 8080

# Usa exec para repassar SIGTERM diretamente ao Uvicorn (shutdown gracioso no Cloud Run).
# Respeita a variável PORT injetada pelo Cloud Run com fallback local 8080.
# Mantém 1 worker inicial (ajustar junto a CPU/memória/concorrência após benchmark).
# --no-access-log evita registro desnecessário de metadados de requisições.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1 --no-access-log"]
