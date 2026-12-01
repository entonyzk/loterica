# 04. Documentação das APIs e Contratos REST

A especificação **OpenAPI 3.1** completa e viva pode ser obtida diretamente no servidor em:
`GET /api/docs/openapi.json`

## Autenticação e Cabeçalhos
Rotas privadas exigem token JWT emitido pelo Firebase Authentication:
```http
Authorization: Bearer <FIREBASE_ID_TOKEN>
```

## Padrão de Erros
```json
{
  "error": "VALIDATION_ERROR",
  "message": "Parâmetros de consulta inválidos.",
  "details": [{ "path": "limit", "message": "Expected number" }]
}
```
Códigos padronizados: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED / INVALID_TOKEN`, `403 FORBIDDEN / ACCOUNT_SUSPENDED`, `404 NOT_FOUND`, `409 MODALITY_AWAITING_CONFIGURATION`, `422 MATH_ENGINE_VALIDATION_ERROR`, `429 RATE_LIMIT_EXCEEDED`, `500 DATABASE_ERROR`, `501 NOT_IMPLEMENTED`, `502 MATH_ENGINE_INTEGRITY_ERROR`, `503 MATH_ENGINE_UNAVAILABLE`, `504 MATH_ENGINE_TIMEOUT`.

## Endpoints Implementados (Etapas 1 a 4)

### Fundação, Catálogo e Concursos
| Método | Rota | Autenticação | Descrição |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Pública | Status da API, etapa atual, axioma e saúde do motor Python/Gemini |
| `GET` | `/api/docs/openapi.json` | Pública | Documento OpenAPI 3.1 completo |
| `GET` | `/api/lotteries` | Pública | Lista modalidades, `activeRuleSummary` (estrutural), `activeTariffSummary` (exclusivo de `lottery_tariff_versions`) e eventos especiais (filtro `?status=`) |
| `GET` | `/api/lotteries/:id` | Pública | Detalhes de modalidade, versões estruturais (`ruleVersions`) e tarifárias (`tariffVersions`) vigentes (`?referenceDate=`) |
| `GET` | `/api/contests` | Pública | Lista paginada (`page`, `limit`, `lotteryId`, `contestNumber`) com `statusBreakdown` (elegíveis vs excluídos) |
| `GET` | `/api/contests/:id` | Pública | Detalhes completos do concurso, `drawnNumbers`, `prizeTiers`, hash bruto e origem |

### Motor Matemático e Laboratório de Combinações (Etapas 2–3)
| Método | Rota | Autenticação | Descrição |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/math/python/health` | Pública | Saúde do microsserviço Python FastAPI |
| `POST` | `/api/math/local/theoretical` | Pública | Distribuição hipergeométrica em Node.js (`BigInt`) |
| `POST` | `/api/math/local/specialized` | Pública | Análise especializada local (auditoria/referência) |
| `POST` | `/api/math/python/theoretical` | Pública | Distribuição teórica via motor Python |
| `POST` | `/api/math/python/specialized` | Pública | Análise especializada Mega-Sena/Lotofácil via Python |
| `POST` | `/api/math/python/combinations/analyze` | Pública | Análise de universo restrito, fixas/excluídas e orçamento via Python |
| `POST` | `/api/math/python/combinations/coverage` | Pública | Cobertura combinatória exata via Python |
| `POST` | `/api/math/python/combinations/generate` | Pública | Geração controlada de combinações via Python |
| `POST` | `/api/math/python/combinations/compare` | Pública | Comparação entre até 5 estratégias via Python |

