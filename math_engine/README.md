# LOTUS AI — Motor Matemático (Python)

Módulo científico totalmente desacoplado da interface visual e do backend web (Node.js/Express).

## Princípio Matemático Fundamental

Em sorteios justos e independentes, resultados anteriores **não alteram** a probabilidade matemática dos próximos resultados.

Este motor separa rigorosamente:
1. **Probabilidade Teórica** (combinatória exata, distribuição hipergeométrica)
2. **Frequência Histórica Descritiva** (estatística empírica sobre concursos verificados)
3. **Simulações Monte Carlo** (com semente aleatória explícita e reproduzível)
4. **Backtesting Histórico de Estratégias** (avaliação retrospectiva transparente)

## Dependências Reproduzíveis (F-04)

As dependências de runtime e desenvolvimento estão separadas e com versões exatas fixadas para Python 3.11:

- **Runtime (`requirements.txt` / `[project.dependencies]`):** `numpy`, `scipy`, `pandas`, `fastapi`, `uvicorn[standard]`, `pydantic`. Não inclui `pytest` nem `httpx`.
- **Desenvolvimento e testes (`requirements-dev.txt` / `[project.optional-dependencies].dev`):** inclui `-r requirements.txt` mais `pytest==8.3.4` e `httpx==0.28.1`.

### Instalação de Runtime (produção)

```bash
cd math_engine
python3.11 -m venv .venv
source .venv/bin/activate
pip install --no-cache-dir -r requirements.txt
```

### Instalação de Desenvolvimento / Testes

```bash
cd math_engine
python3.11 -m venv .venv
source .venv/bin/activate
pip install --no-cache-dir -r requirements-dev.txt
MATH_ENGINE_INTERNAL_TOKEN="$(openssl rand -hex 32)" pytest
```

### Geração do Lockfile com Hashes Transitivos

O container do Google AI Studio não inclui `pip` ou `uv`. No ambiente de build/CI Python com acesso ao registro PyPI, gere e versione o lockfile reproduzível:

```bash
cd math_engine
# Opção recomendada com uv:
uv lock
uv sync --frozen --no-dev   # runtime
uv sync --frozen            # desenvolvimento + testes

# Alternativa com pip-tools:
pip-compile --generate-hashes --output-file=requirements.lock pyproject.toml
pip install --require-hashes -r requirements.lock
```

## Autenticação Serviço a Serviço (F-03)

O FastAPI exige o cabeçalho dedicado `X-Lotus-Service-Token` em **todos os endpoints** (`/health`, `/v1/*`), validado em tempo constante (`hmac.compare_digest`).

- **Fail-closed:** se `MATH_ENGINE_INTERNAL_TOKEN` estiver ausente ou tiver menos de 32 caracteres, o servidor responde HTTP `503`.
- **Separação estrita:** tokens de usuário Firebase (`Authorization: Bearer ...`) nunca substituem a credencial interna de serviço.
- **Armazenamento:** gere com `openssl rand -hex 32` e injete via **Secret Manager** no Cloud Run. Nunca exponha no frontend nem versione em Git.
- **Execução local:**

```bash
export MATH_ENGINE_INTERNAL_TOKEN="$(openssl rand -hex 32)"
uvicorn app.main:app --host 127.0.0.1 --port 8001
```

### Rotação do Segredo

1. Gere um novo valor com `openssl rand -hex 32` e crie nova versão no Secret Manager.
2. Em janela de manutenção (ou implantação coordenada), atualize ambos os serviços (Node.js e Python) para a nova versão do segredo.
3. Confirme `GET /api/math/python/health` (como `admin`/`super_admin`) retornando `200`.
4. Revogue/desative a versão anterior no Secret Manager.

### Caminho Recomendado para Produção (Google Cloud Run)

Quando o serviço for implantado no Google Cloud Run:
1. Configure `--ingress=internal` no serviço Python (nenhum acesso direto pela internet/frontend).
2. Remova `allUsers` da permissão `roles/run.invoker`.
3. Conceda `roles/run.invoker` exclusivamente à Service Account do backend Node.js (princípio do menor privilégio).
4. Mantenha `MATH_ENGINE_INTERNAL_TOKEN` no Secret Manager como camada adicional ou substitua por validação OIDC (`audience` = URL exata do serviço Python) na etapa de infraestrutura.

## Limitação no Ambiente Google AI Studio

O container padrão do Google AI Studio executa Node.js (com Python 3.11.2 sem `pip`/`uv` e sem `numpy`/`scipy`/`pandas`/`fastapi`). Por isso, este motor opera como microsserviço independente via HTTP em `MATH_ENGINE_URL`.
