# 15. Fontes Oficiais, Proveniência e Auditoria — LOTUS AI (Etapa 4)

## 1. Catálogo de Fontes (`data_sources`)
Cada fonte registrada no PostgreSQL identifica explicitamente sua natureza e versão de adaptador:
- `CAIXA Loterias — Portal Oficial` (`caixa_portal`, `official_website`): referência documental do portal oficial.
- `CAIXA Loterias — Portal Público (Endpoint JSON sem SLA Oficial)` (`caixa_portal_api`, `official_api`, `v1.0.0`): adaptador HTTP isolado que consulta o endpoint JSON público do portal CAIXA em lotes, sujeito a instabilidades/rate limits externos, com fallback oficial via importação CSV/XLSX.
- `Importação Administrativa CSV/XLSX` (`tabular_file_import`, `file_import`, `v1.0.0`): adaptador determinístico local para importação oficial controlada pelo administrador.

## 2. Rastreabilidade por Concurso (`contests`)
Todo concurso persistido contém:
- `result_source_id`: referência à fonte de dados em `data_sources`.
- `rule_version_id`: referência à versão exata de regra estrutural vigente na `draw_date`.
- `ingestion_job_id` e `dataset_version_id`: vínculo direto com o lote e snapshot de dataset.
- `source_url` e `adapter_version`: origem exata da coleta.
- `raw_content_hash` (SHA-256): impressão digital canônica de `(lotteryCode, contestNumber, drawDate, sortedNumbers, prizeTiers)`.
- `collected_at` e `imported_at`: carimbos temporais de coleta e persistência.
- `validation_status`: elegíveis (`'valid'`, `'warning'`, `'rectified'`) e não elegíveis (`'pending_validation'`, `'divergent'`, `'rejected'`, `'invalid'`).
- `revision_count`: contador de revisões históricas do concurso.

## 3. Fluxo de Retificação, Revisão de Pendências e Cache Versionado
1. **Conflito detectado**: se uma nova coleta/importação divergir nas dezenas ou data de sorteio de um concurso já gravado, o registro original **não é alterado**; cria-se uma ocorrência `source_divergence` em `data_validation_issues`.
2. **Revisão administrativa de pendências (`POST /api/admin/ingestion/contests/:id/review-pending`)**: registros em `pending_validation` nunca entram automaticamente em estatísticas; o administrador pode aprovar (`approve_valid` ou `approve_warning`, apenas quando há fonte verificável e validação íntegra contra a regra histórica da `draw_date`) ou rejeitar (`reject`), registrando snapshot em `contest_revisions` e evento em `audit_logs`.
3. **Decisão sobre divergências (`POST /api/admin/ingestion/issues/:id/resolve`)**:
   - `keep_existing`: mantém o registro atual e encerra a ocorrência com justificativa registrada.
   - `rectify_with_incoming`: valida novamente os dados recebidos contra a regra histórica da `draw_date`, grava snapshot completo anterior e posterior em `contest_revisions` (`change_type = 'official_rectification'`), atualiza `contests`/`drawn_numbers`/`prize_tiers`, gera uma nova `dataset_versions` e registra evento em `audit_logs`.
4. **Invalidação Automática de Cache**: qualquer inserção, promoção ou retificação que altere o dataset da modalidade chama `invalidateStatisticsCache(lotteryTypeId)`, garantindo recálculo imediato sobre o novo `dataset_version_tag`.
