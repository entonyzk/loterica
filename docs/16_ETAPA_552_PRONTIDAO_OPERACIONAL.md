# LOTUS AI — Etapa 5.5.2 — Especificação de Prontidão Operacional

**Status:** proposta para revisão — Fase 1 (especificação)  
**Base:** `main` no commit `29166b0ac9334a70d49f3a69258abde8e4ee0a7e`  
**Restrição:** documentação somente. Nenhum código, schema, migration, credencial, dado ou serviço de produção será alterado.

## 1. Objetivo e enquadramento

Esta proposta define a Etapa 5.5.2 como **prontidão operacional e homologação integrada** da arquitetura implementada nas Etapas 5.4 e 5.5.1. Não presume que serviços estejam implantados nem que migrations 0004/0005 tenham sido executadas em produção.

## 2. Estado conhecido e limites da evidência

A homologação GitHub Actions/PR #2 comprova suites automatizadas em runner efêmero com PostgreSQL 15. O workflow:
- cria banco de teste isolado e utiliza exclusivamente variáveis `TEST_SQL_*`;
- aplica schema de teste, runner 0004 (A → B → C) e SQL 0005 no banco efêmero;
- executa suites Express/PostgreSQL e verificações estáticas;
- usa mock de `adminAuth.verifyIdToken` nas suites que exercitam autenticação;
- usa stub HTTP controlado em `simulations-flow.test.ts` quando o motor Python live não está disponível;
- configura PostgreSQL efêmero com autenticação `trust` em loopback, não comprovando autenticação SCRAM por senha.

CI verde **não** comprova Firebase real, comunicação Node → Python em Cloud Run, rede/IAM/segredos de produção, persistência em Cloud SQL real, backups restauráveis, agendamento operacional da retenção ou execução segura das migrations no banco de produção.

`docs/12_FUNCIONALIDADES_PENDENTES.md` ainda descreve etapas antigas como futuras. Atualizar esse documento somente após confirmar estados reais; não converter itens não verificados em funcionalidades concluídas.

## 3. Escopo proposto

### Fase 1 — Especificação (este documento)
Registrar arquitetura-alvo, limites de evidência, riscos, gates e critérios de aceite. Nenhuma alteração de runtime ou banco.

### Fase 2 — Inventário e auditoria de ambiente
- Identificar ambientes efetivamente existentes (desenvolvimento, homologação e produção), proprietários, regiões, projetos, serviços e URLs, sem expor segredos.
- Verificar configuração por metadados de `MATH_ENGINE_URL`, token de serviço, variáveis Node, Firebase, Cloud SQL, CORS, IAM e Secret Manager.
- Confirmar que Node.js permanece no ambiente escolhido pelo proprietário e que o motor Python é destinado ao Cloud Run; não presumir que preview do AI Studio seja hospedagem persistente.
- Conferir saúde, versões, limites, timeouts, ingress/egress, identidade de serviço e conectividade privada.
- Registrar evidência redigida, sem tokens, DSNs, senhas ou dados pessoais.

### Fase 3 — Homologação integrada isolada
Executar somente em projeto/banco de homologação descartável ou cópia sanitizada:
1. Firebase real → API Node;
2. Node → FastAPI real, autenticado por token de serviço e sem acesso direto do navegador ao motor;
3. consulta de regras/tarifas verificadas e bloqueio explícito de modalidade sem configuração;
4. execução Monte Carlo/Scenario Lab com semente, resposta validada e assinatura reproduzível;
5. gravação, leitura, paginação, comparação e isolamento entre usuários;
6. idempotência, conflitos, quota, RBAC e recibos;
7. retenção: expiração → exclusão lógica → quarentena de 30 dias → purga, com auditoria;
8. logs sanitizados, métricas, alertas, timeouts e recuperação após falha.

Separar chamadas reais de mocks. Stub/mock deve ser identificado e nunca contado como evidência de integração real.

### Fase 4 — Ensaio de migração e recuperação
- Obter inventário e contagens do banco-alvo sem mutação.
- Validar backup/PITR e restaurar em instância isolada.
- Ensaiar migrations 0004 (runner A → B → C) e 0005 em clone/cópia sanitizada com PostgreSQL compatível.
- Medir duração, locks, espaço, progresso/checkpoints, retomada, idempotência e abort.
- Verificar dados legados, NULLs, duplicidades, FKs e elegibilidade de retenção antes da etapa C.
- Produzir plano de mudança e rollback. Não executar em produção nesta fase.

