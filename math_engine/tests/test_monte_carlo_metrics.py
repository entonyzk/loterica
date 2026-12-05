"""Testes unitários de métricas, probabilidades teóricas e intervalos de confiança (Etapa 5.1)."""

from __future__ import annotations

from fractions import Fraction
from math import comb
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.monte_carlo.metrics import (  # noqa: E402
    build_hit_distribution_and_comparison,
    build_parity_distribution,
    clopper_pearson_interval,
    compute_binomial_ci,
    compute_theoretical_hit_moments,
    compute_theoretical_sum_moments,
    summarize_integer_histogram,
    wilson_score_interval,
)


class TestMonteCarloMetrics(unittest.TestCase):
    def test_exact_hypergeometric_hit_distribution_mega_and_lotofacil(self) -> None:
        # Mega-Sena aposta simples (N=60, s=6, k=6)
        mega_counts = [9000, 900, 90, 9, 1, 0, 0]
        rows, summary = build_hit_distribution_and_comparison(
            lottery_code="mega-sena",
            universe_size=60,
            drawn_count=6,
            chosen_count=6,
            hit_counts=mega_counts,
            num_simulations=10_000,
            confidence_level=0.95,
        )
        self.assertEqual(len(rows), 7)
        self.assertAlmostEqual(sum(r["theoretical_probability"] for r in rows), 1.0, places=12)
        self.assertAlmostEqual(sum(r["simulated_frequency"] for r in rows), 1.0, places=12)

        # Confere P(X=6) = 1 / C(60,6) e P(X=4) = C(6,4)*C(54,2)/C(60,6)
        row_6 = rows[6]
        self.assertEqual(row_6["theoretical_exact_fraction"], "1 / 50063860")
        row_4 = rows[4]
        expected_4 = Fraction(comb(6, 4) * comb(54, 2), comb(60, 6))
        self.assertEqual(row_4["theoretical_exact_fraction"], f"{expected_4.numerator} / {expected_4.denominator}")
        self.assertAlmostEqual(row_4["theoretical_probability"], float(expected_4), places=12)
        self.assertIn("absolute_difference", row_4)
        self.assertIn("relative_difference_pct", row_4)
        self.assertGreater(summary["total_variation_distance"], 0.0)

        # Lotofácil aposta simples (N=25, s=15, k=15): 0..4 acertos são impossíveis
        loto_counts = [0] * 16
        loto_counts[9] = 100
        loto_rows, _ = build_hit_distribution_and_comparison(
            lottery_code="lotofacil",
            universe_size=25,
            drawn_count=15,
            chosen_count=15,
            hit_counts=loto_counts,
            num_simulations=100,
            confidence_level=0.95,
        )
        for r in range(0, 5):
            self.assertTrue(loto_rows[r]["is_impossible"])
            self.assertEqual(loto_rows[r]["theoretical_probability"], 0.0)
            self.assertIsNone(loto_rows[r]["relative_difference_pct"])
        self.assertFalse(loto_rows[5]["is_impossible"])
        expected_15 = Fraction(1, comb(25, 15))
        self.assertEqual(loto_rows[15]["theoretical_exact_fraction"], f"1 / {expected_15.denominator}")

    def test_binomial_confidence_intervals_wilson_and_clopper_pearson(self) -> None:
        # Casos clássicos x=0, n=100 -> CP upper = 1 - 0.025^(1/100)
        lo0, hi0 = clopper_pearson_interval(0, 100, 0.95)
        self.assertEqual(lo0, 0.0)
        self.assertAlmostEqual(hi0, 1.0 - (0.025 ** (1.0 / 100.0)), places=10)

        # Caso extremo x=n=50
        lo_n, hi_n = clopper_pearson_interval(50, 50, 0.95)
        self.assertAlmostEqual(lo_n, 0.025 ** (1.0 / 50.0), places=10)
        self.assertEqual(hi_n, 1.0)

        # Caso x=3, n=100 -> referência exata Clopper-Pearson ~(0.006230, 0.085176)
        cp_lo, cp_hi = clopper_pearson_interval(3, 100, 0.95)
        self.assertAlmostEqual(cp_lo, 0.00622997, places=6)
        self.assertAlmostEqual(cp_hi, 0.08517605, places=6)

        w_lo, w_hi = wilson_score_interval(3, 100, 0.95)
        self.assertGreaterEqual(w_lo, 0.0)
        self.assertLessEqual(w_hi, 1.0)
        self.assertAlmostEqual(w_lo, 0.0102545, places=5)
        self.assertAlmostEqual(w_hi, 0.0845194, places=5)

        # Evento raro deve selecionar Clopper-Pearson automaticamente (np < 5 ou x < 5)
        ci_rare = compute_binomial_ci(
            successes=1,
            trials=10_000,
            theoretical_probability=1.0 / 50_063_860.0,
            confidence_level=0.95,
        )
        self.assertFalse(ci_rare.normal_approximation_valid)
        self.assertEqual(ci_rare.recommended_method, "clopper_pearson")
        self.assertGreaterEqual(ci_rare.recommended_lower, 0.0)

        # Evento frequente (np >= 5 e x >= 5) valida aproximação normal e recomenda Wilson
        ci_freq = compute_binomial_ci(
            successes=5_000,
            trials=10_000,
            theoretical_probability=0.5,
            confidence_level=0.95,
        )
        self.assertTrue(ci_freq.normal_approximation_valid)
        self.assertEqual(ci_freq.recommended_method, "wilson")
        self.assertLess(ci_freq.recommended_lower, 0.5)
        self.assertGreater(ci_freq.recommended_upper, 0.5)

    def test_parity_distribution_and_histogram_summary_stats(self) -> None:
        parity = build_parity_distribution(
            even_counts=[10, 50, 200, 480, 200, 50, 10],
            universe_size=60,
            drawn_count=6,
            num_simulations=1_000,
            confidence_level=0.95,
        )
        self.assertAlmostEqual(sum(r["theoretical_probability"] for r in parity), 1.0, places=12)
        self.assertAlmostEqual(parity[3]["theoretical_probability"], comb(30, 3) * comb(30, 3) / comb(60, 6), places=12)

        # Histograma determinístico [10 (x1), 20 (x2), 30 (x1), 40 (x1)] -> média 24, mediana 20
        hist = [0] * 41
        hist[10] = 1
        hist[20] = 2
        hist[30] = 1
        hist[40] = 1
        stats = summarize_integer_histogram(hist, 5)
        self.assertAlmostEqual(stats["mean"], 24.0, places=10)
        self.assertAlmostEqual(stats["median"], 20.0, places=10)
        self.assertEqual(stats["min"], 10)
        self.assertEqual(stats["max"], 40)
        self.assertAlmostEqual(stats["std_dev"], 11.40175425, places=6)

        sum_mean, sum_std = compute_theoretical_sum_moments(60, 6)
        self.assertAlmostEqual(sum_mean, 183.0, places=10)
        self.assertGreater(sum_std, 0.0)

        hit_mean, hit_std = compute_theoretical_hit_moments(60, 6, 6)
        self.assertAlmostEqual(hit_mean, 0.6, places=10)
        self.assertGreater(hit_std, 0.0)


if __name__ == "__main__":
    unittest.main()
