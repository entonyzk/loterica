# 12. Lista de Funcionalidades Pendentes, Preparadas e Limitações de Ambiente

## 1. O que está preparado estruturalmente (Próximas Etapas / Aguardando Regras)
- **Modalidades com status `awaiting_rules`**: Quina, Lotomania, Timemania, Dupla Sena, Dia de Sorte, Super Sete e **+Milionária** possuem registro no catálogo PostgreSQL e especificação estrutural no registro Python (`app/models/registry.py`), porém **não possuem regras verificadas nem tarifas oficiais homologadas** — qualquer cálculo probabilístico, importação ou análise estatística por modalidade retorna `409 MODALITY_AWAITING_CONFIGURATION`.
- **Modelos combinatórios futuros (`app/models/prepared.py`)**: `multi_group_combinatorial`, `positional_columns` (Super Sete), `multi_extraction` (Dupla Sena) e `extra_field_combinatorial` (Timemania / Dia de Sorte / +Milionária) retornam **HTTP 501** (`MATH_MODEL_NOT_IMPLEMENTED`).
- **Próximas etapas do roadmap (Etapas 5+ — não iniciadas na Etapa 4)**:
  - **Etapa 5 — Simulador Monte Carlo**: simulações massivas com semente reproduzível e amostragem estatística (`POST /api/simulations`, `POST /api/analyses`).
  - **Etapa 6 — Estratégias Persistidas & Backtesting Histórico**: persistência de `strategies`, `user_bets` e execução de `backtest_runs` sobre a série histórica ingerida na Etapa 4.
  - **Etapa 7 — Relatórios Explicativos Gemini**: síntese textual assistida apenas sobre resultados já calculados pelo motor matemático/estatístico.
  - **Etapa 8 — Empacotamento Android Nativo**: projeto Android completo (`npx cap add android`), FCM e APK/AAB assinado.

## 2. O que depende de execução externa, documentação adicional ou ingestão operacional
- **Tarifas Históricas Pré-Nov/2019 (`lottery_tariff_versions`)**:
  - As regras estruturais de sorteio de Mega-Sena (desde 11/03/1996) e Lotofácil (desde 29/09/2003) estão verificadas e ativas em `lottery_rule_versions`. Contudo, as tarifas comerciais anteriores a nov/2019 registradas em `lottery_tariff_versions` permanecem explicitamente com `is_verified = false` (`simple_bet_price_cents = null`) para não inventar valores históricos sem portaria documental cadastrada.
- **Série Histórica Real em Produção (Banco Inicial Limpo)**:
  - A infraestrutura de ingestão (portal CAIXA + CSV/XLSX), proveniência e análise estatística está implementada e homologada, porém nenhum dado de sorteio real é pré-populado ou fabricado no repositório. A carga inicial das séries históricas deve ser executada pelo administrador na **Central de Dados LOTUS** (`Admin -> Central de Dados`).
- **Microsserviço Python FastAPI (`MATH_ENGINE_URL`)**:
  - Os cálculos por modalidade, combinações e estatística descritiva (`/api/statistics/*`) dependem do microsserviço `/math_engine` ativo na URL configurada em `MATH_ENGINE_URL` (executando com `fastapi`, `pydantic`, `uvicorn`, `numpy`, `scipy`, `pandas`).
  - Na ausência de `MATH_ENGINE_URL`, o backend retorna `503 MATH_ENGINE_UNAVAILABLE` (ou `504 MATH_ENGINE_TIMEOUT`) e a interface exibe o aviso explícito sem improvisar cálculos locais.
- **Endpoint JSON do Portal CAIXA (`source_type = 'official_portal_endpoint'`, sem SLA Oficial)**:
  - O endpoint JSON utilizado pelo portal da CAIXA não possui contrato REST público formal nem SLA oficial documentado; falhas de rede, bloqueio de CDN/WAF, `429` ou timeouts podem ocorrer em determinados ambientes. O adaptador pausa no concurso exato interrompido para retomada incremental, tendo como fluxo oficial garantido o download das planilhas e importação auditada via **CSV/XLSX** (`file_import`) na Central de Dados.

## 3. Limitações do Container de Desenvolvimento Local
- O container atual do workspace possui `/usr/bin/python3` (Python 3.11.2) apenas com a biblioteca padrão Python (sem `pip`, `pytest`, `fastapi`, `pydantic`, `numpy`, `scipy` ou `pandas` instalados globalmente).
- Portanto, os testes puros de estatística (`math_engine/tests/test_etapa4_statistics.py`) são executados diretamente via `python3` stdlib (com precisão validada em relação aos valores teóricos de referência), enquanto a suíte `TestClient`/`pytest` com `fastapi`/`pydantic` requer o ambiente Docker/venv com `math_engine/requirements.txt`.
- No lado Node.js/PostgreSQL, a suíte `tests/integration/ingestion-statistics-db.test.ts` exercita de ponta a ponta o servidor Express real, o Cloud SQL PostgreSQL real e uma ponte HTTP local que invoca diretamente o código Python `/math_engine/app/statistics/descriptive.py`.