### Estatística Descritiva Histórica (Etapa 4)
| Método | Rota | Autenticação | Descrição |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/statistics/:lotteryId` | Pública (Opcional JWT para `saveToHistory`) | Visão consolidada descritiva apenas sobre concursos elegíveis (`valid`, `warning`, `rectified` + `ruleVersionId`), com `dataset_status_breakdown` |
| `GET` | `/api/statistics/:lotteryId/frequencies` | Pública (Opcional JWT) | Frequências absolutas/relativas e teste Qui-Quadrado |
| `GET` | `/api/statistics/:lotteryId/intervals` | Pública (Opcional JWT) | Atrasos, recência e intervalos entre ocorrências |
| `GET` | `/api/statistics/:lotteryId/distributions` | Pública (Opcional JWT) | Paridade, soma, amplitude, décadas, consecutivos e terminações |
| `GET` | `/api/statistics/:lotteryId/cooccurrences` | Pública (Opcional JWT) | Pares, trincas e associações de dezena foco (`focusNumber`) |
| `POST` | `/api/statistics/:lotteryId/compare-periods` | Pública (Opcional JWT) | Comparação descritiva entre 2 e 4 recortes históricos (allowlist estrita) |

### Usuários e Administração / Central de Dados (RBAC)
| Método | Rota | Autenticação | Descrição |
| :--- | :--- | :--- | :--- |
| `GET/PATCH` | `/api/users/profile` | Bearer JWT | Perfil sincronizado em `users` e contadores de atividade |
| `GET` | `/api/users/:userId/profile` | Bearer JWT | Consulta isolada do próprio perfil (`403` para outro ID) |
| `GET` | `/api/users/analyses` | Bearer JWT | Histórico de análises estatísticas salvas em `analysis_history` |
| `GET` | `/api/admin/data-sources` | Bearer JWT + Admin | Lista fontes cadastradas |
| `GET` | `/api/admin/audit-logs` | Bearer JWT + Admin | Consulta logs administrativos |
| `GET` | `/api/admin/ingestion/overview` | Bearer JWT + Admin | Inventário histórico por modalidade (elegíveis vs pendentes/divergentes/rejeitados), datasets e fontes |
| `GET` | `/api/admin/ingestion/jobs` | Bearer JWT + Admin | Histórico de jobs de ingestão, intervalos e checkpoints |
| `GET` | `/api/admin/ingestion/quality` | Bearer JWT + Admin | Divergências, lacunas e ocorrências de validação |
| `GET` | `/api/admin/ingestion/pending` | Bearer JWT + Admin | Lista concursos em `pending_validation` aguardando revisão manual |
| `GET` | `/api/admin/ingestion/revisions` | Bearer JWT + Admin | Histórico de revisões de concursos (`contest_revisions`) |
| `POST` | `/api/admin/ingestion/preview` | Bearer JWT + Admin | Pré-visualização e detecção de colunas CSV/XLSX |
| `POST` | `/api/admin/ingestion/import` | Bearer JWT + Admin | Importação transacional em lote de arquivos CSV/XLSX |
| `POST` | `/api/admin/ingestion/sync` | Bearer JWT + Admin | Sincronização em lotes via endpoint JSON público do portal CAIXA (`skipExisting`, `autoDrainBatches`, `maxBatchSize`) |
| `POST` | `/api/admin/ingestion/jobs/:id/pause` | Bearer JWT + Admin | Pausa job em execução |
| `POST` | `/api/admin/ingestion/jobs/:id/resume` | Bearer JWT + Admin | Retoma job pausado a partir do `checkpoint_state.nextContestNumber` |
| `POST` | `/api/admin/ingestion/contests/:id/review-pending` | Bearer JWT + Admin | Aprova (`approve_valid` / `approve_warning` exigindo fonte e regra histórica) ou rejeita (`reject`) concurso `pending_validation` |
| `POST` | `/api/admin/ingestion/issues/:id/resolve` | Bearer JWT + Admin | Resolve divergência (`keep_existing`, `rectify_with_incoming`, `ignore`) |

## Endpoints Planejados (Retornam `501 NOT_IMPLEMENTED`)

| Método | Rota | Etapa Prevista | Descrição |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/analyses` | Etapa 5 | Submissão de análises avançadas/simulação |
| `POST` | `/api/simulations` | Etapa 5 | Submissão de simulação Monte Carlo com `randomSeed` |
