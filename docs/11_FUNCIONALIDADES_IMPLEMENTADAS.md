# 11. Lista de Funcionalidades Implementadas (Até Etapa 4 — Ingestão Histórica e Estatística Descritiva)

## 1. Fundação e Infraestrutura (Etapa 1)
1. **Identidade Visual e Shell Multiplataforma**: interface escura (`#0A0B0E`/`#12141A`), dourado `#D4AF37`, roxo `#7C3AED`, tipografia `JetBrains Mono` tabular, responsiva Web + PWA + Capacitor Android.
2. **Banco de Dados Cloud SQL PostgreSQL (19 Entidades)**: 14 entidades iniciais da Etapa 1 + 5 entidades de governança histórica da Etapa 4 (`dataset_versions`, `ingestion_jobs`, `ingestion_job_items`, `contest_revisions`, `data_validation_issues`), com vigência temporal estrita `[validFrom, validTo)` em `lottery_rule_versions`.
3. **Catálogo de Modalidades**: Mega-Sena e Lotofácil com regras e tarifas verificadas e ativas; Quina, Lotomania, Timemania, Dupla Sena, Dia de Sorte, Super Sete e **+Milionária** (`mais-milionaria`, adicionada na Etapa 4) em status `awaiting_rules` sem regras inventadas.
4. **Segurança & RBAC**: Firebase Auth JWT, validação Zod, Helmet, CORS, Rate Limit e trilha `audit_logs`.

## 2. Motor Matemático Especializado (Etapa 2)
- Aritmética racional exata (`Fraction`/`math.comb` em Python + `BigInt` em Node.js) para Mega-Sena e Lotofácil, separação A·B·C nas múltiplas, união exata sem falsa independência e validação estrita de modalidades no `/math_engine`.

## 3. Laboratório Avançado de Combinações (Etapa 3)
- Análise de universo restrito (Fixas/Excluídas/Livres), cálculo exato de cobertura combinatória de subconjuntos, gerador controlado com filtros/orçamento/semente e comparador de até 5 estratégias com validação completa pré-cálculo e bloqueio de deltas enganosos entre universos heterogêneos.

## 4. Ingestão Histórica, Banco de Dados e Inteligência Estatística Descritiva (Etapa 4)
1. **Proveniência e Versionamento de Datasets (`drizzle/0001_etapa4_ingestion_provenance.sql`)**:
   - `contests` enriquecido com `validation_status`, `ingestion_job_id`, `dataset_version_id`, `source_url`, `adapter_version`, `raw_content_hash`, `collected_at`, `imported_at`, `revision_count` e `extra_data`.
   - Snapshots de retificação em `contest_revisions` e checksums imutáveis em `dataset_versions`.
2. **Ingestão Multi-Fonte (`server/modules/ingestion/`)**:
   - **Adaptador Isolado CAIXA (`CaixaPortalLotteryProvider`)**: coleta explícita por concurso único, faixa, incremental ou histórico completo, com proteção SSRF (`servicebus2.caixa.gov.br` / `loterias.caixa.gov.br`), delay educado, backoff e tratamento explícito de 404/429/timeout.
   - **Importação Tabular Auditada (`TabularFileLotteryProvider`)**: suporte a **CSV** (BOM UTF-8, detecção de delimitador `;`/`,`/`\t`, datas DD/MM/AAAA e moeda brasileira) e **XLSX OOXML binário** nativo via `node:zlib` (protegido contra ZIP-bomb até 5 MB / 25 MB descomprimidos), pré-visualização e mapeamento de colunas.
   - **Integridade Histórica**: validação contra `lottery_rule_versions` ativa na `draw_date` (sem retroatividade), idempotência em duplicatas exatas, detecção de lacunas sequenciais, checkpoint para pausa/retomada (`POST /api/admin/ingestion/jobs/:id/resume`) e fila de divergências (`data_validation_issues`) sem sobrescrita silenciosa.
3. **Motor Estatístico Descritivo Python (`/math_engine/app/statistics/descriptive.py`)**:
   - Rotas `/v1/statistics/{overview,frequencies,intervals,distributions,cooccurrences,compare-periods}` integradas via `GET /api/statistics/:lotteryId/*` e `POST /api/statistics/:lotteryId/compare-periods`.
   - Frequências absolutas/relativas/resíduos z, **Teste Qui-Quadrado de aderência à uniformidade** com correção hipergeométrica finita `(N-1)/(N-m)`, regra de Cochran e referência de Bonferroni.
   - Atrasos/recência, distribuições estruturais (paridade, soma/quartis/bins, amplitude, décadas, consecutivos, terminações 0–9, metades), coocorrências (pares, trincas com trava de orçamento e dezena foco) e comparador entre 2 e 4 recortes temporais.
   - Cache estatístico versionado invalidado automaticamente após ingestão ou retificação, além de gravação opcional em `analysis_history` (`GET /api/users/analyses`).
4. **Interfaces Ativas**:
   - **Laboratório Estatístico (`StatisticsLabView.tsx`)** com 5 sub-abas e estados completos (carregando, vazio, parcial com lacunas, aguardando regras `409`, motor Python indisponível `503` sem fallback local).
   - **Central de Dados LOTUS (`DataCenterPanel.tsx` em `AdminView.tsx`)** protegida por RBAC para inventário, upload/preview/import CSV/XLSX, sync CAIXA, retomada de jobs e resolução auditada de divergências.
   - **Histórico de Concursos (`HistoryView.tsx`)** com filtros, paginação, dezenas sorteadas, detalhes de proveniência (`rawContentHash`, `prize_tiers`) e histórico de análises do usuário.
