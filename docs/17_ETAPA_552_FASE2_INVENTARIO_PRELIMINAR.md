# LOTUS AI — Etapa 5.5.2 — Fase 2
## Inventário preliminar baseado no repositório

**Status:** auditoria estática parcial; evidências de infraestrutura ao vivo ainda não coletadas.  
**Base analisada:** `main` após integração do PR #3, commit `119875f502e8a257d37a75c2d5a24aae42e38425`.  
**Escopo desta rodada:** leitura de documentação e arquivos versionados. Nenhum serviço, projeto cloud, banco ou segredo foi acessado ou alterado.

## 1. Inventário encontrado no código/documentação

| Componente | Evidência versionada | Resultado preliminar |
|---|---|---|
| Frontend Web/PWA | React, TypeScript, Vite; scripts em `package.json` | Configuração de build presente; hospedagem efetiva não verificada |
| API Node.js/Express | `server.ts`, `package.json`, `.env.example` | Runtime e variáveis documentados; localização de hospedagem real não verificada |
| Motor Python | `math_engine/`, Dockerfile e guia Cloud Run | Imagem e procedimento documentados; serviço Cloud Run real não verificado |
| Firebase Auth | `firebase-applet-config.json`, `firebase-admin` e documentação | Projeto referenciado como `seventh-flare-wn50x`; autenticação real e configuração de provedores não verificadas |
| PostgreSQL/Cloud SQL | Drizzle, migrations 0001–0005 e documentos | Arquitetura Cloud SQL descrita; instância, região, versão, backups e conectividade reais não verificados |
| Segredos | `.env.example` e guia Cloud Run | Nomes de variáveis documentados; Secret Manager e injeção efetiva não verificados |
| CI PostgreSQL | `.github/workflows/lotus-postgres-551c.yml` | Execução do PR #3 concluiu com sucesso; runner CI não representa infraestrutura de produção |

## 2. Divergências e pontos que exigem confirmação

### 2.1 Hospedagem do Node.js — divergência documental

- `docs/07_PLANO_HOSPEDAGEM.md` descreve a API Node.js no Cloud Run.
- `docs/deploy-math-engine-cloud-run.md` registra a decisão operacional de manter Node.js no ambiente atual do Google AI Studio e hospedar o motor Python no Cloud Run.
- A preferência de arquitetura registrada para o projeto é manter o Node.js no ambiente atual do Google AI Studio.

**Classificação:** PENDENTE DE CONFIRMAÇÃO OPERACIONAL. Esta auditoria não altera a decisão registrada nem assume que AI Studio Preview seja hospedagem persistente de produção.

### 2.2 Projeto e recursos Google Cloud

- O plano de hospedagem cita o identificador `ai-studio-457ef956` e região `us-east1` para Cloud SQL.
- O guia de deploy Python usa variáveis de exemplo `PROJECT_ID` e `REGION`; não comprova que Artifact Registry, Cloud Build, Secret Manager ou Cloud Run tenham sido criados.
- Não há nesta auditoria evidência ao vivo de instância Cloud SQL, serviço Cloud Run, revisão ativa, URL, Service Account, VPC ou política de backup/PITR.

**Classificação:** NÃO VERIFICADO.

### 2.3 Acesso ao motor Python

O guia define HTTPS e autenticação de serviço por `X-Lotus-Service-Token`, com validação fail-closed no FastAPI. Também descreve ingresso Cloud Run `all` e `allow-unauthenticated`, compensados por autenticação na aplicação.

**Risco a validar:** a borda do serviço aceita tráfego externo; é necessário confirmar que todas as rotas, inclusive health, exigem token válido, que não há exposição do segredo ao navegador/logs e que a política de invocação corresponde à decisão de segurança. Não foi realizado teste de rede ou endpoint nesta rodada.

### 2.4 Configuração de ambiente

O `.env.example` documenta:
- `MATH_ENGINE_URL` vazio por padrão;
- `MATH_ENGINE_INTERNAL_TOKEN` vazio por padrão;
- timeouts de 5.000 ms e 30.000 ms;
- variáveis `SQL_*` injetadas pelo ambiente de runtime;
- variáveis `TEST_SQL_*` separadas para testes.

