# 15. Fontes Oficiais, Proveniência e Auditoria — LOTUS AI (Etapa 4)

## 1. Catálogo de Fontes (`data_sources`)
Cada fonte registrada no PostgreSQL identifica explicitamente sua natureza, `source_type` e versão de adaptador:
- **Portal oficial da CAIXA**: `Loterias Caixa — Portal Oficial` (`adapter_key: caixa_portal`, `source_type: official_portal`) — referência documental oficial do portal institucional da Caixa Econômica Federal.
- **Adaptador do endpoint JSON do portal**: `CAIXA Loterias — Endpoint JSON do Portal (Adaptador Isolado)` (`adapter_key: caixa_portal_api`, `source_type: official_portal_endpoint`, `v1.0.0`) — adaptador HTTP isolado que consulta o endpoint JSON utilizado pelo portal oficial da CAIXA em lotes. **Não** possui contrato REST público formal nem SLA oficial documentado (não é classificado como `official_api`), estando sujeito a rate limits/WAF externos e complementado pela importação tabular oficial.
- **Importação administrativa CSV/XLSX**: `Importação Administrativa CSV/XLSX` (`adapter_key: tabular_file_import`, `source_type: file_import`, `v1.0.0`) — adaptador determinístico local para importação oficial controlada pelo administrador.

> Compatibilidade de histórico: registros legados do adaptador JSON (`adapter_key = 'caixa_portal_api'`) previamente gravados como `official_api` em `data_sources` são reclassificados in-place para `official_portal_endpoint` preservando IDs e toda a trilha de proveniência (`result_source_id`, `ingestion_jobs.data_source_id`). Registros legados manuais não vinculados ao adaptador (`adapter_key = 'manual'`) são isolados como `legacy_unverified` para que nenhuma outra fonte seja classificada incorretamente como endpoint do portal CAIXA.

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
