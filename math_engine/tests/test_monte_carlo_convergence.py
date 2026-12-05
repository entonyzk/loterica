"""Testes unitários de pontos de convergência estatística (Etapa 5.1)."""

from __future__ import annotations

import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.monte_carlo.engine import MonteCarloEngine  # noqa: E402
from app.monte_carlo.validation import build_observation_points  # noqa: E402


class TestMonteCarloConvergence(unittest.TestCase):
    def test_observation_points_adjust_to_total_simulations(self) -> None:
        self.assertEqual(build_observation_points(1_000), (1_000,))
        self.assertEqual(build_observation_points(10_000), (1_000, 5_000, 10_000))
        self.assertEqual(build_observation_points(100_000), (1_000, 5_000, 10_000, 50_000, 100_000))
        self.assertEqual(
            build_observation_points(1_000_000),
            (1_000, 5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000),
        )
        self.assertEqual(build_observation_points(12_000), (1_000, 5_000, 10_000, 12_000))
        self.assertEqual(build_observation_points(500), (50, 125, 250, 375, 500))

    def test_convergence_checkpoints_are_batch_size_invariant_and_honest(self) -> None:
        engine = MonteCarloEngine()
        r_a = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=10_000,
            batch_size=777,
            seed=2025,
            reference_bet=[5, 14, 27, 33, 45, 59],
        )
        r_b = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=10_000,
            batch_size=4_500,
            seed=2025,
            reference_bet=[5, 14, 27, 33, 45, 59],
        )

        self.assertEqual(
            r_a.convergence_report["checkpoints"],
            r_b.convergence_report["checkpoints"],
        )
        self.assertEqual(
            r_a.convergence_report["summary"]["observation_points"],
            [1_000, 5_000, 10_000],
        )
        # Nunca declara convergência perfeita automaticamente
        self.assertFalse(r_a.convergence_report["summary"]["converged_guaranteed"])
        self.assertIn("Lei dos Grandes Números", r_a.convergence_report["convergence_disclaimer"])

    def test_empirical_error_decreases_substantially_from_1k_to_50k(self) -> None:
        engine = MonteCarloEngine()
        res = engine.simulate(
            lottery_code="lotofacil",
            num_simulations=50_000,
            batch_size=10_000,
            seed=314159,
            reference_bet=list(range(1, 16)),
            observation_points=[1_000, 10_000, 50_000],
        )
        summary = res.convergence_report["summary"]
        self.assertLess(
            summary["final_mean_number_abs_diff"],
            summary["initial_mean_number_abs_diff"],
        )
        self.assertLess(
            summary["final_hit_tvd"],
            summary["initial_hit_tvd"],
        )


if __name__ == "__main__":
    unittest.main()
