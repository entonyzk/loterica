import { buildSanitizedMathEngineHealth } from './config/environment-diagnostics.ts';
import { MATHEMATICAL_INDEPENDENCE_AXIOM } from './modules/math-bridge/client.ts';
import { isGeminiConfigured } from './modules/ai/gemini-service.ts';

export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'LOTUS AI REST API',
      version: '5.5.1-stage5.5',
      description:
        'Contratos REST da plataforma LOTUS AI (Etapa 5.5.1 — Ingestão Histórica, Estatística Descritiva, Motor Monte Carlo, Laboratório de Cenários e Histórico Persistente). Rotas implementadas e rotas legadas descontinuadas (501) estão explicitamente distinguidas via `x-lotus-status` e `deprecated`.',
    },
    servers: [
      {
        url: '/',
        description: 'Servidor unificado (Web + PWA + Capacitor Android)',
      },
    ],
    components: {
      securitySchemes: {
        BearerFirebaseJWT: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Firebase Authentication ID Token enviado no cabeçalho Authorization: Bearer <token>.',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error', 'message'],
          properties: {
            error: { type: 'string', example: 'VALIDATION_ERROR' },
            message: { type: 'string' },
            details: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
        PlannedResponse: {
          type: 'object',
          required: ['error', 'status', 'targetStage'],
          properties: {
            error: { type: 'string', example: 'NOT_IMPLEMENTED' },
            status: { type: 'string', example: 'planned' },
            targetStage: { type: 'string', example: 'Etapa 2+' },
            message: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/api/health': {
        get: {
          summary: 'Verificação de saúde e arquitetura da fundação',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Estado estrutural da plataforma e fronteiras de serviços' },
          },
        },
      },
      '/api/docs/openapi.json': {
        get: {
          summary: 'Especificação OpenAPI 3.1 da plataforma',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Documento OpenAPI JSON' },
          },
        },
      },
      '/api/lotteries': {
        get: {
          summary: 'Lista o catálogo de modalidades configuráveis e eventos especiais vinculados',
          'x-lotus-status': 'implemented',
          parameters: [
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['awaiting_rules', 'configured', 'active', 'archived'],
              },
            },
          ],
          responses: {
            '200': { description: 'Catálogo de modalidades' },
            '400': { description: 'Parâmetro de filtro inválido' },
          },
        },
      },
      '/api/lotteries/{id}': {
        get: {
          summary: 'Detalhes de uma modalidade por ID numérico ou código slug',
          'x-lotus-status': 'implemented',
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'referenceDate',
              in: 'query',
              required: false,
              description:
                'Data ISO-8601 opcional para resolver qual versão de regra verificada estava vigente na data histórica.',
              schema: { type: 'string', format: 'date-time' },
            },
          ],
          responses: {
            '200': { description: 'Detalhes da modalidade, versões de regras, vigência temporal e eventos especiais' },
            '400': { description: 'Parâmetro referenceDate inválido' },
            '404': { description: 'Modalidade não encontrada' },
          },
        },
      },
      '/api/contests': {
        get: {
          summary: 'Consulta concursos oficiais verificados paginados com dezenas e proveniência',
          'x-lotus-status': 'implemented',
          parameters: [
            { name: 'lotteryId', in: 'query', schema: { type: 'integer' } },
            { name: 'contestNumber', in: 'query', schema: { type: 'integer' } },
            { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
          ],
          responses: {
            '200': { description: 'Lista paginada de concursos e metadados de proveniência' },
            '400': { description: 'Parâmetros inválidos' },
          },
        },
      },
      '/api/contests/{id}': {
        get: {
          summary: 'Detalhes de um concurso específico, dezenas sorteadas e faixas de premiação',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            '200': { description: 'Concurso detalhado' },
            '404': { description: 'Concurso não encontrado' },
          },
        },
      },
      '/api/math/local/theoretical': {
        post: {
          summary: 'Distribuição hipergeométrica teórica exata via cálculo local BigInt (Node.js)',
          description:
            'Aceita modo free (Parâmetros Livres) ou modality (com validação de regra verificada e vigência temporal via referenceDate, contestId ou contestNumber).',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Distribuição racional exata, contexto temporal e aproximação IEEE-754' },
            '400': { description: 'Parâmetros combinatórios, referência temporal ou vínculo de modalidade inválidos' },
            '404': { description: 'Modalidade, concurso ou versão de regra não encontrada' },
            '409': {
              description:
                'Modalidade aguardando configuração de regras verificadas ou versão de regra fora de vigência (futura/expirada) para a data de referência',
            },
          },
        },
      },
      '/api/math/python/health': {
        get: {
          summary: 'Verifica disponibilidade HTTP real do microsserviço Python FastAPI',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Serviço Python acessível' },
            '503': { description: 'Serviço Python indisponível ou não configurado' },
            '504': { description: 'Timeout de comunicação com serviço Python' },
          },
        },
      },
      '/api/math/python/theoretical': {
        post: {
          summary: 'Executa cálculo teórico diretamente no microsserviço Python FastAPI',
          description:
            'Valida modalidade, vigência temporal [validFrom, validTo) e integridade matemática rigorosa da resposta Python.',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Resultado validado do motor Python com contexto temporal' },
            '400': { description: 'Parâmetros combinatórios, referência temporal ou vínculo de modalidade inválidos' },
            '404': { description: 'Modalidade, concurso ou versão de regra não encontrada' },
            '409': {
              description:
                'Modalidade aguardando configuração de regras verificadas ou versão de regra fora de vigência (futura/expirada) para a data de referência',
            },
            '502': { description: 'Resposta inválida ou inconsistente do motor Python' },
            '503': { description: 'Motor Python indisponível' },
            '504': { description: 'Timeout do motor Python' },
          },
        },
      },
      '/api/math/local/specialized': {
        post: {
          summary: 'Cálculo especializado completo por modalidade (Mega-Sena, Lotofácil) em BigInt exato',
          description:
            'Calcula faixas oficiais de premiação, P(≥ 1 prêmio por faixa), P(premiação) vs. P(sem prêmio), apostas simples vs. múltiplas com custo verificado, união exata quando simpleBets explícitas são enviadas e memória de cálculo. Rejeita generic-reference e modalidades sem regra verificada.',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Análise matemática especializada completa' },
            '400': { description: 'Parâmetros inválidos, generic-reference proibido ou combinações inválidas' },
            '404': { description: 'Modalidade ou concurso não encontrado' },
            '409': { description: 'Modalidade aguardando configuração ou regra fora de vigência' },
          },
        },
      },
      '/api/math/python/specialized': {
        post: {
          summary: 'Executa cálculo especializado por modalidade no microsserviço Python FastAPI',
          description:
            'Fonte oficial dos cálculos especializados na interface. Consulta regras vigentes no PostgreSQL, encaminha ao Python (incluindo simpleBets opcionais para união exata) e audita todas as frações e invariantes.',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Resultado especializado validado do motor Python' },
            '400': { description: 'Parâmetros inválidos, generic-reference proibido ou combinações inválidas' },
            '404': { description: 'Modalidade não encontrada ou não registrada no motor Python' },
            '409': { description: 'Modalidade sem regra vigente verificada' },
            '501': { description: 'Modelo estrutural preparado aguardando ativação' },
            '502': { description: 'Divergência matemática ou contrato inválido do motor Python' },
            '503': { description: 'Motor Python indisponível' },
            '504': { description: 'Timeout do motor Python' },
          },
        },
      },
      '/api/math/python/combinations/analyze': {
        post: {
          summary: 'Etapa 3 — Análise de universo restrito (fixos/excluídos/livres), orçamento e conjunto submetido',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Espaço restrito C(|V|, m-|F|), permutações P(m,k), análise de orçamento e conjunto' },
            '400': { description: 'Parâmetros inválidos ou conflito fixos/excluídos' },
            '409': { description: 'Modalidade aguardando configuração ou regra fora de vigência' },
            '502': { description: 'Divergência matemática detectada na auditoria BigInt' },
            '503': { description: 'Motor Python indisponível' },
            '504': { description: 'Timeout do motor Python' },
          },
        },
      },
      '/api/math/python/combinations/coverage': {
        post: {
          summary: 'Etapa 3 — Estudo exato de cobertura de t-subconjuntos e multiplicidade',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Subconjuntos cobertos/descobertos, fração exata e histograma de multiplicidade' },
            '400': { description: 'Apostas ou targetSubsetSize inválidos' },
            '502': { description: 'Divergência de integridade combinatória' },
            '503': { description: 'Motor Python indisponível' },
          },
        },
      },
      '/api/math/python/combinations/generate': {
        post: {
          summary: 'Etapa 3 — Gerador controlado zero-duplicata (exaustivo, amostragem uniforme, heurística e busca combinatória)',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Conjunto gerado respeitando orçamento, filtros e classificação explícita exato vs. heurístico' },
            '400': { description: 'Restrições ou orçamento inviáveis' },
            '502': { description: 'Divergência ou violação de integridade detectada' },
            '503': { description: 'Motor Python indisponível' },
          },
        },
      },
      '/api/math/python/combinations/compare': {
        post: {
          summary: 'Etapa 3 — Comparador simultâneo de até 5 estratégias combinatórias',
          'x-lotus-status': 'implemented',
          responses: {
            '200': { description: 'Comparativo completo com custos, cobertura, interseções e deltas vs. estratégia base' },
            '400': { description: 'Quantidade ou parâmetros de estratégias inválidos' },
            '502': { description: 'Divergência na auditoria do comparador' },
            '503': { description: 'Motor Python indisponível' },
          },
        },
      },
      '/api/users/profile': {
        get: {
          summary: 'Perfil autenticado do usuário sincronizado com PostgreSQL',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Perfil do usuário e resumo de atividade' },
            '401': { description: 'Token ausente ou inválido' },
          },
        },
        patch: {
          summary: 'Atualiza o nome do próprio perfil autenticado',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Perfil atualizado' },
            '400': { description: 'Corpo inválido' },
            '401': { description: 'Token ausente ou inválido' },
          },
        },
      },
      '/api/users/{userId}/profile': {
        get: {
          summary: 'Consulta perfil por ID com bloqueio de isolamento entre contas',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            '200': { description: 'Perfil próprio' },
            '403': { description: 'Acesso negado a dados de outra conta' },
          },
        },
      },
      '/api/admin/data-sources': {
        get: {
          summary: 'Lista fontes de dados oficiais registradas (somente Admin/Super Admin)',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Fontes registradas e status de validação' },
            '401': { description: 'Não autenticado' },
            '403': { description: 'Acesso negado (RBAC)' },
          },
        },
      },
      '/api/admin/audit-logs': {
        get: {
          summary: 'Consulta trilha de auditoria administrativa',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Últimos registros de auditoria' },
            '401': { description: 'Não autenticado' },
            '403': { description: 'Acesso negado (RBAC)' },
          },
        },
      },
      '/api/admin/ingestion/overview': {
        get: {
          summary: 'Etapa 4 — Visão consolidada da Central de Dados (modalidades, datasets e lacunas)',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Resumo por modalidade e fontes cadastradas' } },
        },
      },
      '/api/admin/ingestion/jobs': {
        get: {
          summary: 'Etapa 4 — Histórico e checkpoints de jobs de ingestão',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Lista de execuções de ingestão' } },
        },
      },
      '/api/admin/ingestion/preview': {
        post: {
          summary: 'Etapa 4 — Pré-visualização e detecção de colunas de arquivo CSV/XLSX',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Cabeçalhos, mapeamento sugerido e amostra validada' } },
        },
      },
      '/api/admin/ingestion/import': {
        post: {
          summary: 'Etapa 4 — Importação administrativa transacional de CSV/XLSX com idempotência',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Resumo do job executado e versão de dataset' } },
        },
      },
      '/api/admin/ingestion/sync': {
        post: {
          summary: 'Etapa 4 — Sincronização oficial via adaptador isolado da CAIXA (unitário, faixa, incremental ou completo)',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Resultado da sincronização validada' } },
        },
      },
      '/api/admin/ingestion/jobs/{id}/resume': {
        post: {
          summary: 'Etapa 4 — Retoma job de ingestão pausado a partir do checkpoint salvo',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Progresso atualizado do job retomado' } },
        },
      },
      '/api/admin/ingestion/quality': {
        get: {
          summary: 'Etapa 4 — Relatório de lacunas, divergências entre fontes e falhas de validação',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Lista de ocorrências de qualidade de dados' } },
        },
      },
      '/api/admin/ingestion/issues/{id}/resolve': {
        post: {
          summary: 'Etapa 4 — Revisão administrativa de divergência (manter atual ou retificar com revisão imutável)',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Ocorrência resolvida' } },
        },
      },
      '/api/admin/ingestion/revisions': {
        get: {
          summary: 'Etapa 4 — Histórico imutável de revisões e retificações de concursos',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: { '200': { description: 'Lista de revisões registradas' } },
        },
      },
      '/api/statistics/{lotteryId}': {
        get: {
          summary: 'Etapa 4 — Visão geral de estatísticas descritivas históricas via Python',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'lotteryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Estatísticas descritivas completas ou indicação explícita de amostra vazia' },
            '409': { description: 'Modalidade aguardando regras verificadas' },
            '503': { description: 'Motor estatístico Python indisponível' },
          },
        },
      },
      '/api/statistics/{lotteryId}/frequencies': {
        get: {
          summary: 'Etapa 4 — Frequências absolutas/relativas e Teste Qui-Quadrado de aderência',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'lotteryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Tabela de frequências e teste Qui-Quadrado' } },
        },
      },
      '/api/statistics/{lotteryId}/intervals': {
        get: {
          summary: 'Etapa 4 — Intervalos entre aparições e recência descritiva (não preditiva)',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'lotteryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Intervalos observados e explicação de independência' } },
        },
      },
      '/api/statistics/{lotteryId}/distributions': {
        get: {
          summary: 'Etapa 4 — Distribuições de paridade, soma, amplitude, faixas, consecutivas e terminações',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'lotteryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Distribuições estatísticas da série histórica' } },
        },
      },
      '/api/statistics/{lotteryId}/cooccurrences': {
        get: {
          summary: 'Etapa 4 — Coocorrência de pares e trincas vs. esperado teórico',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'lotteryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Pares, trincas e associações de dezena foco' } },
        },
      },
      '/api/statistics/{lotteryId}/compare-periods': {
        post: {
          summary: 'Etapa 4 — Comparador estatístico entre 2 a 4 recortes de períodos históricos',
          'x-lotus-status': 'implemented',
          parameters: [{ name: 'lotteryId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Comparativo multi-período com deltas e alertas de amostra' } },
        },
      },
      '/api/simulations/monte-carlo': {
        post: {
          summary: 'Etapa 5.3 — Execução unitária do Motor Monte Carlo no microsserviço Python',
          description:
            'Requer autenticação Firebase. Valida regras vigentes no PostgreSQL, aplica semáforo local (4 globais / 1 por usuário) e padroniza seeds como strings decimais.',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Relatório Monte Carlo reproduzível e validado' },
            '400': { description: 'Parâmetros ou aposta inválidos' },
            '401': { description: 'Não autenticado' },
            '403': { description: 'Conta suspensa ou trackMemory restrito a admin' },
            '404': { description: 'Modalidade não suportada ou ausente' },
            '409': { description: 'Modalidade sem regra vigente ou conflito PostgreSQL vs Python' },
            '422': { description: 'Parâmetros rejeitados pelo motor Python' },
            '429': { description: 'Limite de taxa ou concorrência atingido' },
            '501': { description: 'Modelo matemático ainda não habilitado para a modalidade' },
            '502': { description: 'Falha de integridade ou contrato na resposta Python' },
            '503': { description: 'Motor Python indisponível' },
            '504': { description: 'Timeout do motor Python' },
          },
        },
      },
      '/api/simulations/compare': {
        post: {
          summary: 'Etapa 5.3 — Comparação Monte Carlo de 1 a 10 configurações de aposta',
          description:
            'Suporta fluxo compartilhado pareado ou fluxos independentes com derivação SHA-256 de seeds.',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Comparativo Monte Carlo validado' },
            '400': { description: 'Configurações ou limites síncronos inválidos' },
            '401': { description: 'Não autenticado' },
            '403': { description: 'Acesso negado' },
            '409': { description: 'Conflito ou ausência de regra vigente no PostgreSQL' },
            '429': { description: 'Limite de taxa ou concorrência atingido' },
            '502': { description: 'Falha de integridade na resposta Python' },
            '503': { description: 'Motor Python indisponível' },
            '504': { description: 'Timeout do motor Python' },
          },
        },
      },
      '/api/scenarios/compare': {
        post: {
          summary: 'Etapa 5.3 — Laboratório de Cenários (simulação + cobertura combinatória + tarifas verificadas PostgreSQL)',
          description:
            'Consulta lottery_tariff_versions no PostgreSQL e encaminha explicitamente tariff_records ao Python sem fallback comercial.',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '200': { description: 'Relatório consolidado do Laboratório de Cenários' },
            '400': { description: 'Parâmetros, configurações ou referenceDate inválidos' },
            '401': { description: 'Não autenticado' },
            '403': { description: 'Acesso negado' },
            '409': { description: 'Conflito ou ausência de regra vigente no PostgreSQL' },
            '422': { description: 'Parâmetros ou tarifas rejeitados pelo Python' },
            '429': { description: 'Limite de taxa ou concorrência atingido' },
            '502': { description: 'Falha de integridade na resposta Python' },
            '503': { description: 'Motor Python indisponível' },
            '504': { description: 'Timeout do motor Python' },
          },
        },
      },
      '/api/simulations/history': {
        post: {
          summary: 'Etapa 5.4 — Salvar execução de simulação no histórico persistente a partir de recibo válido',
          description:
            'Requer autenticação Firebase. Consome recibo verificado pertencente ao usuário autenticado, revalida hashes/limites no servidor, aplica cota ativa por usuário e remove o recibo após commit bem-sucedido.',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['engineExecutionId'],
                  additionalProperties: false,
                  properties: {
                    engineExecutionId: { type: 'string', minLength: 1, maxLength: 160 },
                    title: { type: ['string', 'null'], maxLength: 160 },
                    notes: { type: ['string', 'null'], maxLength: 2000 },
                    parentPublicId: { type: ['string', 'null'], format: 'uuid' },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Simulação persistida no histórico com resumo e metadados de integridade' },
            '400': { description: 'Payload inválido' },
            '401': { description: 'Não autenticado' },
            '403': { description: 'Recibo pertencente a outro usuário ou conta suspensa' },
            '404': { description: 'Recibo, modalidade ou simulação pai não encontrada' },
            '409': { description: 'Execução duplicada no histórico ou cota ativa atingida' },
            '410': { description: 'Recibo expirado (TTL de 10 minutos)' },
            '413': { description: 'Payload excede o limite máximo permitido' },
            '503': { description: 'Armazenamento compartilhado de recibos indisponível' },
          },
        },
        get: {
          summary: 'Etapa 5.4 — Listar histórico persistente de simulações do usuário autenticado',
          description:
            'Retorna apenas simulações ativas pertencentes ao usuário autenticado com paginação por cursor e filtros opcionais.',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
            { name: 'cursor', in: 'query', schema: { type: 'string', maxLength: 300 } },
            { name: 'lotteryCode', in: 'query', schema: { type: 'string', maxLength: 80 } },
            {
              name: 'simulationKind',
              in: 'query',
              schema: { type: 'string', enum: ['monte_carlo', 'compare', 'scenario_lab'] },
            },
            { name: 'fromDate', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'toDate', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'search', in: 'query', schema: { type: 'string', maxLength: 120 } },
          ],
          responses: {
            '200': { description: 'Lista paginada ({ items, nextCursor, hasMore, limit })' },
            '400': { description: 'Filtros ou cursor inválidos' },
            '401': { description: 'Não autenticado' },
          },
        },
      },
      '/api/simulations/history/compare': {
        post: {
          summary: 'Etapa 5.4 — Comparar de 2 a 5 simulações salvas do usuário autenticado',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['publicIds'],
                  additionalProperties: false,
                  properties: {
                    publicIds: {
                      type: 'array',
                      minItems: 2,
                      maxItems: 5,
                      items: { type: 'string', format: 'uuid' },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Comparativo de integridade, parâmetros e resultados entre simulações' },
            '400': { description: 'Lista de IDs inválida' },
            '401': { description: 'Não autenticado' },
            '404': { description: 'Uma ou mais simulações não encontradas ou não pertencentes ao usuário' },
            '409': { description: 'Divergência de integridade ou projeção determinística indisponível' },
          },
        },
      },
      '/api/simulations/history/{publicId}': {
        get: {
          summary: 'Etapa 5.4 — Obter detalhes completos e verificação de integridade de uma simulação salva',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          parameters: [{ name: 'publicId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': { description: 'Detalhes da simulação com payload completo e status de integridade' },
            '400': { description: 'publicId inválido' },
            '401': { description: 'Não autenticado' },
            '404': { description: 'Simulação não encontrada ou excluída' },
            '409': { description: 'Violação de integridade detectada no payload persistido' },
          },
        },
        patch: {
          summary: 'Etapa 5.4 — Atualizar metadados editáveis (title e notes) de uma simulação salva',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          parameters: [{ name: 'publicId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    title: { type: ['string', 'null'], maxLength: 160 },
                    notes: { type: ['string', 'null'], maxLength: 2000 },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Resumo atualizado da simulação' },
            '400': { description: 'Payload ou publicId inválido' },
            '401': { description: 'Não autenticado' },
            '404': { description: 'Simulação não encontrada ou excluída' },
          },
        },
        delete: {
          summary: 'Etapa 5.4 — Exclusão lógica (soft delete) de uma simulação salva',
          'x-lotus-status': 'implemented',
          security: [{ BearerFirebaseJWT: [] }],
          parameters: [{ name: 'publicId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': { description: 'Confirmação de exclusão lógica ({ publicId, status: "deleted", deletedAt })' },
            '400': { description: 'publicId inválido' },
            '401': { description: 'Não autenticado' },
            '404': { description: 'Simulação não encontrada ou já excluída' },
          },
        },
      },
      '/api/simulations': {
        post: {
          summary: 'Rota legada descontinuada — utilize /api/simulations/monte-carlo, /api/simulations/compare ou /api/simulations/history',
          deprecated: true,
          'x-lotus-status': 'deprecated',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '501': { description: 'Rota legada mantida apenas para retorno explícito de descontinuação' },
          },
        },
      },
      '/api/analyses': {
        post: {
          summary: 'Rota legada descontinuada — utilize /api/statistics/{lotteryId} ou /api/simulations/monte-carlo',
          deprecated: true,
          'x-lotus-status': 'deprecated',
          security: [{ BearerFirebaseJWT: [] }],
          responses: {
            '501': { description: 'Rota legada mantida apenas para retorno explícito de descontinuação' },
          },
        },
      },
    },
    'x-lotus-architecture': {
      stage: 'Etapa 5.5.1',
      axiom: MATHEMATICAL_INDEPENDENCE_AXIOM,
      mathEngine: buildSanitizedMathEngineHealth(),
      geminiConfigured: isGeminiConfigured(),
    },
  };
}