Isso descreve defaults e nomes, não prova valores configurados em qualquer ambiente. Não coletar nem anexar valores de segredos.

## 3. Matriz inicial dos critérios 552

| Critério | Estado | Justificativa |
|---|---|---|
| 552-01 Ambientes e responsáveis identificados | PARCIAL / NÃO VERIFICADO | Arquitetura documentada; projetos, ambientes reais, proprietários e responsáveis ainda não confirmados |
| 552-02 Firebase real autentica Node | NÃO VERIFICADO | Há integração implementada e testes com mocks; falta evidência de autenticação real em homologação |
| 552-03 Node alcança FastAPI real autenticado | NÃO VERIFICADO | Guia e bridge existem; falta chamada real com logs correlacionados |
| 552-04 Cloud SQL com privilégio mínimo | NÃO VERIFICADO | Separação de usuários documentada; role e instância reais não inspecionadas |
| 552-05 Fluxo integrado de simulação | NÃO VERIFICADO | CI cobre testes; parte do fluxo de integração usa stub quando motor live não está disponível |
| 552-06 Retenção e auditoria em homologação | NÃO VERIFICADO | Código/testes existem; execução real e agendamento não foram comprovados |
| 552-07 Backup restaurado isoladamente | NÃO VERIFICADO | Nenhuma evidência de backup/PITR ou restauração recebida |
| 552-08 Migrations 0004/0005 ensaiadas em clone | PARCIAL | CI executa em PostgreSQL efêmero; não substitui ensaio em clone representativo com volume/dados legados |
| 552-09 Monitoramento e recuperação | NÃO VERIFICADO | Guia de logs e alertas descrito; monitores, alertas e runbook operacional não foram testados |
| 552-10 Gate de produção e autorização | PENDENTE | Não há autorização de produção nesta fase |

## 4. Evidências necessárias para concluir a auditoria de ambiente

Fornecer apenas metadados ou capturas de tela com valores sensíveis ocultos:

1. **Google AI Studio:** tela de implantação/ambiente que mostre se o backend Node está apenas em Preview ou publicado em serviço persistente; ocultar todas as variáveis e segredos.
2. **Google Cloud — Cloud Run:** lista de serviços e detalhes não sensíveis do serviço Python (região, status, URL, ingress, autenticação, CPU/memória/timeout, Service Account e revisão ativa). Não mostrar valores de secrets.
3. **Google Cloud — Cloud SQL:** nome lógico da instância, região, versão PostgreSQL, estado, conectividade (IP privado/público ou connector), backups/PITR habilitados e política de retenção. Ocultar IPs públicos, nomes de usuário e dados de conexão se preferir.
4. **Secret Manager:** somente nomes dos segredos, estado/versões ativas e principals autorizados; nunca revelar payload.
5. **Firebase Console:** projeto selecionado, Authentication habilitado e provedores ativos; não enviar tokens, chaves privadas ou credenciais de service account.
6. **Responsáveis:** quem administra homologação, banco e janela de mudança.

## 5. Proteções mantidas

- Nenhum segredo, token, senha, DSN ou valor de variável foi copiado para este documento.
- Nenhum teste foi executado contra produção.
- Nenhum recurso Google Cloud foi criado, alterado, reiniciado ou excluído.
- Nenhuma migration, seed, backfill, purge ou deploy foi executado.
- Nenhuma migration 0001–0005, schema, contrato matemático ou `DB_TEST_GUARD` foi alterado.
- Resultados ausentes permanecem como **NÃO VERIFICADO**, não como aprovados.

## 6. Parecer desta rodada

**Fase 2 iniciada — inventário estático parcial concluído.** A auditoria operacional ao vivo está bloqueada pela ausência de acesso conectado aos ambientes Google Cloud/AI Studio e pela falta de evidências sanitizadas. A conexão Firebase pode ser habilitada para apoiar a verificação de Authentication; ela não substitui a auditoria Cloud Run/Cloud SQL.

Próximo gate: confirmar a hospedagem real do Node e coletar metadados sanitizados dos recursos GCP antes de qualquer homologação integrada.
