import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { and, eq, inArray, or } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import { buildMinimalXlsxBuffer } from '../../server/modules/ingestion/parsers/xlsx-parser.ts';
import { CaixaPortalLotteryProvider } from '../../server/modules/ingestion/providers/caixa-portal-provider.ts';
import {
  executeCaixaSync,
  resumeIngestionJob,
} from '../../server/modules/ingestion/service.ts';
import { db } from '../../src/db/index.ts';
import {
  analysisHistory,
  auditLogs,
  contestRevisions,
  contests,
  dataValidationIssues,
  datasetVersions,
  drawnNumbers,
  ingestionJobItems,
  ingestionJobs,
  users,
} from '../../src/db/schema.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { assertExclusiveDisposableTestDatabase } from './test-db-guard.ts';

const PY_BRIDGE_SCRIPT = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.resolve('math_engine'))})
from app.statistics.descriptive import (
    compare_historical_periods,
    compute_contest_distributions,
    compute_cooccurrences,
    compute_frequencies_and_chi_square,
    compute_intervals_and_recency,
    compute_statistics_overview,
)

route = sys.argv[1]
payload = json.loads(sys.stdin.read())
common = {
    "lottery_code": payload["lottery_code"],
    "universe_min": payload["universe_min"],
    "universe_max": payload["universe_max"],
    "drawn_count": payload["drawn_count"],
}
if route == "/v1/statistics/overview":
    res = compute_statistics_overview(
        **common,
        contests=payload["contests"],
        period_label=payload.get("period_label", "Histórico completo"),
        total_available_contests=payload.get("total_available_contests"),
        missing_contests_count=payload.get("missing_contests_count", 0),
        dataset_version=payload.get("dataset_version"),
        last_updated_at=payload.get("last_updated_at"),
        source_summary=payload.get("source_summary"),
    )
elif route == "/v1/statistics/frequencies":
    res = compute_frequencies_and_chi_square(
        **common,
        contests=payload["contests"],
        period_label=payload.get("period_label", "Histórico completo"),
        total_available_contests=payload.get("total_available_contests"),
        missing_contests_count=payload.get("missing_contests_count", 0),
        dataset_version=payload.get("dataset_version"),
        last_updated_at=payload.get("last_updated_at"),
        source_summary=payload.get("source_summary"),
        sort_by=payload.get("sort_by", "number_asc"),
    )
elif route == "/v1/statistics/intervals":
    res = compute_intervals_and_recency(
        **common,
        contests=payload["contests"],
        period_label=payload.get("period_label", "Histórico completo"),
        total_available_contests=payload.get("total_available_contests"),
        missing_contests_count=payload.get("missing_contests_count", 0),
        dataset_version=payload.get("dataset_version"),
        last_updated_at=payload.get("last_updated_at"),
        source_summary=payload.get("source_summary"),
    )
elif route == "/v1/statistics/distributions":
    res = compute_contest_distributions(
        **common,
        contests=payload["contests"],
        period_label=payload.get("period_label", "Histórico completo"),
        total_available_contests=payload.get("total_available_contests"),
        missing_contests_count=payload.get("missing_contests_count", 0),
        dataset_version=payload.get("dataset_version"),
        last_updated_at=payload.get("last_updated_at"),
        source_summary=payload.get("source_summary"),
    )
elif route == "/v1/statistics/cooccurrences":
    res = compute_cooccurrences(
        **common,
        contests=payload["contests"],
        focus_number=payload.get("focus_number"),
        top_limit=payload.get("top_limit", 30),
        include_triples=payload.get("include_triples", True),
        period_label=payload.get("period_label", "Histórico completo"),
        total_available_contests=payload.get("total_available_contests"),
        missing_contests_count=payload.get("missing_contests_count", 0),
        dataset_version=payload.get("dataset_version"),
        last_updated_at=payload.get("last_updated_at"),
        source_summary=payload.get("source_summary"),
    )
elif route == "/v1/statistics/compare-periods":
    res = compare_historical_periods(
        **common,
        periods=payload["periods"],
        dataset_version=payload.get("dataset_version"),
        last_updated_at=payload.get("last_updated_at"),
    )
