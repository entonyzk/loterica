"""Testes de regressão de robustez, rastreabilidade e derivação segura de seeds (Etapa 5.1.1)."""

from __future__ import annotations

import platform
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.monte_carlo import (  # noqa: E402
    MAX_SEED_VALUE,
    MONTE_CARLO_ENGINE_VERSION,
    SEED_DERIVATION_DOMAIN,
    SEED_DERIVATION_METHOD,
    MonteCarloEngine,
    derive_configuration_seed,
)


class TestMonteCarloRobustness(unittest.TestCase):
    def test_environment_traceability_uses_real_runtime_values(self) -> None:
        engine = MonteCarloEngine()
        res = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=500,
            batch_size=250,
            seed=12345,
            reference_bet=[1, 2, 3, 4, 5, 6],
        )
        meta = res.metadata
        self.assertEqual(meta.python_version, platform.python_version())
        self.assertEqual(meta.python_implementation, platform.python_implementation())
        self.assertIn("MT19937", meta.rng_algorithm)
        self.assertIn("random.Random", meta.rng_generator_id)
        self.assertEqual(meta.engine_version, MONTE_CARLO_ENGINE_VERSION)
        self.assertEqual(meta.seed, 12345)
        self.assertEqual(len(meta.reproducibility_signature), 64)
        self.assertIn("versões diferentes do Python", meta.reproducibility_notice)

    def test_seed_equal_to_max_seed_value_no_overflow(self) -> None:
        engine = MonteCarloEngine()
        single = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=200,
            seed=MAX_SEED_VALUE,
            reference_bet=[5, 10, 15, 20, 25, 30],
        )
        self.assertEqual(single.metadata.seed, MAX_SEED_VALUE)

        configs = [{"name": f"Cfg {i + 1}", "chosen_count": 6 + (i % 4)} for i in range(10)]
        comp = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=configs,
            num_simulations=200,
            seed=MAX_SEED_VALUE,
            independent_streams=True,
        )
        self.assertEqual(comp.seed, MAX_SEED_VALUE)
        self.assertEqual(len(comp.derived_seeds), 10)
        for item in comp.derived_seeds:
            self.assertGreaterEqual(item["derived_seed"], 0)
            self.assertLessEqual(item["derived_seed"], MAX_SEED_VALUE)
        for entry in comp.configurations:
            self.assertGreaterEqual(entry["seed_used"], 0)
            self.assertLessEqual(entry["seed_used"], MAX_SEED_VALUE)

    def test_ten_configurations_independent_streams_no_collisions(self) -> None:
        engine = MonteCarloEngine()
        configs = [
            {"name": f"Aposta_{i + 1}", "reference_bet": list(range(i + 1, i + 7))}
            for i in range(10)
        ]
        comp = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=configs,
            num_simulations=300,
            seed=MAX_SEED_VALUE - 1,
            independent_streams=True,
        )
        self.assertEqual(len(comp.configurations), 10)
        self.assertEqual(comp.comparison_methodology, "independent_cryptographic_streams")
        self.assertEqual(comp.seed_derivation_method, SEED_DERIVATION_METHOD)
        seeds = [entry["seed_used"] for entry in comp.configurations]
        self.assertEqual(len(set(seeds)), 10)
        for entry in comp.configurations:
            self.assertEqual(entry["seed_domain"], SEED_DERIVATION_DOMAIN)
            self.assertGreaterEqual(entry["seed_used"], 0)
            self.assertLessEqual(entry["seed_used"], MAX_SEED_VALUE)

    def test_reproducibility_of_derived_seeds_across_runs(self) -> None:
        engine = MonteCarloEngine()
        configs = [{"name": f"Estratégia {i + 1}", "chosen_count": 6 + (i % 5)} for i in range(6)]
        c1 = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=configs,
            num_simulations=400,
            seed=987654321,
            independent_streams=True,
        )
        c2 = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=configs,
            num_simulations=400,
            seed=987654321,
            independent_streams=True,
        )
        seeds1 = [item["derived_seed"] for item in c1.derived_seeds]
        seeds2 = [item["derived_seed"] for item in c2.derived_seeds]
        self.assertEqual(seeds1, seeds2)
        for idx in range(len(configs)):
            self.assertEqual(
                c1.configurations[idx]["reproducibility_signature"],
                c2.configurations[idx]["reproducibility_signature"],
            )
            self.assertEqual(
                c1.configurations[idx]["hit_distribution"],
                c2.configurations[idx]["hit_distribution"],
            )

    def test_changing_base_seed_produces_different_derived_seed_set(self) -> None:
        engine = MonteCarloEngine()
        configs = [{"name": f"Cfg {i + 1}", "chosen_count": 15 + (i % 3)} for i in range(5)]
        c1 = engine.compare_configurations(
            lottery_code="lotofacil",
            configurations=configs,
            num_simulations=300,
            seed=100,
            independent_streams=True,
        )
        c2 = engine.compare_configurations(
            lottery_code="lotofacil",
            configurations=configs,
            num_simulations=300,
            seed=101,
            independent_streams=True,
        )
        s1 = [item["derived_seed"] for item in c1.derived_seeds]
        s2 = [item["derived_seed"] for item in c2.derived_seeds]
        self.assertNotEqual(s1, s2)
        self.assertEqual(len(set(s1).intersection(set(s2))), 0)

    def test_changing_configuration_updates_signature_and_derived_seed(self) -> None:
        engine = MonteCarloEngine()
        cfg_a = [
            {"name": "Base", "reference_bet": [1, 2, 3, 4, 5, 6]},
            {"name": "Outra", "reference_bet": [7, 8, 9, 10, 11, 12]},
        ]
        cfg_b = [
            {"name": "Base", "reference_bet": [1, 2, 3, 4, 5, 6]},
            {"name": "Outra", "reference_bet": [7, 8, 9, 10, 11, 13]},
        ]
        r_a = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=cfg_a,
            num_simulations=200,
            seed=555,
            independent_streams=True,
        )
        r_b = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=cfg_b,
            num_simulations=200,
            seed=555,
            independent_streams=True,
        )
        self.assertEqual(r_a.configurations[0]["seed_used"], r_b.configurations[0]["seed_used"])
        self.assertEqual(
            r_a.configurations[0]["reproducibility_signature"],
            r_b.configurations[0]["reproducibility_signature"],
        )
        self.assertNotEqual(r_a.configurations[1]["seed_used"], r_b.configurations[1]["seed_used"])
        self.assertNotEqual(
            r_a.configurations[1]["reproducibility_signature"],
            r_b.configurations[1]["reproducibility_signature"],
        )

    def test_shared_draw_stream_preservation_and_reproducibility(self) -> None:
        engine = MonteCarloEngine()
        configs = [
            {"name": "Simples 6", "chosen_count": 6},
            {"name": "Múltipla 7", "chosen_count": 7},
            {"name": "Múltipla 8", "chosen_count": 8},
        ]
        comp1 = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=configs,
            num_simulations=2_000,
            batch_size=500,
            seed=MAX_SEED_VALUE,
            independent_streams=False,
        )
        comp2 = engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=configs,
            num_simulations=2_000,
            batch_size=500,
            seed=MAX_SEED_VALUE,
            independent_streams=False,
        )
        self.assertTrue(comp1.same_draw_stream_for_comparison)
        self.assertEqual(comp1.comparison_methodology, "shared_paired_draw_stream")
        self.assertEqual(comp1.derived_seeds, [])
        for idx in range(3):
            self.assertEqual(comp1.configurations[idx]["seed_used"], MAX_SEED_VALUE)
            self.assertEqual(
                comp1.configurations[idx]["hit_distribution"],
                comp2.configurations[idx]["hit_distribution"],
            )

        # Verifica consistência exata do fluxo compartilhado contra simulação isolada com mesma seed
        single = engine.simulate(
            lottery_code="mega-sena",
            num_simulations=2_000,
            batch_size=500,
            seed=MAX_SEED_VALUE,
            chosen_count=7,
        )
        self.assertEqual(comp1.configurations[1]["hit_distribution"], single.hit_distribution)
        self.assertEqual(comp1.configurations[1]["hit_statistics"], single.hit_statistics)

    def test_derive_configuration_seed_handles_forced_collision_deterministically(self) -> None:
        used = set()
        first = derive_configuration_seed(
            base_seed=42,
            config_index=0,
            config_name="A",
            lottery_code="mega-sena",
            chosen_count=6,
            reference_bet=(1, 2, 3, 4, 5, 6),
            max_seed_value=MAX_SEED_VALUE,
            used_seeds=used,
        )
        # Força colisão inserindo manualmente a seed esperada sem collision avoidance
        expected_if_free = derive_configuration_seed(
            base_seed=42,
            config_index=1,
            config_name="B",
            lottery_code="mega-sena",
            chosen_count=6,
            reference_bet=(1, 2, 3, 4, 5, 7),
            max_seed_value=MAX_SEED_VALUE,
            used_seeds=None,
        )
        used_forced = {first, expected_if_free}
        second_avoided = derive_configuration_seed(
            base_seed=42,
            config_index=1,
            config_name="B",
            lottery_code="mega-sena",
            chosen_count=6,
            reference_bet=(1, 2, 3, 4, 5, 7),
            max_seed_value=MAX_SEED_VALUE,
            used_seeds=used_forced,
        )
        self.assertNotEqual(second_avoided, expected_if_free)
        self.assertGreaterEqual(second_avoided, 0)
        self.assertLessEqual(second_avoided, MAX_SEED_VALUE)


if __name__ == "__main__":
    unittest.main()
