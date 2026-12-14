import React from 'react';
import type {
  CompareConfigurationEntry,
  ConvergenceCheckpoint,
  HitDistributionRow,
  NumberFrequencyRow,
  ParityDistributionRow,
  ScenarioCompareResponse,
} from './simulation-types';
import { formatBrlFromCents } from './simulation-utils';

export const NumberFrequencySimulationChart: React.FC<{
  rows: NumberFrequencyRow[];
  universeSize: number;
}> = ({ rows, universeSize }) => {
  if (rows.length === 0) return null;

  const theoPct = rows[0]?.theoretical_percentage ?? (rows[0]?.theoretical_probability ?? 0) * 100;
  const maxPct = Math.max(...rows.map((r) => r.simulated_percentage), theoPct, 1);

  const svgWidth = Math.max(560, rows.length * 11);
  const svgHeight = 164;
  const padL = 40;
  const padR = 14;
  const padT = 18;
  const padB = 30;
  const chartW = svgWidth - padL - padR;
  const chartH = svgHeight - padT - padB;
  const step = chartW / rows.length;
  const barW = Math.max(3, step - 2.5);
  const theoY = padT + chartH * (1 - theoPct / maxPct);

  return (
    <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-xs font-semibold text-[#F1F2F4]">
            Frequência Simulada vs. Probabilidade Marginal Teórica (1..{universeSize})
          </h4>
          <p className="mt-0.5 text-[11px] text-neutral-400">
            Linha tracejada indica a referência teórica uniforme ({theoPct.toFixed(2)}% por dezena).
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11px] text-neutral-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#D4AF37]" aria-hidden="true" />
            <span>Simulado (%)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[#8B5CF6]" aria-hidden="true" />
            <span>Teórico ({theoPct.toFixed(2)}%)</span>
          </span>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="h-44 w-full min-w-[460px]"
          role="img"
          aria-label="Gráfico de frequência simulada por dezena comparado à probabilidade teórica marginal"
        >
          <line
            x1={padL}
            y1={padT + chartH}
            x2={svgWidth - padR}
            y2={padT + chartH}
            stroke="rgba(255,255,255,0.14)"
          />
          {rows.map((row, idx) => {
            const x = padL + idx * step + 1;
            const barH = Math.max(2, (row.simulated_percentage / maxPct) * chartH);
            const y = padT + chartH - barH;
            const showLabel = rows.length <= 25 || row.number === 1 || row.number % 5 === 0;
            const isAbove = row.simulated_percentage >= theoPct;
            return (
              <g key={row.number}>
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={1.5}
                  fill={isAbove ? '#D4AF37' : '#64748B'}
                  fillOpacity={isAbove ? 0.88 : 0.72}
                >
                  <title>
                    Dezena {String(row.number).padStart(2, '0')}: {row.simulated_count}x (
                    {row.simulated_percentage.toFixed(3)}% | teórico{' '}
                    {row.theoretical_percentage.toFixed(3)}% | dif{' '}
                    {(row.absolute_difference * 100).toFixed(3)} pp)
                  </title>
                </rect>
                {showLabel && (
                  <text
                    x={x + barW / 2}
                    y={padT + chartH + 14}
                    textAnchor="middle"
                    className="fill-neutral-400 text-[8px]"
                    style={{ fontFamily: 'var(--font-mono)' }}
                  >
                    {row.number}
                  </text>
                )}
              </g>
            );
          })}

          <line
            x1={padL}
            y1={theoY}
            x2={svgWidth - padR}
            y2={theoY}
            stroke="#8B5CF6"
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
          <text
            x={padL - 4}
            y={theoY + 3}
            textAnchor="end"
            className="fill-[#A78BFA] text-[8px]"
            style={{ fontFamily: 'var(--font-mono)' }}
          >
            {theoPct.toFixed(1)}%
          </text>
        </svg>
      </div>
    </div>
  );
};

export const ParityComparisonChart: React.FC<{
  rows: ParityDistributionRow[];
}> = ({ rows }) => {
  const validRows = rows.filter((r) => !r.is_impossible || r.simulated_count > 0);
  if (validRows.length === 0) return null;

  const maxPct = Math.max(
    ...validRows.map((r) => Math.max(r.simulated_percentage, r.theoretical_percentage)),
    1
  );
  const width = 560;
  const height = 186;
  const padL = 38;
  const padR = 16;
  const padT = 22;
  const padB = 40;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const slotW = chartW / validRows.length;
  const barW = Math.min(18, Math.max(8, slotW * 0.28));

  return (
    <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-display text-xs font-semibold text-[#F1F2F4]">
          Distribuição de Paridade (Pares / Ímpares): Simulado vs. Teórico
        </h4>
        <div className="flex items-center gap-4 text-[11px] text-neutral-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#D4AF37]" aria-hidden="true" />
            <span>Simulado</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#8B5CF6]" aria-hidden="true" />
            <span>Teórico Hipergeométrico</span>
          </span>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[400px]"
          role="img"
          aria-label="Comparação de distribuição de paridade simulada contra distribuição teórica"
        >
          <line
            x1={padL}
            y1={padT + chartH}
            x2={width - padR}
            y2={padT + chartH}
            stroke="rgba(255,255,255,0.14)"
          />
          {validRows.map((row, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const simH = Math.max(2, (row.simulated_percentage / maxPct) * chartH);
            const theoH = Math.max(2, (row.theoretical_percentage / maxPct) * chartH);
            const simY = padT + chartH - simH;
            const theoY = padT + chartH - theoH;
            return (
              <g key={`${row.even_count}-${row.odd_count}`}>
                <rect
                  x={cx - barW - 2}
                  y={simY}
                  width={barW}
                  height={simH}
                  rx={2.5}
                  fill="#D4AF37"
                  fillOpacity={0.9}
                >
                  <title>
                    {row.even_count}P/{row.odd_count}I — Simulado: {row.simulated_percentage.toFixed(3)}% (
                    {row.simulated_count})
                  </title>
                </rect>
                <rect
                  x={cx + 2}
                  y={theoY}
                  width={barW}
                  height={theoH}
                  rx={2.5}
                  fill="#8B5CF6"
                  fillOpacity={0.85}
                >
                  <title>
                    {row.even_count}P/{row.odd_count}I — Teórico: {row.theoretical_percentage.toFixed(3)}%
                  </title>
                </rect>
                <text
                  x={cx}
                  y={padT + chartH + 15}
                  textAnchor="middle"
                  className="fill-neutral-300 text-[9px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {row.even_count}P/{row.odd_count}I
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const HitDistributionComparisonChart: React.FC<{
  rows: HitDistributionRow[];
  title?: string;
}> = ({ rows, title = 'Distribuição de Acertos: Simulado vs. Hipergeométrico Exato' }) => {
  if (rows.length === 0) return null;

  const maxPct = Math.max(
    ...rows.map((r) => Math.max(r.simulated_percentage, r.theoretical_percentage)),
    1
  );
  const width = Math.max(540, rows.length * 46);
  const height = 190;
  const padL = 40;
  const padR = 16;
  const padT = 22;
  const padB = 38;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const slotW = chartW / rows.length;
  const barW = Math.min(18, Math.max(7, slotW * 0.3));

  return (
    <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-display text-xs font-semibold text-[#F1F2F4]">{title}</h4>
        <div className="flex items-center gap-4 text-[11px] text-neutral-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#D4AF37]" aria-hidden="true" />
            <span>Frequência Simulada (%)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#8B5CF6]" aria-hidden="true" />
            <span>Probabilidade Teórica (%)</span>
          </span>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[420px]"
          role="img"
          aria-label={title}
        >
          <line
            x1={padL}
            y1={padT + chartH}
            x2={width - padR}
            y2={padT + chartH}
            stroke="rgba(255,255,255,0.14)"
          />
          {rows.map((row, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const simH = row.simulated_percentage > 0 ? Math.max(2, (row.simulated_percentage / maxPct) * chartH) : 1;
            const theoH = row.theoretical_percentage > 0 ? Math.max(2, (row.theoretical_percentage / maxPct) * chartH) : 1;
            const simY = padT + chartH - simH;
            const theoY = padT + chartH - theoH;
            return (
              <g key={row.hits}>
                <rect
                  x={cx - barW - 1.5}
                  y={simY}
                  width={barW}
                  height={simH}
                  rx={2}
                  fill="#D4AF37"
                  fillOpacity={row.is_impossible ? 0.25 : 0.9}
                >
                  <title>
                    {row.hits} acertos — Simulado: {row.simulated_percentage.toFixed(4)}% (
                    {row.simulated_count})
                  </title>
                </rect>
                <rect
                  x={cx + 1.5}
                  y={theoY}
                  width={barW}
                  height={theoH}
                  rx={2}
                  fill="#8B5CF6"
                  fillOpacity={row.is_impossible ? 0.25 : 0.85}
                >
                  <title>
                    {row.hits} acertos — Teórico: {row.theoretical_percentage.toFixed(4)}%
                  </title>
                </rect>
                <text
                  x={cx}
                  y={padT + chartH + 15}
                  textAnchor="middle"
                  className="fill-neutral-300 text-[9px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {row.hits}
                </text>
              </g>
            );
          })}
          <text
            x={width / 2}
            y={height - 4}
            textAnchor="middle"
            className="fill-neutral-500 text-[9px]"
          >
            Quantidade de acertos (r)
          </text>
        </svg>
      </div>
    </div>
  );
};

export const ConvergenceCurveChart: React.FC<{
  checkpoints: ConvergenceCheckpoint[];
}> = ({ checkpoints }) => {
  if (checkpoints.length === 0) return null;

  const hasHitTvd = checkpoints.some((cp) => cp.hit_distribution !== null);
  const numErrors = checkpoints.map((cp) => cp.number_uniformity.mean_absolute_difference * 100);
  const hitTvds = checkpoints.map((cp) =>
    cp.hit_distribution ? cp.hit_distribution.total_variation_distance * 100 : null
  );
  const maxVal = Math.max(
    ...numErrors,
    ...hitTvds.filter((v): v is number => v !== null),
    0.001
  );

  const width = 620;
  const height = 196;
  const padL = 52;
  const padR = 24;
  const padT = 22;
  const padB = 38;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const pointX = (idx: number) =>
    checkpoints.length === 1 ? padL + chartW / 2 : padL + (idx / (checkpoints.length - 1)) * chartW;
  const pointY = (val: number) => padT + chartH - (val / maxVal) * chartH;

  const numPolyline = checkpoints
    .map((_, idx) => `${pointX(idx).toFixed(1)},${pointY(numErrors[idx]).toFixed(1)}`)
    .join(' ');

  const hitPolyline = hasHitTvd
    ? checkpoints
        .map((_, idx) =>
          hitTvds[idx] !== null ? `${pointX(idx).toFixed(1)},${pointY(hitTvds[idx] as number).toFixed(1)}` : null
        )
        .filter((v): v is string => v !== null)
        .join(' ')
    : '';

  return (
    <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-display text-xs font-semibold text-[#F1F2F4]">
            Curva de Redução de Erro Amostral ao Longo dos Checkpoints
          </h4>
          <p className="mt-0.5 text-[11px] text-neutral-400">
            Valores expressos em pontos percentuais (pp) de distância entre observado e teórico.
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11px] text-neutral-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[#D4AF37]" aria-hidden="true" />
            <span>Erro médio das dezenas (pp)</span>
          </span>
          {hasHitTvd && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 bg-[#8B5CF6]" aria-hidden="true" />
              <span>TVD de acertos (pp)</span>
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[440px]"
          role="img"
          aria-label="Curva de convergência estatística ao longo dos pontos de observação"
        >
          {[0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = padT + chartH * (1 - ratio);
            return (
              <line
                key={ratio}
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
            );
          })}
          <line
            x1={padL}
            y1={padT + chartH}
            x2={width - padR}
            y2={padT + chartH}
            stroke="rgba(255,255,255,0.14)"
          />
          <text
            x={padL - 6}
            y={padT + 4}
            textAnchor="end"
            className="fill-neutral-400 text-[8px]"
            style={{ fontFamily: 'var(--font-mono)' }}
          >
            {maxVal.toFixed(3)} pp
          </text>
          <text
            x={padL - 6}
            y={padT + chartH + 3}
            textAnchor="end"
            className="fill-neutral-500 text-[8px]"
            style={{ fontFamily: 'var(--font-mono)' }}
          >
            0
          </text>

          {checkpoints.length > 1 && (
            <polyline
              fill="none"
              stroke="#D4AF37"
              strokeWidth={2}
              points={numPolyline}
            />
          )}
          {hasHitTvd && hitPolyline && checkpoints.length > 1 && (
            <polyline
              fill="none"
              stroke="#8B5CF6"
              strokeWidth={2}
              points={hitPolyline}
            />
          )}

          {checkpoints.map((cp, idx) => {
            const cx = pointX(idx);
            const ny = pointY(numErrors[idx]);
            const hy = hitTvds[idx] !== null ? pointY(hitTvds[idx] as number) : null;
            return (
              <g key={cp.simulations_completed}>
                <circle cx={cx} cy={ny} r={3.5} fill="#E5C158">
                  <title>
                    n={cp.simulations_completed.toLocaleString('pt-BR')} — Erro médio dezenas:{' '}
                    {numErrors[idx].toFixed(4)} pp
                  </title>
                </circle>
                {hy !== null && (
                  <circle cx={cx} cy={hy} r={3.5} fill="#A78BFA">
                    <title>
                      n={cp.simulations_completed.toLocaleString('pt-BR')} — TVD acertos:{' '}
                      {(hitTvds[idx] as number).toFixed(4)} pp
                    </title>
                  </circle>
                )}
                <text
                  x={cx}
                  y={padT + chartH + 16}
                  textAnchor="middle"
                  className="fill-neutral-400 text-[8px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {cp.simulations_completed >= 1000
                    ? `${Math.round(cp.simulations_completed / 1000)}k`
                    : cp.simulations_completed}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const CompareConfigMetricsChart: React.FC<{
  configurations: CompareConfigurationEntry[];
}> = ({ configurations }) => {
  if (configurations.length === 0) return null;

  const maxMean = Math.max(
    ...configurations.map((c) => Math.max(c.hit_statistics.mean, c.hit_statistics.theoretical_mean ?? 0)),
    0.5
  );
  const width = Math.max(540, configurations.length * 95);
  const height = 200;
  const padL = 42;
  const padR = 20;
  const padT = 24;
  const padB = 48;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const slotW = chartW / configurations.length;
  const barW = Math.min(22, Math.max(10, slotW * 0.25));

  return (
    <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-display text-xs font-semibold text-[#F1F2F4]">
          Média de Acertos Observada vs. Esperança Teórica por Configuração
        </h4>
        <div className="flex items-center gap-4 text-[11px] text-neutral-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#D4AF37]" aria-hidden="true" />
            <span>Média Observada</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#8B5CF6]" aria-hidden="true" />
            <span>Média Teórica E[X]</span>
          </span>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[420px]"
          role="img"
          aria-label="Comparação entre média observada e esperança teórica de acertos das configurações"
        >
          <line
            x1={padL}
            y1={padT + chartH}
            x2={width - padR}
            y2={padT + chartH}
            stroke="rgba(255,255,255,0.14)"
          />
          {configurations.map((cfg, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const obsVal = cfg.hit_statistics.mean;
            const theoVal = cfg.hit_statistics.theoretical_mean ?? 0;
            const obsH = Math.max(3, (obsVal / maxMean) * chartH);
            const theoH = Math.max(3, (theoVal / maxMean) * chartH);
            const obsY = padT + chartH - obsH;
            const theoY = padT + chartH - theoH;
            const shortName =
              cfg.configuration.name.length > 14
                ? `${cfg.configuration.name.slice(0, 13)}…`
                : cfg.configuration.name;

            return (
              <g key={`${cfg.execution_id}-${idx}`}>
                <rect
                  x={cx - barW - 2}
                  y={obsY}
                  width={barW}
                  height={obsH}
                  rx={2.5}
                  fill="#D4AF37"
                  fillOpacity={0.9}
                >
                  <title>
                    {cfg.configuration.name}: Média observada {obsVal.toFixed(4)}
                  </title>
                </rect>
                <rect
                  x={cx + 2}
                  y={theoY}
                  width={barW}
                  height={theoH}
                  rx={2.5}
                  fill="#8B5CF6"
                  fillOpacity={0.85}
                >
                  <title>
                    {cfg.configuration.name}: Média teórica {theoVal.toFixed(4)}
                  </title>
                </rect>
                <text
                  x={cx - barW / 2 - 2}
                  y={obsY - 5}
                  textAnchor="middle"
                  className="fill-[#E5C158] text-[8px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {obsVal.toFixed(2)}
                </text>
                <text
                  x={cx}
                  y={padT + chartH + 15}
                  textAnchor="middle"
                  className="fill-neutral-200 text-[9px]"
                >
                  {shortName}
                </text>
                <text
                  x={cx}
                  y={padT + chartH + 28}
                  textAnchor="middle"
                  className="fill-neutral-500 text-[8px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {cfg.configuration.chosen_count} dez.
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const ScenarioCostCoverageChart: React.FC<{
  results: ScenarioCompareResponse['individual_results'];
  costAvailable: boolean;
}> = ({ results, costAvailable }) => {
  if (results.length === 0) return null;

  const maxAnyProb = Math.max(
    ...results.map((r) => r.combinatorial_coverage.any_prize_probability * 100),
    0.1
  );
  const maxCost = costAvailable
    ? Math.max(...results.map((r) => r.cost_analysis.total_cost_cents ?? 0), 1)
    : 1;

  const width = Math.max(540, results.length * 105);
  const height = 212;
  const padL = 40;
  const padR = 20;
  const padT = 26;
  const padB = 54;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const slotW = chartW / results.length;
  const barW = Math.min(24, Math.max(12, slotW * 0.26));

  return (
    <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-display text-xs font-semibold text-[#F1F2F4]">
          Probabilidade Teórica de Premiar vs. Custo Oficial por Cenário
        </h4>
        <div className="flex items-center gap-4 text-[11px] text-neutral-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#D4AF37]" aria-hidden="true" />
            <span>P(≥ 1 prêmio) (%)</span>
          </span>
          {costAvailable && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-[#8B5CF6]" aria-hidden="true" />
              <span>Custo Oficial Relativo (R$)</span>
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[440px]"
          role="img"
          aria-label="Gráfico comparando probabilidade teórica de premiação e custo oficial dos cenários"
        >
          <line
            x1={padL}
            y1={padT + chartH}
            x2={width - padR}
            y2={padT + chartH}
            stroke="rgba(255,255,255,0.14)"
          />
          {results.map((item, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const anyPct = item.combinatorial_coverage.any_prize_probability * 100;
            const probH = Math.max(3, (anyPct / maxAnyProb) * chartH);
            const probY = padT + chartH - probH;

            const costCents = item.cost_analysis.total_cost_cents;
            const hasItemCost = costAvailable && item.cost_analysis.cost_available && costCents !== null;
            const costH = hasItemCost ? Math.max(3, (costCents / maxCost) * chartH) : 0;
            const costY = padT + chartH - costH;

            const shortName = item.name.length > 14 ? `${item.name.slice(0, 13)}…` : item.name;

            return (
              <g key={`${item.execution_id}-${idx}`}>
                <rect
                  x={hasItemCost ? cx - barW - 2 : cx - barW / 2}
                  y={probY}
                  width={barW}
                  height={probH}
                  rx={3}
                  fill="#D4AF37"
                  fillOpacity={0.9}
                >
                  <title>
                    {item.name}: P(≥1 prêmio) = {anyPct.toFixed(4)}%
                  </title>
                </rect>
                <text
                  x={hasItemCost ? cx - barW / 2 - 2 : cx}
                  y={probY - 5}
                  textAnchor="middle"
                  className="fill-[#E5C158] text-[8px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {anyPct.toFixed(2)}%
                </text>

                {hasItemCost && (
                  <>
                    <rect
                      x={cx + 2}
                      y={costY}
                      width={barW}
                      height={costH}
                      rx={3}
                      fill="#8B5CF6"
                      fillOpacity={0.85}
                    >
                      <title>
                        {item.name}: {formatBrlFromCents(costCents)}
                      </title>
                    </rect>
                    <text
                      x={cx + barW / 2 + 2}
                      y={costY - 5}
                      textAnchor="middle"
                      className="fill-neutral-300 text-[8px]"
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {formatBrlFromCents(costCents)}
                    </text>
                  </>
                )}

                <text
                  x={cx}
                  y={padT + chartH + 15}
                  textAnchor="middle"
                  className="fill-neutral-200 text-[9px]"
                >
                  {shortName}
                </text>
                <text
                  x={cx}
                  y={padT + chartH + 28}
                  textAnchor="middle"
                  className="fill-neutral-500 text-[8px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {item.equivalent_simple_combinations.toLocaleString('pt-BR')} comb. simples
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