else:
    raise ValueError(f"Unknown route: {route}")
print(json.dumps(res))
`;

async function runPythonDescriptive(route: string, bodyText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'python3',
      ['-c', PY_BRIDGE_SCRIPT, route],
      { maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
          return;
        }
        resolve(stdout);
      }
    );
    child.stdin?.write(bodyText);
    child.stdin?.end();
  });
}

describe('Integração PostgreSQL — Ingestão Histórica, Divergências, Cache e Estatísticas Python (Etapa 4)', () => {
  let appServer: http.Server;
  let pyServer: http.Server;
  let baseUrl = '';
  let prevMathEngineUrl: string | undefined;
  let testDbVerified = false;

  const runMarker = `run-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const adminUid = `etapa4-admin-${runMarker}`;
  const userUid = `etapa4-user-${runMarker}`;
  const createdContestIds = new Set<number>();
  const createdJobIds = new Set<number>();
  const createdDatasetVersionIds = new Set<number>();
  const baselineDatasetVersionIds = new Set<number>();

  /**
   * Os endpoints `/api/statistics/:lottery` agregam todos os concursos elegíveis da modalidade.
   * Portanto, isolar o estado inicial de uma modalidade exige obrigatoriamente um banco de teste
   * descartável exclusivo (`*_test`), validado via `assertExclusiveDisposableTestDatabase()` antes
   * de qualquer exclusão — nunca executável contra produção ou staging.
   */
  async function resetDisposableModalityState(lotteryTypeId: number, _reason: string) {
    await assertExclusiveDisposableTestDatabase();
    await db.delete(dataValidationIssues).where(eq(dataValidationIssues.lotteryTypeId, lotteryTypeId));
    await db.delete(contests).where(eq(contests.lotteryTypeId, lotteryTypeId));
    await db.delete(datasetVersions).where(eq(datasetVersions.lotteryTypeId, lotteryTypeId));
  }

  beforeAll(async () => {
    await assertExclusiveDisposableTestDatabase();
    testDbVerified = true;

    const existingDs = await db.select({ id: datasetVersions.id }).from(datasetVersions);
    for (const row of existingDs) {
      baselineDatasetVersionIds.add(row.id);
    }

    prevMathEngineUrl = process.env.MATH_ENGINE_URL;
    process.env.MATH_ENGINE_INTERNAL_TOKEN = 'lotus-test-service-token-0123456789abcdef';

    pyServer = http.createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const outJson = await runPythonDescriptive(req.url || '', rawBody);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(outJson);
      } catch (err) {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: err instanceof Error ? err.message : 'Python error' }));
      }
    });

    await new Promise<void>((resolve) => {
      pyServer.listen(0, '127.0.0.1', () => {
        const addr = pyServer.address() as { port: number };
        process.env.MATH_ENGINE_URL = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const app = createApp();
    await new Promise<void>((resolve) => {
      appServer = app.listen(0, '127.0.0.1', () => {
        const addr = appServer.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // Provisiona admin e user no PostgreSQL via middleware autenticado
    vi.spyOn(adminAuth, 'verifyIdToken').mockImplementation(async (token: string) => {
      if (token === 'token-admin') {
        return {
          uid: adminUid,
          email: `${adminUid}@lotus.local`,
          name: 'Admin Etapa 4',
        } as never;
      }
      if (token === 'token-user') {
        return {
          uid: userUid,
          email: `${userUid}@lotus.local`,
          name: 'User Etapa 4',
        } as never;
      }
      throw new Error('Invalid test token');
    });

    await fetch(`${baseUrl}/api/users/profile`, {
      headers: { Authorization: 'Bearer token-admin' },
    });
    await db.update(users).set({ role: 'admin' }).where(eq(users.uid, adminUid));
    await fetch(`${baseUrl}/api/users/profile`, {
      headers: { Authorization: 'Bearer token-user' },
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (prevMathEngineUrl === undefined) {
      delete process.env.MATH_ENGINE_URL;
    } else {
      process.env.MATH_ENGINE_URL = prevMathEngineUrl;
    }
    delete process.env.MATH_ENGINE_INTERNAL_TOKEN;

    if (testDbVerified) {
      await assertExclusiveDisposableTestDatabase();

      // Remove apenas os registros criados nesta execução (rastreados por UID, jobId, contestId e datasetVersionId).
      // Para cenários que agregam toda a modalidade (estatísticas), o banco precisa ser descartável exclusivo (*_test).
      const userRows = await db
        .select({ id: users.id, uid: users.uid })
        .from(users)
        .where(inArray(users.uid, [adminUid, userUid]));
      const userIds = userRows.map((u) => u.id);

      const jobIdsList = Array.from(createdJobIds);
      if (jobIdsList.length > 0) {
        const contestsFromJobs = await db
          .select({ id: contests.id })
          .from(contests)
          .where(inArray(contests.ingestionJobId, jobIdsList));
        for (const c of contestsFromJobs) {
          createdContestIds.add(c.id);
        }
      }
      const contestIdsList = Array.from(createdContestIds);

      if (userIds.length > 0) {
        await db.delete(analysisHistory).where(inArray(analysisHistory.userId, userIds));
        await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, userIds));
      }
      await db.delete(auditLogs).where(inArray(auditLogs.actorUid, [adminUid, userUid]));

      if (jobIdsList.length > 0 && contestIdsList.length > 0) {
        await db
          .delete(dataValidationIssues)
          .where(
            or(
              inArray(dataValidationIssues.ingestionJobId, jobIdsList),
              inArray(dataValidationIssues.contestId, contestIdsList)
            )
          );
      } else if (jobIdsList.length > 0) {
        await db
          .delete(dataValidationIssues)
          .where(inArray(dataValidationIssues.ingestionJobId, jobIdsList));
      } else if (contestIdsList.length > 0) {
        await db
          .delete(dataValidationIssues)
          .where(inArray(dataValidationIssues.contestId, contestIdsList));
      }

      if (jobIdsList.length > 0) {
        await db.delete(ingestionJobItems).where(inArray(ingestionJobItems.jobId, jobIdsList));
      }

      if (contestIdsList.length > 0 && userIds.length > 0) {
        await db
          .delete(contestRevisions)
          .where(
            or(
              inArray(contestRevisions.contestId, contestIdsList),
              inArray(contestRevisions.changedByUserId, userIds)
            )
          );
      } else if (contestIdsList.length > 0) {
        await db.delete(contestRevisions).where(inArray(contestRevisions.contestId, contestIdsList));
      }

      if (contestIdsList.length > 0) {
        await db.delete(contests).where(inArray(contests.id, contestIdsList));
      }

      if (jobIdsList.length > 0) {
        await db.delete(ingestionJobs).where(inArray(ingestionJobs.id, jobIdsList));
      }

      const allDsRows = await db.select({ id: datasetVersions.id }).from(datasetVersions);
      for (const dsRow of allDsRows) {
        if (!baselineDatasetVersionIds.has(dsRow.id)) {
          createdDatasetVersionIds.add(dsRow.id);
        }
      }
      const datasetIdsList = Array.from(createdDatasetVersionIds);
      if (datasetIdsList.length > 0) {
        await db.delete(datasetVersions).where(inArray(datasetVersions.id, datasetIdsList));
      }

      if (userIds.length > 0) {
        await db.delete(users).where(inArray(users.id, userIds));
      }
    }

    if (appServer) {
      await new Promise<void>((resolve, reject) => {
        appServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
    if (pyServer) {
      await new Promise<void>((resolve, reject) => {
        pyServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('impõe RBAC estrito na Central de Dados (/api/admin/ingestion/*) e 409 para +Milionária awaiting_rules', async () => {
    const unauth = await fetch(`${baseUrl}/api/admin/ingestion/overview`);
    expect(unauth.status).toBe(401);

    const userDenied = await fetch(`${baseUrl}/api/admin/ingestion/overview`, {
      headers: { Authorization: 'Bearer token-user' },
    });
    expect(userDenied.status).toBe(403);

    const adminOk = await fetch(`${baseUrl}/api/admin/ingestion/overview`, {
      headers: { Authorization: 'Bearer token-admin' },
    });
    expect(adminOk.status).toBe(200);
    const overviewJson = await adminOk.json();
    expect(overviewJson.modalities.some((m: { code: string }) => m.code === 'mais-milionaria')).toBe(
      true
    );

    // +Milionária sem regras verificadas bloqueia estatísticas e importação com 409
    const statsAwaiting = await fetch(`${baseUrl}/api/statistics/mais-milionaria`);
    expect(statsAwaiting.status).toBe(409);
  });

  it('executa ciclo completo CSV + XLSX + idempotência + pausa/retomada + divergência sem sobrescrita + retificação + cache estatístico Python + analysis_history', async () => {
    // 1. Importação CSV com limite parcial (2 concursos, maxItemsPerExecution=1 -> pausa e depois retoma)
    const csvBatch = [
      'Concurso;Data do Sorteio;Bola1;Bola2;Bola3;Bola4;Bola5;Bola6;Ganhadores 6 acertos;Rateio 6 acertos',
      '2668;16/12/2023;07;13;25;34;41;58;0;0,00',
      '2670;31/12/2023;21;24;33;41;48;56;5;"R$ 117.778.204,25"',
    ].join('\n');

    const firstPassRes = await fetch(`${baseUrl}/api/admin/ingestion/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
      },
      body: JSON.stringify({
        lotteryId: 'mega-sena',
        format: 'csv',
        csvText: csvBatch,
        fileName: 'mega-lote-1.csv',
        maxItemsPerExecution: 1,
      }),
    });
    expect(firstPassRes.status).toBe(200);
    const firstPass = await firstPassRes.json();
    createdJobIds.add(firstPass.jobId);
    expect(firstPass.status).toBe('paused');
    expect(firstPass.partialPaused).toBe(true);
    expect(firstPass.insertedItems).toBe(1);

    // Retomar job pausado conclui o segundo item
    const resumeRes = await fetch(`${baseUrl}/api/admin/ingestion/jobs/${firstPass.jobId}/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
      },
      body: JSON.stringify({}),
    });
    expect(resumeRes.status).toBe(200);
    const resumed = await resumeRes.json();
    expect(resumed.status).toBe('completed');
    expect(resumed.processedItems).toBe(2);
    expect(resumed.insertedItems).toBe(2);

    // 2. Importação XLSX binária real: reenvia #2670 idêntico + adiciona #2810 novo (lacuna proposital #2671..#2809)
    const xlsxBuffer = buildMinimalXlsxBuffer([
      ['Concurso', 'Data Sorteio', 'Bola1', 'Bola2', 'Bola3', 'Bola4', 'Bola5', 'Bola6'],
      ['2670', '31/12/2023', 21, 24, 33, 41, 48, 56],
      ['2810', '31/12/2024', 1, 17, 19, 29, 50, 57],
    ]);

    const xlsxRes = await fetch(`${baseUrl}/api/admin/ingestion/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
      },
      body: JSON.stringify({
        lotteryId: 'mega-sena',
        format: 'xlsx',
        xlsxBase64: xlsxBuffer.toString('base64'),
        fileName: 'mega-lote-2.xlsx',
      }),
    });
    expect(xlsxRes.status).toBe(200);
    const xlsxOutcome = await xlsxRes.json();
    createdJobIds.add(xlsxOutcome.jobId);
    expect(xlsxOutcome.skippedDuplicates).toBe(1);
    expect(xlsxOutcome.insertedItems).toBe(1);
    expect(xlsxOutcome.gapsDetectedCount).toBeGreaterThanOrEqual(2);

    // 3. Consulta /api/contests paginada e detalhes de proveniência
    const contestsListRes = await fetch(`${baseUrl}/api/contests?lotteryId=1&page=1&limit=10`);
    expect(contestsListRes.status).toBe(200);
    const contestsList = await contestsListRes.json();
    expect(contestsList.hasVerifiedSourceData).toBe(true);
    expect(contestsList.total).toBe(3);
    for (const item of contestsList.items) {
      createdContestIds.add(item.id);
    }

    const contest2670 = contestsList.items.find((c: { contestNumber: number }) => c.contestNumber === 2670);
    const detailRes = await fetch(`${baseUrl}/api/contests/${contest2670.id}`);
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.prizeTiers.length).toBeGreaterThanOrEqual(1);
    expect(detailJson.rawContentHash).toBeTruthy();

    // 4. Estatísticas reais via Node -> HTTP Python -> Cache PostgreSQL + saveToHistory
    const stats1Res = await fetch(`${baseUrl}/api/statistics/mega-sena?saveToHistory=true`, {
      headers: { Authorization: 'Bearer token-user' },
    });
    expect(stats1Res.status).toBe(200);
    const stats1 = await stats1Res.json();
    expect(stats1.cacheHit).toBe(false);
    expect(stats1.metadata.analyzed_contests_count).toBe(3);
    expect(stats1.metadata.missing_contests_count).toBeGreaterThan(0);
    expect(stats1.metadata.is_partial_sample).toBe(true);
    expect(stats1.metadata.execution_source).toBe('python_fastapi_engine');

    // Segunda chamada idêntica deve acertar o cache
    const stats2Res = await fetch(`${baseUrl}/api/statistics/mega-sena`);
    expect(stats2Res.status).toBe(200);
    const stats2 = await stats2Res.json();
    expect(stats2.cacheHit).toBe(true);

    // Verifica histórico salvo do usuário
    const histRes = await fetch(`${baseUrl}/api/users/analyses`, {
      headers: { Authorization: 'Bearer token-user' },
    });
    expect(histRes.status).toBe(200);
    const histJson = await histRes.json();
    expect(histJson.total).toBe(1);
    expect(histJson.items[0].analysisType).toBe('descriptive_statistics_overview');

    // 5. Divergência de fonte em concurso já existente NÃO sobrescreve silenciosamente
    const divergentCsv = [
      'Concurso;Data do Sorteio;Bola1;Bola2;Bola3;Bola4;Bola5;Bola6',
      '2668;16/12/2023;07;13;25;34;42;58',
    ].join('\n');
    const divRes = await fetch(`${baseUrl}/api/admin/ingestion/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
      },
      body: JSON.stringify({
        lotteryId: 'mega-sena',
        format: 'csv',
        csvText: divergentCsv,
      }),
    });
    expect(divRes.status).toBe(200);
    const divOutcome = await divRes.json();
    createdJobIds.add(divOutcome.jobId);
    expect(divOutcome.divergentItems).toBe(1);
    expect(divOutcome.insertedItems).toBe(0);

    // Verifica que #2668 no banco ainda possui [7, 13, 25, 34, 41, 58]
    const beforeRectify = await fetch(`${baseUrl}/api/contests?contestNumber=2668`);
    const beforeRectifyJson = await beforeRectify.json();
    expect(beforeRectifyJson.items[0].numbers).toEqual([7, 13, 25, 34, 41, 58]);

    // 6. Administrador resolve divergência com retificação oficial auditada e invalida o cache estatístico
    const qualRes = await fetch(`${baseUrl}/api/admin/ingestion/quality`, {
      headers: { Authorization: 'Bearer token-admin' },
    });
    const qualJson = await qualRes.json();
    const divIssue = qualJson.items.find(
      (i: { issueType: string; contestNumber: number }) =>
        i.issueType === 'source_divergence' && i.contestNumber === 2668
    );
    expect(divIssue).toBeDefined();

    const resolveRes = await fetch(`${baseUrl}/api/admin/ingestion/issues/${divIssue.id}/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
      },
      body: JSON.stringify({
        action: 'rectify_with_incoming',
        reason: 'Retificação auditada com conferência do boletim oficial',
      }),
    });
    expect(resolveRes.status).toBe(200);

    const afterRectify = await fetch(`${baseUrl}/api/contests?contestNumber=2668`);
    const afterRectifyJson = await afterRectify.json();
    expect(afterRectifyJson.items[0].numbers).toEqual([7, 13, 25, 34, 42, 58]);
    expect(afterRectifyJson.items[0].validationStatus).toBe('rectified');
    expect(afterRectifyJson.items[0].revisionCount).toBe(2);

    // Após retificação, datasetVersion foi atualizado -> cacheHit deve voltar para false
    const statsAfterRectifyRes = await fetch(`${baseUrl}/api/statistics/mega-sena`);
    expect(statsAfterRectifyRes.status).toBe(200);
    const statsAfterRectify = await statsAfterRectifyRes.json();
    expect(statsAfterRectify.cacheHit).toBe(false);
    expect(statsAfterRectify.metadata.dataset_version).toBeTruthy();
    expect(statsAfterRectify.metadata.dataset_version).not.toBe(stats1.metadata.dataset_version);
  }, 30_000);

  it('impõe elegibilidade estrita (valid/warning/rectified), exclui pending_validation/rejected/divergent e promove pending_validation via endpoint admin', async () => {
    await resetDisposableModalityState(2, 'isolar amostra de elegibilidade da Lotofácil');

    const baseNumbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    const insertSampleContest = async (
      contestNumber: number,
      validationStatus: string,
      opts?: { withSource?: boolean; withRule?: boolean; nums?: number[] }
    ) => {
      const [row] = await db
        .insert(contests)
        .values({
          lotteryTypeId: 2,
          ruleVersionId: opts?.withRule === false ? null : null,
          contestNumber,
          drawDate: new Date('2024-06-15T00:00:00.000Z'),
          status: validationStatus === 'pending_validation' ? 'draft' : 'published',
          validationStatus,
          sourceUrl: opts?.withSource === false ? null : `local://test/lotofacil/${contestNumber}`,
          rawContentHash: `hash-loto-${runMarker}-${contestNumber}`,
        })
        .returning();
      createdContestIds.add(row.id);
      await db.insert(drawnNumbers).values(
        (opts?.nums ?? baseNumbers).map((n, i) => ({
          contestId: row.id,
          numberValue: n,
          drawOrder: i + 1,
          drawGroup: 1,
        }))
      );
      return row;
    };

    // Primeiro importa 2 elegíveis via API oficial (valid e warning)
    const lotoCsv = [
      'Concurso;Data Sorteio;' +
        Array.from({ length: 15 }, (_, i) => `Bola${i + 1}`).join(';') +
        ';Ganhadores 15 acertos;Rateio 15 acertos',
      '3001;02/01/2024;' + baseNumbers.join(';') + ';1;1500000,00',
      '3002;03/01/2024;' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16].join(';') + ';0;0,00',
    ].join('\n');
    const impLotoRes = await fetch(`${baseUrl}/api/admin/ingestion/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
      body: JSON.stringify({ lotteryId: 'lotofacil', format: 'csv', csvText: lotoCsv }),
    });
    expect(impLotoRes.status).toBe(200);
    const impLotoOutcome = await impLotoRes.json();
    createdJobIds.add(impLotoOutcome.jobId);

    // Insere manualmente registros em estados NÃO elegíveis e sem regra
    const pendingWithSource = await insertSampleContest(3003, 'pending_validation', {
      withSource: true,
    });
    const pendingNoSource = await insertSampleContest(3004, 'pending_validation', {
      withSource: false,
    });
    await insertSampleContest(3005, 'rejected');
    await insertSampleContest(3006, 'divergent');
    await insertSampleContest(3007, 'invalid');

    // Estatísticas devem considerar APENAS os 2 elegíveis (#3001 e #3002), nunca 3003..3007
    const lotoStatsRes = await fetch(`${baseUrl}/api/statistics/lotofacil`);
    expect(lotoStatsRes.status).toBe(200);
    const lotoStats = await lotoStatsRes.json();
    expect(lotoStats.metadata.analyzed_contests_count).toBe(2);
    expect(lotoStats.metadata.total_available_contests).toBe(2);
    expect(lotoStats.dataset_status_breakdown.totalStoredCount).toBe(7);
    expect(lotoStats.dataset_status_breakdown.eligibleCount).toBe(2);
    expect(lotoStats.dataset_status_breakdown.excludedCount).toBe(5);
    expect(lotoStats.dataset_status_breakdown.pendingValidationCount).toBe(2);
    expect(lotoStats.dataset_status_breakdown.rejectedCount).toBe(2);
    expect(lotoStats.dataset_status_breakdown.divergentCount).toBe(1);

    // Lista pendências administrativas
    const pendingListRes = await fetch(`${baseUrl}/api/admin/ingestion/pending?lotteryId=2`, {
      headers: { Authorization: 'Bearer token-admin' },
    });
    expect(pendingListRes.status).toBe(200);
    const pendingList = await pendingListRes.json();
    expect(pendingList.total).toBe(2);

    // Tentar aprovar concurso sem fonte verificável deve falhar com 400
    const promoteNoSourceRes = await fetch(
      `${baseUrl}/api/admin/ingestion/contests/${pendingNoSource.id}/review-pending`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
        body: JSON.stringify({ action: 'approve_warning', reason: 'Tentativa sem fonte' }),
      }
    );
    expect(promoteNoSourceRes.status).toBe(400);

    // Promove concurso #3003 com fonte verificável (sem faixas de prêmio -> approve_warning)
    const promoteOkRes = await fetch(
      `${baseUrl}/api/admin/ingestion/contests/${pendingWithSource.id}/review-pending`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
        body: JSON.stringify({
          action: 'approve_warning',
          reason: 'Homologado após conferência com fonte documental',
        }),
      }
    );
    expect(promoteOkRes.status).toBe(200);
    const promoteOk = await promoteOkRes.json();
    expect(promoteOk.validationStatus).toBe('warning');
    expect(promoteOk.ruleVersionId).toBeTruthy();

    // Cache invalidado e agora 3 concursos entram nas estatísticas
    const lotoStatsAfterRes = await fetch(`${baseUrl}/api/statistics/lotofacil`);
    expect(lotoStatsAfterRes.status).toBe(200);
    const lotoStatsAfter = await lotoStatsAfterRes.json();
    expect(lotoStatsAfter.cacheHit).toBe(false);
    expect(lotoStatsAfter.metadata.analyzed_contests_count).toBe(3);

    await resetDisposableModalityState(2, 'encerramento do cenário de elegibilidade da Lotofácil');
  });

  it('executa importação histórica CAIXA de 350 concursos em lotes de 100 com 429, timeout, 404, checkpoint exato, retomada e zero duplicação no PostgreSQL', async () => {
    await resetDisposableModalityState(1, 'cenário limpo de 350 concursos Mega-Sena (#1..#350)');

    let fail429Once = true;
    let failTimeoutOnce = true;
    const consultedNumbers: number[] = [];

    const mockProvider = new CaixaPortalLotteryProvider({
      rateLimitDelayMs: 0,
      maxRetries: 0,
      fetcher: async (input) => {
        const url = String(input);
        const num = Number(url.split('/').pop());
        consultedNumbers.push(num);
        if (num === 50 || num === 275) {
          return new Response('Not Found', { status: 404 });
        }
        if (num === 145 && fail429Once) {
          fail429Once = false;
          return new Response('Rate Limited', { status: 429 });
        }
        if (num === 260 && failTimeoutOnce) {
          failTimeoutOnce = false;
          const err = new Error('Timeout');
          err.name = 'TimeoutError';
          throw err;
        }
        // Data válida crescente após lançamento da Mega-Sena (1996-03-11 + num dias)
        const d = new Date(Date.UTC(1996, 2, 11 + num - 1));
        const dd = String(d.getUTCDate()).padStart(2, '0');
        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
        const yyyy = d.getUTCFullYear();
        return new Response(
          JSON.stringify({
            numero: num,
            dataApuracao: `${dd}/${mm}/${yyyy}`,
            listaDezenas: ['04', '05', '30', '33', '41', '52'],
            listaRateioPremio: [
              { descricaoFaixa: 'Sena', faixa: 1, numeroDeGanhadores: 0, valorPremio: 0 },
            ],
          }),
          { status: 200 }
        );
      },
    });

    // Passo 1 (Lote 1: #1..#100): total solicitado = 350, deve pausar em nextContestNumber=101 (404 no #50)
    const step1 = await executeCaixaSync({
      lotteryIdOrCode: 'mega-sena',
      mode: 'range',
      startContest: 1,
      endContest: 350,
      maxBatchSize: 100,
      autoDrainBatches: false,
      provider: mockProvider,
    });
    createdJobIds.add(step1.jobId);
    expect(step1.status).toBe('paused');
    expect(step1.partialPaused).toBe(true);
    expect(step1.nextContestNumber).toBe(101);
    expect(step1.totalItems).toBe(350);
    expect(step1.insertedItems).toBe(99); // #50 é 404

    // Passo 2 (Retoma #101..#200): sofre 429 no #145 -> pausa em nextContestNumber=145
    const step2 = (await resumeIngestionJob(step1.jobId, {
      provider: mockProvider,
      maxBatchSize: 100,
    })) as typeof step1;
    expect(step2.status).toBe('paused');
    expect(step2.rateLimited).toBe(true);
    expect(step2.nextContestNumber).toBe(145);
    expect(step2.insertedItems).toBe(99 + 44); // 143

    // Passo 3 (Retoma #145..#244): retenta #145 com sucesso e pausa em nextContestNumber=245
    const step3 = (await resumeIngestionJob(step1.jobId, {
      provider: mockProvider,
      maxBatchSize: 100,
    })) as typeof step1;
    expect(step3.status).toBe('paused');
    expect(step3.nextContestNumber).toBe(245);
    expect(step3.insertedItems).toBe(143 + 100); // 243

    // Passo 4 (Retoma #245..#344): sofre timeout no #260 -> pausa em nextContestNumber=260
    const step4 = (await resumeIngestionJob(step1.jobId, {
      provider: mockProvider,
      maxBatchSize: 100,
    })) as typeof step1;
    expect(step4.status).toBe('paused');
    expect(step4.timedOut).toBe(true);
    expect(step4.nextContestNumber).toBe(260);

    // Passo 5 (Retoma #260..#350): 404 no #275, conclui todos os 350 concursos (348 existentes + 2 lacunas 404)
    const step5 = (await resumeIngestionJob(step1.jobId, {
      provider: mockProvider,
      maxBatchSize: 100,
    })) as typeof step1;
    expect(['completed', 'completed_with_warnings']).toContain(step5.status);
    expect(step5.partialPaused).toBe(false);
    expect(step5.nextContestNumber).toBeNull();
    expect(step5.insertedItems).toBe(348);

    // Verifica integridade no PostgreSQL: exatamente 348 concursos, #145 e #260 presentes e zero duplicatas
    const storedMega = await db
      .select({
        id: contests.id,
        contestNumber: contests.contestNumber,
        ruleVersionId: contests.ruleVersionId,
      })
      .from(contests)
      .where(and(eq(contests.lotteryTypeId, 1), eq(contests.ingestionJobId, step1.jobId)));
    for (const row of storedMega) {
      createdContestIds.add(row.id);
    }
    expect(storedMega.length).toBe(348);
    expect(storedMega.some((c) => c.contestNumber === 145)).toBe(true);
    expect(storedMega.some((c) => c.contestNumber === 260)).toBe(true);
    expect(storedMega.every((c) => c.ruleVersionId !== null)).toBe(true);

    // Verifica dataset_versions contabiliza corretamente elegíveis e lacunas
    const latestDs = await db
      .select()
      .from(datasetVersions)
      .where(eq(datasetVersions.lotteryTypeId, 1));
    for (const row of latestDs) {
      createdDatasetVersionIds.add(row.id);
    }
    const ds = latestDs[latestDs.length - 1];
    expect(ds.contestsCount).toBe(348);
    expect(ds.totalStoredCount).toBe(348);
    expect(ds.missingContestsCount).toBe(2);
    expect(ds.gapsCount).toBe(2);
  }, 60_000);
});
