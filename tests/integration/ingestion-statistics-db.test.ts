import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.ts';
import { buildMinimalXlsxBuffer } from '../../server/modules/ingestion/parsers/xlsx-parser.ts';
import { db, hasDatabaseCredentials } from '../../src/db/index.ts';
import {
  analysisHistory,
  auditLogs,
  contests,
  dataValidationIssues,
  datasetVersions,
  ingestionJobs,
  users,
} from '../../src/db/schema.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';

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

  const adminUid = `etapa4-admin-${Date.now()}`;
  const userUid = `etapa4-user-${Date.now()}`;
  const createdContestIds: number[] = [];
  const createdJobIds: number[] = [];

  beforeAll(async () => {
    if (!hasDatabaseCredentials()) {
      throw new Error('Credenciais PostgreSQL ausentes para suíte de integração Etapa 4.');
    }

    prevMathEngineUrl = process.env.MATH_ENGINE_URL;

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

    // Limpeza estrita para manter o banco limpo para api-db.test.ts
    const userRows = await db
      .select({ id: users.id, uid: users.uid })
      .from(users)
      .where(inArray(users.uid, [adminUid, userUid]));
    const userIds = userRows.map((u) => u.id);

    if (userIds.length > 0) {
      await db.delete(analysisHistory).where(inArray(analysisHistory.userId, userIds));
      await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, userIds));
    }
    await db.delete(auditLogs).where(inArray(auditLogs.actorUid, [adminUid, userUid]));
    await db.delete(dataValidationIssues);
    if (createdContestIds.length > 0) {
      await db.delete(contests).where(inArray(contests.id, createdContestIds));
    } else {
      await db.delete(contests);
    }
    if (createdJobIds.length > 0) {
      await db.delete(ingestionJobs).where(inArray(ingestionJobs.id, createdJobIds));
    } else {
      await db.delete(ingestionJobs);
    }
    await db.delete(datasetVersions);
    if (userIds.length > 0) {
      await db.delete(users).where(inArray(users.id, userIds));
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
    createdJobIds.push(firstPass.jobId);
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
    createdJobIds.push(xlsxOutcome.jobId);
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
      createdContestIds.push(item.id);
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
    createdJobIds.push(divOutcome.jobId);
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
  });
});