### Fase 5 — Gate formal de produção
Produção somente após aprovação explícita do inventário, integração real, backup/restauração, ensaio de migrations, janela de manutenção, rollback, monitoramento, segurança e responsáveis. A autorização de produção deve ser separada e explícita.

## 4. Fora do escopo

- Não implementar tabelas, colunas, índices, endpoints ou dependências.
- Não alterar migrations 0001–0005, schema Drizzle, contratos aprovados ou `DB_TEST_GUARD`.
- Não executar migrations, seed, backfill, purge ou limpeza em produção.
- Não alterar credenciais, IAM, firewall, ingress, DNS, CORS ou Secret Manager.
- Não publicar, reiniciar ou escalar serviços.
- Não declarar produção pronta com base apenas em CI.
- Não iniciar Etapa 6 (estratégias/backtesting), Etapa 7 (Gemini) ou empacotamento Android.

## 5. Critérios de aceite

| ID | Critério | Evidência exigida |
|---|---|---|
| 552-01 | Ambientes e responsáveis identificados | Inventário revisado, sem segredos |
| 552-02 | Firebase real autentica chamadas ao Node | Relatório HTTP com tokens omitidos |
| 552-03 | Node alcança FastAPI real com autenticação serviço-a-serviço | Logs correlacionados e respostas sanitizadas |
| 552-04 | Cloud SQL de homologação usa privilégio mínimo | Verificação de role e conectividade |
| 552-05 | Fluxo completo de simulação funciona | Execução, persistência, leitura e isolamento |
| 552-06 | Retenção e auditoria funcionam em homologação | Execução controlada e registros |
| 552-07 | Backup foi restaurado em ambiente isolado | Relatório de restauração e integridade |
| 552-08 | Migrations 0004/0005 ensaiadas em clone | Logs, duração, contagens e retomada |
| 552-09 | Monitoramento e recuperação definidos | Alertas testados, runbook e responsáveis |
| 552-10 | Gate de produção e autorização separados | Aprovação explícita registrada |

Cada critério recebe **APROVADO**, **REPROVADO** ou **NÃO VERIFICADO**. Ausência de evidência significa NÃO VERIFICADO.

## 6. Riscos e controles

- **Dados legados inesperados:** bloquear etapa C até relatório de NULLs, duplicidades e incompatibilidades.
- **Perda de dados:** backup e restauração comprovada antes de qualquer mudança.
- **Falsa evidência por mocks:** classificar testes como unitários, integração simulada ou integração real.
- **Segredos:** nunca anexar tokens, DSNs, senhas, headers de autenticação ou dumps pessoais.
- **Retenção destrutiva:** testar com dados sintéticos; não executar purge de produção.
- **Indisponibilidade do motor:** validar timeout, 503/504, retry controlado e ausência de fallback matemático local.
- **AI Studio:** distinguir preview/desenvolvimento de serviço backend persistente.

## 7. Entregáveis

1. Inventário de ambientes e matriz de evidências.
2. Relatório de auditoria de configuração e segurança.
3. Relatório de homologação integrada, identificando chamadas reais e simuladas.
4. Relatório de backup/restauração e ensaio das migrations.
5. Runbook de implantação, rollback, monitoramento e incidentes.
6. Checklist final do gate de produção.

## 8. Decisões pendentes antes da Fase 2

- Confirmar ambiente oficial de homologação e se há projeto GCP separado da produção.
- Confirmar onde o backend Node está hospedado hoje; não tratar AI Studio Preview como produção sem evidência.
- Confirmar Cloud SQL de homologação e política de backup/PITR.
- Definir quem autoriza janela de manutenção e migrations em produção.

## 9. Parecer da Fase 1

**Proposta tecnicamente definida, aguardando revisão/aprovação.** Aprovar este documento autoriza somente o início do inventário/auditoria da Fase 2. Não autoriza mudanças de infraestrutura, migrations, deploy ou operações destrutivas.

Documento de planejamento. Atualizar situação operacional somente com evidências verificáveis coletadas nas fases seguintes.
