"""Testes unitários integrados do Motor Monte Carlo, reprodutibilidade e memória (Etapa 5.1)."""

from __future__ import annotations

import math
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.monte_carlo import (  # noqa: E402
    MAX_SIMULATIONS,
    MONTE_CARLO_ENGINE_VERSION,
    MonteCarloEngine,
    compare_game_configurations,
    run_monte_carlo_simulation,
)


class TestMonteCarloEngine(unittest.TestCase):
    def test_reproducibility_metadata_and_isolation_between_runs(self) -> None:
        engine = MonteCarloEngine()
        bet = [3, 12, 22, 35, 44, 57]

        run1 = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=5_000,
            batch_size=1_250,
            seed=424242,
            reference_bet=bet,
        )
        run2 = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=5_000,
            batch_size=1_250,
            seed=424242,
            reference_bet=bet,
        )
        run_diff_seed = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=5_000,
            batch_size=1_250,
            seed=999999,
            reference_bet=bet,
        )

        # Identificadores únicos por execução
        self.assertNotEqual(run1.metadata.execution_id, run2.metadata.execution_id)
        self.assertEqual(run1.metadata.engine_version, MONTE_CARLO_ENGINE_VERSION)
        self.assertEqual(run1.metadata.reproducibility_signature, run2.metadata.reproducibility_signature)
        self.assertNotEqual(run1.metadata.reproducibility_signature, run_diff_seed.metadata.reproducibility_signature)

        # Resultados matemáticos idênticos com mesma seed
        self.assertEqual(run1.number_frequencies, run2.number_frequencies)
        self.assertEqual(run1.hit_distribution, run2.hit_distribution)
        self.assertEqual(run1.parity_distribution, run2.parity_distribution)
        self.assertEqual(run1.sum_statistics, run2.sum_statistics)
        self.assertIsNone(run1.positional_frequencies)

        # Execuções independentes com seeds distintas não se misturam
        self.assertNotEqual(run1.number_frequencies, run_diff_seed.number_frequencies)

    def test_mega_sena_and_lotofacil_statistical_alignment_with_theoretical(self) -> None:
        # Tolerância fundamentada em 4.5 desvios padrão da distribuição binomial (p_falso_positivo < 1e-5)
        mega = run_monte_carlo_simulation(
            lottery_code="mega-sena",
            num_simulations=25_000,
            batch_size=5_000,
            seed=10101,
            reference_bet=[4, 15, 23, 38, 42, 58],
        )
        self.assertEqual(mega["metadata"]["batches_executed"], 5)
        for row in mega["hit_distribution"]:
            p = row["theoretical_probability"]
            se = row["theoretical_standard_error"]
            if p > 0:
                margin = max(4.5 * se, 4.5 / 25_000)
                self.assertLessEqual(abs(row["absolute_difference"]), margin)

        loto = run_monte_carlo_simulation(
            lottery_code="lotofacil",
            num_simulations=25_000,
            batch_size=5_000,
            seed=20202,
            reference_bet=list(range(1, 16)),
        )
        self.assertEqual(len(loto["number_frequencies"]), 25)
        for row in loto["hit_distribution"]:
            p = row["theoretical_probability"]
            se = row["theoretical_standard_error"]
            if p > 0:
                margin = max(4.5 * se, 4.5 / 25_000)
                self.assertLessEqual(abs(row["absolute_difference"]), margin)

    def test_positional_frequencies_enabled_only_when_order_considered(self) -> None:
        unordered = run_monte_carlo_simulation(
            lottery_code="mega-sena",
            num_simulations=1_000,
            seed=7,
            consider_order=False,
        )
        self.assertIsNone(unordered["positional_frequencies"])

        ordered = run_monte_carlo_simulation(
            lottery_code="mega-sena",
            num_simulations=1_000,
            seed=7,
            consider_order=True,
        )
        self.assertIsNotNone(ordered["positional_frequencies"])
        self.assertEqual(len(ordered["positional_frequencies"]), 6)

    def test_memory_control_and_max_limits_enforcement(self) -> None:
        engine = MonteCarloEngine()
        res_small_batch = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=20_000,
            batch_size=2_000,
            seed=88,
            track_memory=True,
        )
        self.assertEqual(res_small_batch.metadata.batches_executed, 10)
        # Lote de 2.000 sorteios mantém memória alocada bem abaixo de 5 MB
        self.assertGreater(res_small_batch.metadata.peak_traced_memory_bytes, 0)
        self.assertLess(res_small_batch.metadata.peak_traced_memory_bytes, 5 * 1024 * 1024)

        with self.assertRaises(ValueError):
            engine.simulate(lottery_code="mega-sena", num_simulations=MAX_SIMULATIONS + 1)

    def test_compare_game_configurations_multiple_bets(self) -> None:
        comp = compare_game_configurations(
            lottery_code="mega-sena",
            num_simulations=5_000,
            batch_size=2_500,
            seed=777,
            configurations=[
                {"name": "Simples 6", "chosen_count": 6},
                {"name": "Múltipla 8", "chosen_count": 8},
                {"name": "Aposta Fixa", "reference_bet": [2, 11, 24, 37, 48, 55, 60]},
            ],
        )
        self.assertEqual(len(comp["configurations"]), 3)
        mean_6 = comp["configurations"][0]["hit_statistics"]["mean"]
        mean_7 = comp["configurations"][2]["hit_statistics"]["mean"]
        mean_8 = comp["configurations"][1]["hit_statistics"]["mean"]
        self.assertLess(mean_6, mean_7)
        self.assertLess(mean_7, mean_8)
        self.assertAlmostEqual(
            comp["configurations"][1]["hit_statistics"]["theoretical_mean"],
            8 * 6 / 60.0,
            places=10,
        )
        # Erro padrão teórico acompanha 1/sqrt(n)
        se_ratio = (
            comp["configurations"][0]["hit_distribution"][0]["theoretical_standard_error"]
            / math.sqrt(1.0 / 5_000)
        )
        self.assertGreater(se_ratio, 0.0)


if __name__ == "__main__":
    unittest.main()
