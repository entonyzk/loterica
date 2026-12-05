"""Testes unitários de validação de regras, limites e parâmetros Monte Carlo (Etapa 5.1)."""

from __future__ import annotations

import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.models.registry import REGISTERED_LOTTERY_SPECS, UnregisteredLotteryError  # noqa: E402
from app.monte_carlo.validation import (  # noqa: E402
    MAX_BATCH_SIZE,
    MAX_SIMULATIONS,
    validate_game_configurations,
    validate_simulation_config,
)


class TestMonteCarloValidation(unittest.TestCase):
    def test_uses_single_source_of_truth_from_registry(self) -> None:
        mega_cfg = validate_simulation_config(lottery_code="mega-sena", num_simulations=1_000, seed=1)
        mega_spec = REGISTERED_LOTTERY_SPECS["mega-sena"]
        self.assertEqual(mega_cfg.universe_size, mega_spec.universe_size)
        self.assertEqual(mega_cfg.drawn_count, mega_spec.drawn_count)

        loto_cfg = validate_simulation_config(lottery_code="lotofacil", num_simulations=1_000, seed=1)
        loto_spec = REGISTERED_LOTTERY_SPECS["lotofacil"]
        self.assertEqual(loto_cfg.universe_size, loto_spec.universe_size)
        self.assertEqual(loto_cfg.drawn_count, loto_spec.drawn_count)

    def test_rejects_unregistered_and_unimplemented_modalities(self) -> None:
        with self.assertRaises(UnregisteredLotteryError):
            validate_simulation_config(lottery_code="loteria-inexistente", num_simulations=100, seed=1)

        for pending_code in ("quina", "lotomania", "timemania", "mais-milionaria", "super-sete"):
            with self.assertRaises(NotImplementedError):
                validate_simulation_config(lottery_code=pending_code, num_simulations=100, seed=1)

    def test_rejects_invalid_simulation_counts_batches_and_seeds(self) -> None:
        for bad_n in (0, -10, MAX_SIMULATIONS + 1, 100.5, True):
            with self.assertRaises(ValueError):
                validate_simulation_config(lottery_code="mega-sena", num_simulations=bad_n)  # type: ignore[arg-type]

        for bad_batch in (0, -1, MAX_BATCH_SIZE + 1, 50.5, False):
            with self.assertRaises(ValueError):
                validate_simulation_config(
                    lottery_code="mega-sena",
                    num_simulations=1_000,
                    batch_size=bad_batch,  # type: ignore[arg-type]
                )

        for bad_seed in (-1, 1.5, True):
            with self.assertRaises(ValueError):
                validate_simulation_config(
                    lottery_code="mega-sena",
                    num_simulations=1_000,
                    seed=bad_seed,  # type: ignore[arg-type]
                )

        with self.assertRaises(ValueError):
            validate_simulation_config(
                lottery_code="mega-sena",
                num_simulations=1_000,
                confidence_level=0.80,
            )

    def test_rejects_invalid_drawn_count_and_reference_bets(self) -> None:
        # Não permite alterar quantidade sorteada oficial
        with self.assertRaises(ValueError):
            validate_simulation_config(lottery_code="mega-sena", num_simulations=100, drawn_count=7)
        with self.assertRaises(ValueError):
            validate_simulation_config(lottery_code="lotofacil", num_simulations=100, drawn_count=14)

        # Aposta com dezenas repetidas, fora do universo ou quantidade inválida
        with self.assertRaises(ValueError):
            validate_simulation_config(
                lottery_code="mega-sena",
                num_simulations=100,
                reference_bet=[1, 2, 3, 4, 5, 5],
            )
        with self.assertRaises(ValueError):
            validate_simulation_config(
                lottery_code="mega-sena",
                num_simulations=100,
                reference_bet=[0, 2, 3, 4, 5, 6],
            )
        with self.assertRaises(ValueError):
            validate_simulation_config(
                lottery_code="mega-sena",
                num_simulations=100,
                reference_bet=[1, 2, 3, 4, 5, 61],
            )
        with self.assertRaises(ValueError):
            validate_simulation_config(
                lottery_code="mega-sena",
                num_simulations=100,
                reference_bet=[1, 2, 3, 4, 5],
            )
        with self.assertRaises(ValueError):
            validate_simulation_config(
                lottery_code="lotofacil",
                num_simulations=100,
                reference_bet=list(range(1, 15)),
            )

    def test_validates_game_configurations_comparison_inputs(self) -> None:
        with self.assertRaises(ValueError):
            validate_game_configurations(lottery_code="mega-sena", configurations=[])
        with self.assertRaises(ValueError):
            validate_game_configurations(
                lottery_code="mega-sena",
                configurations=[
                    {"name": "Igual", "chosen_count": 6},
                    {"name": "Igual", "chosen_count": 7},
                ],
            )
        with self.assertRaises(ValueError):
            validate_game_configurations(
                lottery_code="mega-sena",
                configurations=[{"name": "Inválida", "chosen_count": 21}],
            )


if __name__ == "__main__":
    unittest.main()
