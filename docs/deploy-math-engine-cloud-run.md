# Deploy do Motor Matemático Python (`math_engine/`) no Google Cloud Run

Este guia documenta a implantação independente do microsserviço **LOTUS AI Math Engine** (FastAPI, NumPy, SciPy, Pandas) no **Google Cloud Run**, conforme a arquitetura definida:

- **Backend Node.js/Express:** permanece no ambiente atual do **Google AI Studio**.
- **Motor matemático Python/FastAPI:** hospedado de forma independente no **Google Cloud Run**.
- **Comunicação:** Node.js → Python exclusivamente por **HTTPS**.
- **Autenticação interna obrigatória:** cabeçalho dedicado `X-Lotus-Service-Token` validado em tempo constante (`hmac.compare_digest`) pelo middleware **fail-closed** do FastAPI em **todas** as rotas (inclusive `GET /health`). O middleware de autenticação Python não é removido nem enfraquecido.
- **Segredos:** `MATH_ENGINE_INTERNAL_TOKEN` armazenado no **Secret Manager** e disponibilizado ao backend Node.js por variável de ambiente segura do servidor (nunca com prefixo `VITE_`).
- **Separação estrita:** tokens Firebase de usuário (`Authorization: Bearer ...`) nunca substituem a credencial interna de serviço.
- **Sem CORS público:** `CORSMiddleware` não é habilitado no Python.
- **Stateless:** nenhuma dependência de arquivos locais persistentes.
- **Preservação:** nenhuma alteração nas migrations `0001–0005`, nos contratos matemáticos, no banco de dados ou nos clientes Node.js.

> **Importante:** este documento é um roteiro operacional. Nenhum recurso pago deve ser criado nem deploy executado sem aprovação explícita e conta de faturamento ativa.
>
> **Observação sobre o backend Node.js no Google AI Studio:** o funcionamento do **Preview do Google AI Studio** não comprova disponibilidade permanente do backend Node.js em produção. A forma definitiva de publicação, SLA, persistência de execução e gestão de segredos desse backend deverá ser validada separadamente.

---

## 1. Pré-requisitos no Google Cloud

1. Projeto Google Cloud criado e selecionado (`PROJECT_ID`).
2. Conta de faturamento vinculada (obrigatória para Cloud Run, Artifact Registry, Cloud Build e Secret Manager).
3. `gcloud` CLI autenticado com permissão para habilitar APIs, gerenciar segredos, construir imagens e implantar no Cloud Run.
4. Região definida (`REGION`, ex.: `us-east1` ou `southamerica-east1`).

Defina as variáveis de sessão do operador (sem segredos):

```bash
export PROJECT_ID="SEU_PROJECT_ID"
export REGION="us-east1"
export REPO="lotus-ai"
export SERVICE="lotus-math-engine"
export IMAGE_TAG="0.5.0"
export SA_NAME="lotus-math-engine-sa"
export SECRET_NAME="lotus-math-engine-internal-token"

gcloud config set project "${PROJECT_ID}"
```

---

## 2. APIs Necessárias

```bash
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com \
  secretmanager.googleapis.com
```

---

## 3. Artifact Registry

Crie um repositório Docker privado na mesma região do serviço Cloud Run:

```bash
gcloud artifacts repositories create "${REPO}" \
  --repository-format=docker \
  --location="${REGION}" \
  --description="Imagens Docker privadas do LOTUS AI"
```

---

## 4. Service Account Dedicada (Menor Privilégio)

Crie uma Service Account exclusiva para o motor matemático (não use a Compute Engine default):

```bash
gcloud iam service-accounts create "${SA_NAME}" \
  --display-name="LOTUS AI Math Engine"
```

A Service Account precisará apenas ler o segredo `MATH_ENGINE_INTERNAL_TOKEN` no Secret Manager.

---

## 5. Secret Manager e Geração Segura do Token

> **Nunca** gere, cole ou versione tokens no chat, no Git, em arquivos `.env` commitados ou no frontend (`VITE_*`).

1. Crie o segredo com replicação automática:

```bash
gcloud secrets create "${SECRET_NAME}" \
  --replication-policy="automatic"
```

2. Gere um token aleatório forte (**mínimo 32 caracteres**; recomendado 64 caracteres hexadecimais = 256 bits) diretamente na máquina segura do operador e envie via `stdin` sem gravar em disco nem no histórico do shell:

```bash
openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add "${SECRET_NAME}" --data-file=-
```

