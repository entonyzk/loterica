# 01. Documento de Arquitetura — LOTUS AI

## Visão Geral
**LOTUS AI** é uma plataforma modular de inteligência matemática, estatística descritiva e simulação auditável de loterias brasileiras, projetada com uma única base de código compartilhada para **Web Responsiva**, **PWA Instalável** e **Aplicativo Android (via Capacitor)**.

## Pilares Tecnológicos (Etapas 1 a 4)
1. **Frontend Multiplataforma (React + TypeScript + Tailwind CSS v4 + VitePWA)**
   - Interface responsiva (desktop `1440px+`, tablet e mobile com navegação inferior dedicada).
   - Identidade visual escura (Preto/Grafite `#0A0B0E`/`#12141A`, destaque Dourado `#D4AF37`, secundário Roxo Tecnológico `#7C3AED`) com tipografia tabular (`JetBrains Mono`).
   - Módulos ativos: Visão Geral, Catálogo de Loterias, Laboratório Matemático, Laboratório de Combinações, **Laboratório Estatístico**, **Histórico de Concursos**, Conta e **Central de Dados LOTUS** (Admin).
   - Empacotamento PWA nativo (`vite-plugin-pwa`) e configuração pronta para Capacitor Android (`capacitor.config.ts`).

2. **Backend REST Unificado (Node.js + Express + TypeScript)**
   - API REST única servindo Web, PWA e futuro app Android.
   - Validação estrita com `zod`, proteção HTTP com `helmet`, `cors` e `express-rate-limit`.
   - Autenticação via Firebase ID Token (`firebase-admin`) com sincronização automática de usuários e controle RBAC (`user`, `analyst`, `admin`, `super_admin`).
   - **Subsistema de Ingestão Histórica (`server/modules/ingestion/`)**:
     - Arquitetura de adaptadores desacoplados (`LotteryDataProvider`): adaptador isolado para portal oficial CAIXA (`CaixaPortalLotteryProvider`) com controle de taxa, proteção SSRF e backoff, além de adaptador tabular (`TabularFileLotteryProvider`) para CSV e XLSX OOXML binário (parser nativo sem dependências vulneráveis).
     - Validação contra versões históricas de regras (`lottery_rule_versions` vigentes na `draw_date`), detecção de lacunas sequenciais, idempotência e proteção contra sobrescrita silenciosa em divergências de fonte.
   - **Cache Estatístico Versionado (`server/modules/statistics/cache.ts`)**:
     - Indexado por `(lotteryTypeId, endpoint, datasetVersionTag, queryHash)`, invalidado automaticamente após inserções ou retificações oficiais de concursos.

3. **Banco de Dados Relacional (PostgreSQL — Cloud SQL + Drizzle ORM)**
   - **19 entidades relacionais normalizadas** (14 da Etapa 1 + 5 de governança/proveniência da Etapa 4: `dataset_versions`, `ingestion_jobs`, `ingestion_job_items`, `contest_revisions`, `data_validation_issues`), com colunas de proveniência (`raw_content_hash`, `source_url`, `validation_status`, `revision_count`, `collected_at`, `imported_at`) em `contests`.
   - Pool de conexões `pg.Pool` configurado via Object Method e Drizzle ORM type-safe (`drizzle/0001_etapa4_ingestion_provenance.sql`).

4. **Motor Matemático e Estatístico Científico (`/math_engine` — Python + FastAPI + NumPy + SciPy + Pandas)**
   - Completamente isolado da interface visual e do servidor Node.js.
   - Comunica-se via contrato HTTP JSON (`MATH_ENGINE_URL`).
   - Na Etapa 4 incorpora `/math_engine/app/statistics/descriptive.py` e rotas `/v1/statistics/{overview,frequencies,intervals,distributions,cooccurrences,compare-periods}` com aritmética científica exata, teste Qui-Quadrado com correção hipergeométrica finita e fallbacks em stdlib Python 3.11.
   - Falhas ou ausência de `MATH_ENGINE_URL` retornam `503`/`504` explícitos, sem substituição local no navegador.

5. **Camada de Inteligência Artificial (`server/modules/ai/gemini-service.ts`)**
   - Integração exclusiva no servidor com `@google/genai`.
   - Restrita à explicação conceitual e síntese de relatórios já calculados. Nunca realiza cálculos probabilísticos/estatísticos nem inventa porcentagens de previsão.

## Princípio Matemático Fundamental
Em sorteios justos e independentes, resultados anteriores não alteram a probabilidade matemática dos próximos resultados ($P(E_t \mid H_{t-1}) = P(E_t)$). A plataforma separa explicitamente probabilidade teórica, estatística descritiva histórica observada, simulações Monte Carlo (Etapa 5) e backtesting (Etapa 6).
