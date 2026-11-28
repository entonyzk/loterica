import React from 'react';
import type { BandDistributionItem, EndingDistributionItem, FrequencyNumberItem, ParityBucket } from './types';

export const NumberFrequencyChart: React.FC<{
  items: FrequencyNumberItem[];
}> = ({ items }) => {
  if (items.length === 0) return null;

  const sortedByNum = [...items].sort((a, b) => a.number - b.number);
  const maxVal = Math.max(
    ...sortedByNum.map((i) => Math.max(i.absolute_frequency, i.expected_frequency)),
    1
  );
  const expected = sortedByNum[0]?.expected_frequency ?? 0;

  const width = 760;
  const height = 210;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const step = plotW / sortedByNum.length;
  const barW = Math.max(4, Math.min(18, step * 0.72));
  const expectedY = padTop + plotH - (expected / maxVal) * plotH;

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full min-w-[540px]"
        role="img"
        aria-label="Gráfico de frequência absoluta observada por dezena comparado ao esperado teórico"
      >
        {[0.25, 0.5, 0.75, 1].map((r) => {
          const y = padTop + plotH * (1 - r);
          return (
            <g key={r}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-neutral-500 text-[9px]"
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {Math.round(maxVal * r)}
              </text>
            </g>
          );
        })}

        {sortedByNum.map((item, idx) => {
          const barH = Math.max(2, (item.absolute_frequency / maxVal) * plotH);
          const x = padLeft + idx * step + (step - barW) / 2;
          const y = padTop + plotH - barH;
          const aboveExpected = item.absolute_frequency >= item.expected_frequency;
          const showLabel = sortedByNum.length <= 30 || item.number % 5 === 0 || idx === 0;
          return (
            <g key={item.number}>
              <title>
                {`Dezena ${String(item.number).padStart(2, '0')}: ${item.absolute_frequency} aparições (${item.percentage_of_contests.toFixed(2)}%) | Esperado: ${item.expected_frequency.toFixed(2)}`}
              </title>
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={2}
                fill={aboveExpected ? '#D4AF37' : '#7C3AED'}
                fillOpacity={0.85}
              />
              {showLabel && (
                <text
                  x={x + barW / 2}
                  y={height - 10}
                  textAnchor="middle"
                  className="fill-neutral-400 text-[9px]"
                  style={{ fontFamily: 'var(--font-mono)' }}
                >
                  {String(item.number).padStart(2, '0')}
                </text>
              )}
            </g>
          );
        })}

        {expected > 0 && (
          <g>
            <line
              x1={padLeft}
              y1={expectedY}
              x2={width - padRight}
              y2={expectedY}
              stroke="#E5C158"
              strokeWidth={1.2}
              strokeDasharray="5 4"
            />
            <text
              x={width - padRight}
              y={Math.max(11, expectedY - 5)}
              textAnchor="end"
              className="fill-[#E5C158] text-[9px]"
              style={{ fontFamily: 'var(--font-mono)' }}
            >
              Esperado teórico: {expected.toFixed(1)}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};

export const HorizontalShareBars: React.FC<{
  rows: Array<{ label: string; value: number; maxValue: number; detail: string; accent?: 'gold' | 'violet' }>;
}> = ({ rows }) => {
  return (
    <div className="space-y-2.5">
      {rows.map((r) => {
        const pct = r.maxValue > 0 ? Math.min(100, (r.value / r.maxValue) * 100) : 0;
        return (
          <div key={r.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-mono-tabular text-neutral-200">{r.label}</span>
              <span className="font-mono-tabular text-neutral-400">{r.detail}</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/6">
              <div
                className={`h-full rounded-full ${r.accent === 'violet' ? 'bg-[#7C3AED]' : 'bg-[#D4AF37]'}`}
                style={{ width: `${Math.max(2, pct)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const ParityDistributionChart: React.FC<{ items: ParityBucket[] }> = ({ items }) => {
  const maxPct = Math.max(...items.map((i) => i.percentage), 1);
  return (
    <HorizontalShareBars
      rows={items.slice(0, 8).map((p, idx) => ({
        label: p.label,
        value: p.percentage,
        maxValue: maxPct,
        detail: `${p.contests_count} concursos (${p.percentage.toFixed(1)}%)`,
        accent: idx === 0 ? 'gold' : 'violet',
      }))}
    />
  );
};

export const BandsDistributionChart: React.FC<{ items: BandDistributionItem[] }> = ({ items }) => {
  const maxMean = Math.max(...items.map((i) => Math.max(i.mean_hits_per_contest, i.expected_hits_per_contest)), 1);
  return (
    <HorizontalShareBars
      rows={items.map((b) => ({
        label: b.band_label,
        value: b.mean_hits_per_contest,
        maxValue: maxMean,
        detail: `Média ${b.mean_hits_per_contest.toFixed(2)}/concurso (teórico ${b.expected_hits_per_contest.toFixed(2)}) · ${b.share_percentage.toFixed(1)}%`,
        accent: b.mean_hits_per_contest >= b.expected_hits_per_contest ? 'gold' : 'violet',
      }))}
    />
  );
};

export const EndingsDistributionChart: React.FC<{ items: EndingDistributionItem[] }> = ({ items }) => {
  const maxPct = Math.max(...items.map((i) => Math.max(i.percentage, i.expected_share * 100)), 1);
  return (
    <HorizontalShareBars
      rows={items.map((e) => ({
        label: `Final ${e.ending_digit}`,
        value: e.percentage,
        maxValue: maxPct,
        detail: `${e.count} (${e.percentage.toFixed(2)}% vs ${(e.expected_share * 100).toFixed(2)}% teórico)`,
        accent: e.observed_share >= e.expected_share ? 'gold' : 'violet',
      }))}
    />
  );
};
