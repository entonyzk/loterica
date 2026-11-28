"""Testes unitários do Motor de Estatística Descritiva Histórica (Etapa 4).

Executa com pytest (quando instalado) e também diretamente via `python3 -m unittest` / `__main__`
usando stdlib Python 3.11+ sem exigir dependências externas no sandbox.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.statistics.descriptive import (  # noqa: E402
    _chi2_survival_function,
    compare_historical_periods,
    compute_contest_distributions,
    compute_cooccurrences,
    compute_frequencies_and_chi_square,
    compute_intervals_and_recency,
    compute_statistics_overview,
)


MEGA_SAMPLE = [
    {"contest_number": 2666, "draw_date": "2023-12-12", "numbers": [5, 25, 29, 30, 43, 47], "validation_status": "valid"},
    {"contest_number": 2667, "draw_date": "2023-12-14", "numbers": [1, 4, 8, 21, 46, 51], "validation_status": "valid"},
    {"contest_number": 2668, "draw_date": "2023-12-16", "numbers": [7, 13, 25, 34, 41, 58], "validation_status": "valid"},
    {"contest_number": 2669, "draw_date": "2023-12-19", "numbers": [4, 7, 16, 35, 46, 54], "validation_status": "valid"},
    {"contest_number": 2670, "draw_date": "2023-12-31", "numbers": [21, 24, 33, 41, 48, 56], "validation_status": "valid"},
]


class TestEtapa4DescriptiveStatistics(unittest.TestCase):
    def test_chi2_survival_reference_values(self) -> None:
        # Valores de referência clássicos para distribuição Qui-Quadrado:
        # df=1, x=3.84145882 -> p ~= 0.05
        self.assertAlmostEqual(_chi2_survival_function(3.841458820694124, 1), 0.05, places=6)
        # df=2, x=-2*ln(0.05)=5.9914645 -> p = 0.05 (exponencial exata)
        self.assertAlmostEqual(_chi2_survival_function(5.991464547107979, 2), 0.05, places=8)
        # df=10, x=18.307038 -> p ~= 0.05
        self.assertAlmostEqual(_chi2_survival_function(18.307038053275146, 10), 0.05, places=6)
        # df=59, x=77.9305 -> p ~= 0.05
        self.assertAlmostEqual(_chi2_survival_function(77.9305238, 59), 0.05, places=4)

    def test_frequencies_and_chi_square_empty_and_non_empty(self) -> None:
        empty = compute_frequencies_and_chi_square(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=[],
        )
        self.assertTrue(empty["metadata"]["is_empty_sample"])
        self.assertEqual(empty["items"], [])
        self.assertIsNone(empty["chi_square_test"])

        res = compute_frequencies_and_chi_square(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=MEGA_SAMPLE,
            sort_by="freq_desc",
        )
        self.assertEqual(res["metadata"]["analyzed_contests_count"], 5)
        self.assertTrue(res["metadata"]["is_partial_sample"])
        self.assertEqual(len(res["items"]), 60)

        # Soma das frequências absolutas = 5 * 6 = 30
        self.assertEqual(sum(i["absolute_frequency"] for i in res["items"]), 30)
        # Dezena 4, 7, 21, 25, 41, 46 apareceram 2 vezes na amostra
        top_numbers = {i["number"]: i["absolute_frequency"] for i in res["most_frequent"]}
        self.assertEqual(top_numbers[4], 2)
        self.assertEqual(top_numbers[41], 2)

        chi = res["chi_square_test"]
        self.assertIsNotNone(chi)
        self.assertEqual(chi["degrees_of_freedom"], 59)
        self.assertAlmostEqual(chi["expected_frequency_per_number"], 0.5, places=8)
        self.assertFalse(chi["cochran_rule_satisfied"])
        self.assertFalse(chi["rejects_uniformity_at_alpha_05"])
        self.assertAlmostEqual(chi["finite_draw_correction_factor"], 59.0 / 54.0, places=8)
        self.assertGreater(chi["p_value"], 0.0)
        self.assertLessEqual(chi["p_value"], 1.0)

    def test_cochran_satisfied_and_uniformity_with_larger_sample(self) -> None:
        # Gera 60 concursos balanceados onde cada dezena 1..60 ocorre exatamente 6 vezes
        balanced_contests = []
        for idx in range(60):
            base = (idx * 6) % 60
            nums = [((base + offset) % 60) + 1 for offset in range(6)]
            balanced_contests.append(
                {
                    "contest_number": 1000 + idx,
                    "draw_date": "2024-01-01",
                    "numbers": nums,
                    "validation_status": "valid",
                }
            )
        res = compute_frequencies_and_chi_square(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=balanced_contests,
        )
        chi = res["chi_square_test"]
        self.assertTrue(chi["cochran_rule_satisfied"])
        self.assertAlmostEqual(chi["pearson_chi_square_raw"], 0.0, places=10)
        self.assertAlmostEqual(chi["chi_square_corrected"], 0.0, places=10)
        self.assertAlmostEqual(chi["p_value"], 1.0, places=10)
        self.assertFalse(chi["rejects_uniformity_at_alpha_05"])

    def test_intervals_and_recency(self) -> None:
        res = compute_intervals_and_recency(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=MEGA_SAMPLE,
        )
        by_num = {item["number"]: item for item in res["items"]}

        # 21 apareceu em idx=1 (#2667) e idx=4 (#2670, último concurso) -> atraso atual = 0, distância = 4 - 1 = 3
        self.assertEqual(by_num[21]["appearances_in_period"], 2)
        self.assertEqual(by_num[21]["contests_since_last_seen"], 0)
        self.assertEqual(by_num[21]["last_contest_number"], 2670)
        self.assertEqual(by_num[21]["max_interval"], 3)
        self.assertEqual(by_num[21]["min_interval"], 3)

        # 25 apareceu em idx=0 (#2666) e idx=2 (#2668); último é idx=4 -> atraso atual = 2, distância = 2 - 0 = 2
        self.assertEqual(by_num[25]["contests_since_last_seen"], 2)
        self.assertEqual(by_num[25]["max_interval"], 2)

        # 60 nunca apareceu -> atraso = None, never_appeared_in_period = True
        self.assertTrue(by_num[60]["never_appeared_in_period"])
        self.assertIsNone(by_num[60]["contests_since_last_seen"])
        self.assertIsNone(by_num[60]["mean_interval"])

    def test_distributions_parity_sum_amplitude_consecutives_endings(self) -> None:
        res = compute_contest_distributions(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=MEGA_SAMPLE,
        )
        # Concurso #2670: [21, 24, 33, 41, 48, 56] -> soma=223, amp=35, pares=3 (24,48,56)
        self.assertEqual(res["sum_metrics"]["max"], 223)
        self.assertEqual(res["amplitude_metrics"]["amplitude_min"], 35)
        parity_total = sum(p["contests_count"] for p in res["parity_distribution"])
        self.assertEqual(parity_total, 5)
        endings_total = sum(e["count"] for e in res["endings_distribution"])
        self.assertEqual(endings_total, 30)
        groups_total = sum(g["total_hits"] for g in res["groups_distribution"])
        self.assertEqual(groups_total, 30)
        # Verifica desvio padrão populacional coerente com fórmula
        sums = [sum(c["numbers"]) for c in MEGA_SAMPLE]
        mean_s = sum(sums) / len(sums)
        var_s = sum((x - mean_s) ** 2 for x in sums) / len(sums)
        self.assertAlmostEqual(res["sum_metrics"]["mean"], mean_s, places=6)
        self.assertAlmostEqual(res["sum_metrics"]["std_dev"], math.sqrt(var_s), places=6)

    def test_cooccurrences_pairs_triples_and_focus(self) -> None:
        res = compute_cooccurrences(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=MEGA_SAMPLE,
            focus_number=4,
            top_limit=10,
            include_triples=True,
        )
        self.assertEqual(res["focus_number"], 4)
        self.assertEqual(res["focus_appearances"], 2)
        self.assertTrue(res["triples_computed"])
        # Par (4, 46) ocorre em #2667 e #2669 => 2 vezes
        pair_4_46 = next(
            (p for p in res["top_pairs"] if p["numbers"] == [4, 46]),
            None,
        )
        self.assertIsNotNone(pair_4_46)
        self.assertEqual(pair_4_46["observed_count"], 2)
        self.assertGreater(pair_4_46["expected_theoretical_count"], 0.0)
        focus_46 = next(
            (f for f in res["focus_associations"] if f["partner_number"] == 46),
            None,
        )
        self.assertIsNotNone(focus_46)
        self.assertEqual(focus_46["observed_count"], 2)
        self.assertAlmostEqual(focus_46["rate_when_focus_appears"], 1.0, places=8)

    def test_compare_periods_and_validation(self) -> None:
        comp = compare_historical_periods(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            periods=[
                {"label": "Primeiros 2", "contests": MEGA_SAMPLE[:2]},
                {"label": "Últimos 3", "contests": MEGA_SAMPLE[2:]},
            ],
        )
        self.assertTrue(comp["heterogeneous_sizes"])
        self.assertIsNotNone(comp["sample_size_warning"])
        self.assertEqual(len(comp["periods"]), 2)
        self.assertEqual(len(comp["deltas_vs_baseline"]), 1)
        self.assertTrue(comp["deltas_vs_baseline"][0]["comparable"])

        with self.assertRaises(ValueError):
            compare_historical_periods(
                lottery_code="mega-sena",
                universe_min=1,
                universe_max=60,
                drawn_count=6,
                periods=[{"label": "Único", "contests": MEGA_SAMPLE}],
            )

    def test_overview_rejects_duplicate_contest_or_out_of_bounds(self) -> None:
        with self.assertRaises(ValueError):
            compute_statistics_overview(
                lottery_code="mega-sena",
                universe_min=1,
                universe_max=60,
                drawn_count=6,
                contests=[MEGA_SAMPLE[0], MEGA_SAMPLE[0]],
            )

        with self.assertRaises(ValueError):
            compute_statistics_overview(
                lottery_code="mega-sena",
                universe_min=1,
                universe_max=60,
                drawn_count=6,
                contests=[{"contest_number": 999, "numbers": [1, 2, 3, 4, 5, 61]}],
            )

    def test_strict_eligible_validation_statuses_enforced_in_python(self) -> None:
        # Aceita valid, warning e rectified
        eligible = [
            {"contest_number": 2666, "draw_date": "2023-12-12", "numbers": [5, 25, 29, 30, 43, 47], "validation_status": "valid"},
            {"contest_number": 2667, "draw_date": "2023-12-14", "numbers": [1, 4, 8, 21, 46, 51], "validation_status": "warning"},
            {"contest_number": 2668, "draw_date": "2023-12-16", "numbers": [7, 13, 25, 34, 41, 58], "validation_status": "rectified"},
        ]
        ok = compute_statistics_overview(
            lottery_code="mega-sena",
            universe_min=1,
            universe_max=60,
            drawn_count=6,
            contests=eligible,
            source_summary={"excludedCount": 2, "pendingValidationCount": 1, "rejectedCount": 1},
        )
        self.assertEqual(ok["metadata"]["analyzed_contests_count"], 3)
        self.assertTrue(ok["metadata"]["is_partial_sample"])
        self.assertIn("excluído", ok["metadata"]["partial_sample_warning"].lower())

        # Rejeita explicitamente estados não elegíveis
        for bad_status in ("pending_validation", "rejected", "invalid", "divergent", "unverified"):
            with self.assertRaises(ValueError):
                compute_frequencies_and_chi_square(
                    lottery_code="mega-sena",
                    universe_min=1,
                    universe_max=60,
                    drawn_count=6,
                    contests=[
                        {
                            "contest_number": 2671,
                            "draw_date": "2024-01-04",
                            "numbers": [1, 2, 3, 4, 5, 6],
                            "validation_status": bad_status,
                        }
                    ],
                )


if __name__ == "__main__":
    unittest.main(verbosity=2)