3. Conceda `roles/secretmanager.secretAccessor` exclusivamente à Service Account do motor Python (e, quando aplicável, à Service Account do backend Node.js):

```bash
gcloud secrets add-iam-policy-binding "${SECRET_NAME}" \
  --member="serviceAccount:${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

---

## 6. Build da Imagem via Cloud Build

O `math_engine/Dockerfile` usa build multi-stage baseado em `python:3.11-slim`, instala exclusivamente dependências de runtime a partir de `uv.lock` (`uv sync --frozen --no-dev --no-install-project --no-cache`), não inclui `pytest`/`httpx`/`uv` na imagem final e executa como usuário não-root (`lotus`, UID `10001`).

> **Nota sobre `uv.lock`:** o arquivo atual usa `version = 1` e `revision = 5`. Recomenda-se fixar `UV_IMAGE` por tag ou digest SHA-256 exato no CI/Cloud Build após validar a versão de `uv` disponível.

Execute o build a partir da raiz do repositório enviando somente o contexto `math_engine/`:

```bash
gcloud builds submit math_engine \
  --tag="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/${SERVICE}:${IMAGE_TAG}"
```

O `math_engine/.dockerignore` exclui `.venv/`, `tests/`, `__pycache__/`, `*.pyc`, `.env*`, `.pytest_cache/`, documentação e arquivos temporários.

---

## 7. Arquitetura de Rede Adotada (HTTPS Externo + `X-Lotus-Service-Token`)

Como o backend Node.js/Express permanece no ambiente atual do **Google AI Studio** (fora de uma VPC privada compartilhada com o serviço Cloud Run), **a configuração padrão inicial não utiliza `--ingress=internal`**.

Configuração adotada:
- **Ingresso Cloud Run:** `--ingress=all` com endpoint **HTTPS** gerenciado pelo Cloud Run.
- **Acesso na borda HTTP:** `--allow-unauthenticated` no Cloud Run exclusivamente para permitir que o backend Node.js no AI Studio alcance a URL HTTPS sem exigir geração de token OIDC (os clientes Node.js atuais não anexam `Authorization: Bearer <OIDC_ID_TOKEN>`).
- **Proteção obrigatória na aplicação:** o middleware `require_internal_service_token` do FastAPI permanece intacto, **fail-closed** (`HTTP 503` se o segredo estiver ausente ou com menos de 32 caracteres) e valida `X-Lotus-Service-Token` em tempo constante (`hmac.compare_digest`) em **todas** as rotas, incluindo `GET /health`. Chamadas sem token ou com token inválido são rejeitadas com `HTTP 401`.
- **Sem exposição ao navegador:** `MATH_ENGINE_URL` e `MATH_ENGINE_INTERNAL_TOKEN` ficam exclusivamente no servidor Node.js, e o Python mantém CORS desabilitado.

> **Evolução futura (opcional, fora desta etapa):** caso o backend Node.js seja futuramente publicado dentro do mesmo projeto/VPC Google Cloud, poderá ser avaliada a adição de `--ingress=internal` e/ou Cloud Run IAM/OIDC (`--no-allow-unauthenticated` + `roles/run.invoker`) como camada complementar, mantendo `X-Lotus-Service-Token` durante toda a transição.

> **Aviso de produção:** o funcionamento do Preview do Google AI Studio não comprova disponibilidade permanente do backend Node.js em produção; a hospedagem/publicação definitiva do Node.js deve ser validada separadamente antes de assumir operação contínua.

---

## 8. Deploy no Google Cloud Run

### Parâmetros iniciais recomendados
- **CPU / Memória**: `--cpu=2 --memory=2Gi` (compatível com `python:3.11-slim` + NumPy/SciPy/Pandas + lotes Monte Carlo).
- **Concorrência**: `--concurrency=2` (baixo de propósito; simulações Monte Carlo são CPU-bound e disputam GIL Python).
- **Timeout da requisição**: `--timeout=90` (superior ao teto atual de `60s` em `server/modules/math-bridge/client.ts`).
- **Escala**: `--min-instances=0 --max-instances=3` em homologação (para evitar cold start em produção, avalie `--min-instances=1`).
- **Porta**: o Cloud Run injeta automaticamente `PORT` (o `CMD` usa `${PORT:-8080}` com `exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1 --no-access-log`).
- **Startup Probe TCP**: **não** configure probe HTTP em `/health`, pois `/health` exige `X-Lotus-Service-Token` e não deve receber segredo em YAML de probe. Use **TCP startup probe** na porta do contêiner (`8080`).

### Comando de deploy inicial (acesso HTTPS externo + validação obrigatória de `X-Lotus-Service-Token`)

```bash
gcloud run deploy "${SERVICE}" \
  --image="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/${SERVICE}:${IMAGE_TAG}" \
  --region="${REGION}" \
  --service-account="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com" \
  --cpu=2 \
  --memory=2Gi \
  --concurrency=2 \
  --timeout=90 \
  --min-instances=0 \
  --max-instances=3 \
  --port=8080 \
  --startup-probe="tcpSocket.port=8080,initialDelaySeconds=2,periodSeconds=5,timeoutSeconds=3,failureThreshold=6" \
  --set-secrets="MATH_ENGINE_INTERNAL_TOKEN=${SECRET_NAME}:latest" \
  --ingress=all \
  --allow-unauthenticated
