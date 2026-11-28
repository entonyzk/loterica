# 10. Plano de Testes — LOTUS AI

## Separação de Suítes e Execução Reproduzível

1. **Verificação Estática e Compilação**
   - `npm run lint` (`tsc --noEmit` em `strict: true`): valida contratos TypeScript entre Drizzle, Express e React.
   - `npm run build` (`vite build`): gera bundle de produção e Service Worker PWA (`sw.js` + `manifest.webmanifest`).
   - `python3 -m compileall -q math_engine`: verifica sintaxe de todos os módulos Python.

2. **Testes Unitários Independentes (`npm run test:unit` -> `tests/unit/`)**
   Executam sem dependência de PostgreSQL ou Firebase, reproduzíveis em qualquer ambiente local ou CI:
   - `tests/unit/math-precision.test.ts`: referências combinatórias exatas, frações simplificadas, eventos impossíveis e validação de integridade Node/Python.
   - `tests/unit/combinations-math.test.ts`: combinações, fixas/excluídas, cobertura exata, gerador e comparador de estratégias.
   - `tests/unit/security-cors.test.ts`: Helmet CSP, política CORS, OpenAPI 3.1, validação Zod (`400`) e rotas planejadas (`501`).
   - `tests/unit/ui-responsive.test.tsx`: navegação desktop/mobile com `safe-area`, Laboratório Matemático e vigência temporal.
   - `tests/unit/ingestion-validation.test.ts` *(Etapa 4)*:
     - Parsing CSV (BOM UTF-8, delimitador `;`/`,`, formato brasileiro de data e moeda).
     - Parsing binário `.xlsx` OOXML real via `zlib` e rejeição de arquivos inválidos/corrompidos.
     - Adaptador CAIXA isolado: normalização JSON, HTTP 404 (`null`), HTTP 429 (`RATE_LIMITED`), timeout e bloqueio SSRF.
     - Validação contra versão histórica de regra vigente na data do sorteio (sem retroatividade), rejeição de dezenas repetidas/fora do universo/`awaiting_rules` e detecção de lacunas sequenciais.
   - `tests/unit/statistics-ui.test.tsx` *(Etapa 4)*:
     - `StatisticsLabView` em estados vazio, parcial, completo, coocorrências com dezena foco, comparador de períodos e erro `503 MATH_ENGINE_UNAVAILABLE` sem fallback local.
     - `AdminView` + `DataCenterPanel`: bloqueio RBAC para não-administradores e renderização completa para `admin`.
     - `HistoryView`: listagem paginada com dezenas, detalhes de proveniência (`rawContentHash`, faixas de premiação) e histórico do usuário.

3. **Testes de Integração com Banco e Autenticação (`npm run test:integration` -> `tests/integration/`)**
   Configuração sequencial (`vitest.config.ts` com `fileParallelism: false`) para evitar condições de corrida em tabelas compartilhadas:
   - `tests/integration/api-db.test.ts`: catálogo PostgreSQL, vigência temporal, cálculos no banco, Auth JWT, isolamento entre contas (`403`) e RBAC.
   - `tests/integration/ingestion-statistics-db.test.ts` *(Etapa 4)*:
     - Importação transacional em lote CSV + XLSX binário real, idempotência na reimportação, pausa por limite e retomada via `checkpoint_state`.
     - Detecção de divergência de fonte sem sobrescrita silenciosa, resolução administrativa com criação de `contest_revisions`, incremento de `dataset_versions` e invalidação automática do cache estatístico.
     - Comunicação real Node.js `/api/statistics/*` -> HTTP -> motor estatístico Python (`/math_engine/app/statistics/descriptive.py`) -> cache versionado -> persistência em `analysis_history`.
     - Limpeza integral de dados de teste em `afterAll`.

4. **Testes Python Científicos (`/math_engine/tests/`)**
   - `math_engine/tests/test_math_engine.py`: combinatória exata, distribuições especializadas, laboratório de combinações e contratos FastAPI.
   - `math_engine/tests/test_etapa4_statistics.py` *(Etapa 4)*: frequências, teste Qui-Quadrado com correção hipergeométrica finita e valores de referência, regra de Cochran, intervalos/atrasos, distribuições estruturais, coocorrências e comparador de períodos (executável tanto via `pytest` quanto diretamente via `python3 math_engine/tests/test_etapa4_statistics.py`).