```

> **Segurança:** embora a borda do Cloud Run aceite HTTPS externo para alcançar o serviço a partir do Google AI Studio, nenhuma rota do FastAPI responde sem o cabeçalho `X-Lotus-Service-Token` válido. Não habilite `CORSMiddleware` nem divulgue `MATH_ENGINE_URL` ao frontend.

---

## 9. Configuração no Backend Node.js (Google AI Studio)

Configure exclusivamente como variáveis seguras de ambiente do **servidor** Node.js (nunca com prefixo `VITE_`, nunca no código ou no Git):

| Variável | Obrigatória? | Valor esperado |
| --- | :---: | --- |
| `MATH_ENGINE_URL` | Sim (para operações Python) | URL HTTPS base do serviço Cloud Run, **sem barra final** (ex.: `https://<servico>-<hash>.<regiao>.run.app`) |
| `MATH_ENGINE_INTERNAL_TOKEN` | Sim (autenticação interna) | Mesmo segredo configurado no Secret Manager (`${SECRET_NAME}`, mínimo 32 caracteres) |
| `MATH_ENGINE_TIMEOUT_MS` | Não (preservar padrão atual: **`5000`** ms; teto interno `60000` ms) | Tempo limite para `/health`, probabilidades, combinações e estatísticas |
| `MATH_ENGINE_SIMULATION_TIMEOUT_MS` | Não (preservar padrão atual: **`30000`** ms; teto interno `60000` ms) | Tempo limite para Monte Carlo e Laboratório de Cenários |

Obtenha a URL do serviço implantado com:

```bash
gcloud run services describe "${SERVICE}" --region="${REGION}" --format="value(status.url)"
```

---

## 10. Procedimento de Rotação do Segredo

1. Gere e adicione nova versão ao segredo sem exibir o valor:
   ```bash
   openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add "${SECRET_NAME}" --data-file=-
   ```
2. Em janela controlada, atualize os serviços (Python e Node.js) para carregar a nova versão (redeploy ou nova revisão apontando para o novo número de versão).
   - *Evite janelas prolongadas de divergência:* enquanto um serviço usar a versão anterior e o outro a nova, chamadas retornarão HTTP `401` no Python (convertido para `502 MATH_ENGINE_AUTH_FAILED` no Node.js).
3. Valide `GET /api/math/python/health` (como `admin` ou `super_admin`) retornando HTTP `200`.
4. Desative a versão antiga no Secret Manager:
   ```bash
   gcloud secrets versions disable <VERSAO_ANTIGA> --secret="${SECRET_NAME}"
   ```

---

## 11. Procedimento de Rollback

1. Liste as revisões disponíveis:
   ```bash
   gcloud run revisions list --service="${SERVICE}" --region="${REGION}"
   ```
2. Redirecione 100% do tráfego para a revisão estável anterior:
   ```bash
   gcloud run services update-traffic "${SERVICE}" \
     --region="${REGION}" \
     --to-revisions="<REVISAO_ANTERIOR>=100"
   ```
3. Se o rollback envolver o segredo, reative temporariamente a versão anterior no Secret Manager e valide `/api/math/python/health`.

---

## 12. Testes Pós-Deploy Obrigatórios

| Cenário | Como testar | Resultado esperado |
| --- | --- | --- |
| **Token ausente** | `curl -i "${MATH_ENGINE_URL}/health"` (sem cabeçalho `X-Lotus-Service-Token`) | HTTP `401` (`Missing internal service authentication header.`) sem segredos ou stack trace |
| **Token incorreto** | `curl -i -H "X-Lotus-Service-Token: valor-invalido-para-teste" "${MATH_ENGINE_URL}/health"` (e via proxy Node.js com token divergente) | Direto no Python: HTTP `401` (`Invalid internal service authentication credential.`). Via backend Node.js: HTTP `502 MATH_ENGINE_AUTH_FAILED` (não confundido com sessão Firebase `401`) |
| **Chamada válida (health)** | `GET /api/math/python/health` no backend Node.js autenticado como `admin`/`super_admin` | HTTP `200` com `status: "ready"` e `execution_source: "python_fastapi_engine"` |
| **Chamada válida (domínio)** | `POST /v1/probabilities/theoretical`, `/v1/probabilities/specialized`, `/v1/combinations/analyze` e `/v1/statistics/overview` via proxy Node.js | HTTP `200`, contrato Zod válido e integridade da soma racional `1/1` |
| **Timeout** | Executar chamada com `MATH_ENGINE_TIMEOUT_MS` baixo (ex.: `100` ms) em cold start ou carga pesada de simulação | HTTP `504 MATH_ENGINE_TIMEOUT` no backend Node.js, sem fallback matemático local |
| **Indisponibilidade** | Apontar temporariamente `MATH_ENGINE_URL` em ambiente de teste para endpoint inacessível ou com serviço sem tráfego/indisponível | HTTP `503 MATH_ENGINE_UNAVAILABLE` no backend Node.js, sem dados fictícios |
| **Benchmark Monte Carlo e Cenários** | Medir latência e pico de memória em `10.000`, `100.000`, `1.000.000` e `5.000.000` simulações (incluindo `scenarios/compare` com múltiplas configurações) | Confirmar adequação frente aos padrões `MATH_ENGINE_TIMEOUT_MS=5000` e `MATH_ENGINE_SIMULATION_TIMEOUT_MS=30000` (teto `60000` ms) |
| **Cold start** | Após período ocioso com `--min-instances=0`, executar `GET /api/math/python/health` | Registrar latência real; se exceder `5000` ms, avaliar ajuste de timeout ou `--min-instances=1` |

---

## 13. Auditoria de Logs

Consulte os logs estruturados sem expor tokens:

```bash
gcloud logging read \
  "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${SERVICE}\"" \
  --limit=50 --format="table(timestamp,severity,textPayload)"
```

Confirme:
- Ausência de qualquer valor de `MATH_ENGINE_INTERNAL_TOKEN` ou `Authorization` nos logs.
- Ausência de *access logs* verbosos (`--no-access-log` ativo no Uvicorn).
- Monitoramento de erros `401`, `502`, `503`, `504` e ocorrências de OOM (`Memory limit exceeded`).

---

## 14. Estimativa e Premissas de Custos (Fontes Oficiais)

Não há preços fixos inventados aqui; os valores reais dependem da região e do consumo. Base oficial Google Cloud:

- **Cloud Run** ([cloud.google.com/run/pricing](https://cloud.google.com/run/pricing)):
  - Cobrança por `vCPU-segundo`, `GiB-segundo` (arredondado para 100 ms) e volume de requisições no modo *request-based* (padrão).
  - **Always Free mensal** (agregado na conta de faturamento): **2 milhões de requisições**, **180.000 vCPU-s** e **360.000 GiB-s**.
  - Com `--min-instances=0`, não há cobrança quando ocioso (sujeito a *cold start*).
  - Com `--min-instances=1`, cobra-se CPU ociosa + RAM continuamente enquanto a instância permanecer ativa.
  - Restrição de memória/CPU ([cloud.google.com/run/docs/configuring/services/memory-limits](https://cloud.google.com/run/docs/configuring/services/memory-limits)): `2 vCPU` suportam entre `512 MiB` e `8 GiB` de RAM.
- **Secret Manager** ([cloud.google.com/secret-manager/pricing](https://cloud.google.com/secret-manager/pricing)):
  - **Always Free mensal**: até **6 versões ativas**, **10.000 operações de acesso** e **3 notificações de rotação**.
  - Acima do limite gratuito: **US$ 0,03 por 10.000 operações de acesso** e cobrança mensal prorrateada por versão ativa.
  - Injetar o segredo como variável de ambiente no startup do Cloud Run (`--set-secrets`) reduz drasticamente o número de acessos em comparação a ler o segredo por requisição.
- **Artifact Registry e Cloud Build**: exigem faturamento ativo e variam conforme armazenamento da imagem e minutos de build.
