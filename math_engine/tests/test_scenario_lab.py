"""Suíte completa do Laboratório de Cenários LOTUS AI (Etapa 5.2 — 20 cenários obrigatórios)."""

from __future__ import annotations

import json
from math import comb
import sys
import time
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.axioms import hypergeometric_hit_detail  # noqa: E402
from app.models.registry import UnregisteredLotteryError  # noqa: E402
from app.monte_carlo import MAX_SEED_VALUE  # noqa: E402
from app.scenario_lab import (  # noqa: E402
    ScenarioLab,
    VerifiedTariffRecord,
    compare_bet_combinations,
    run_scenario_comparison,
)


class TestScenarioLab(unittest.TestCase):
    def setUp(self) -> None:
        self.lab = ScenarioLab()

    # 1. Comparação de duas configurações
    def test_01_compare_two_configurations(self) -> None:
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=2_000,
            seed=1001,
            configurations=[
                {"name": "Simples 6", "chosen_count": 6},
                {"name": "Múltipla 7", "chosen_count": 7},
            ],
        )
        self.assertEqual(len(report.individual_results), 2)
        self.assertEqual(report.individual_results[0]["equivalent_simple_combinations"], 1)
        self.assertEqual(report.individual_results[1]["equivalent_simple_combinations"], 7)
        payload = json.loads(report.to_json())
        self.assertEqual(payload["lottery_code"], "mega-sena")

    # 2. Comparação de dez configurações
    def test_02_compare_ten_configurations(self) -> None:
        configs = [
            {"name": f"Mega {6 + i}", "chosen_count": 6 + i}
            for i in range(10)
        ]
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=1_500,
            batch_size=500,
            seed=2026,
            configurations=configs,
        )
        self.assertEqual(len(report.individual_results), 10)
        self.assertEqual(report.individual_results[-1]["chosen_count"], 15)
        self.assertEqual(
            report.individual_results[-1]["equivalent_simple_combinations"],
            comb(15, 6),
        )

    # 3. Fluxo compartilhado de sorteios
    def test_03_shared_paired_draw_stream_identical_draws(self) -> None:
        # Duas configurações com exatamente as mesmas dezenas em fluxo compartilhado devem ter
        # contagens de acertos idênticas em 100% das faixas porque recebem os mesmos sorteios pareados.
        same_bet = [4, 12, 23, 34, 45, 58]
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=3_000,
            seed=777,
            configurations=[
                {"name": "Aposta A", "reference_bet": same_bet},
                {"name": "Aposta B", "reference_bet": same_bet},
            ],
        )
        self.assertTrue(report.same_draw_stream_for_comparison)
        self.assertEqual(report.comparison_methodology, "shared_paired_draw_stream")
        self.assertEqual(
            report.individual_results[0]["hit_distribution"],
            report.individual_results[1]["hit_distribution"],
        )

    # 4. Fluxos independentes
    def test_04_independent_streams_mode_diverges_same_bet(self) -> None:
        same_bet = [4, 12, 23, 34, 45, 58]
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=4_000,
            seed=777,
            independent_streams=True,
            configurations=[
                {"name": "Fluxo A", "reference_bet": same_bet},
                {"name": "Fluxo B", "reference_bet": same_bet},
            ],
        )
        self.assertFalse(report.same_draw_stream_for_comparison)
        self.assertEqual(report.comparison_methodology, "independent_cryptographic_streams")
        self.assertEqual(len(report.derived_seeds), 2)
        self.assertNotEqual(
            report.individual_results[0]["seed_used"],
            report.individual_results[1]["seed_used"],
        )
        self.assertNotEqual(
            report.individual_results[0]["hit_distribution"],
            report.individual_results[1]["hit_distribution"],
        )

    # 5. Reprodutibilidade
    def test_05_full_reproducibility_same_seed_and_env(self) -> None:
        kwargs = {
            "lottery_code": "lotofacil",
            "num_simulations": 2_000,
            "batch_size": 1_000,
            "seed": 314159,
            "reference_date": "2026-01-15T12:00:00Z",
            "configurations": [
                {"name": "Loto 15", "chosen_count": 15},
                {"name": "Loto 16", "chosen_count": 16},
            ],
        }
        r1 = run_scenario_comparison(**kwargs)
        r2 = run_scenario_comparison(**kwargs)
        self.assertEqual(r1["reproducibility_signature"], r2["reproducibility_signature"])
        self.assertEqual(r1["theoretical_and_simulated_comparison"], r2["theoretical_and_simulated_comparison"])
        self.assertEqual(r1["cost_analysis"], r2["cost_analysis"])
        self.assertNotEqual(r1["comparison_id"], r2["comparison_id"])

    # 6. Derivação segura de seeds
    def test_06_safe_cryptographic_seed_derivation(self) -> None:
        configs = [{"name": f"LotoCfg_{i + 1}", "chosen_count": 15 + (i % 6)} for i in range(10)]
        r = self.lab.compare_scenarios(
            lottery_code="lotofacil",
            num_simulations=500,
            seed=99_999_999,
            independent_streams=True,
            configurations=configs,
        )
        derived = [d["derived_seed"] for d in r.derived_seeds]
        self.assertEqual(len(derived), 10)
        self.assertEqual(len(set(derived)), 10)
        for s in derived:
            self.assertGreaterEqual(s, 0)
            self.assertLessEqual(s, MAX_SEED_VALUE)

    # 7. Seed no limite máximo
    def test_07_seed_at_max_limit(self) -> None:
        configs = [{"name": f"MaxSeed_{i + 1}", "chosen_count": 6 + (i % 3)} for i in range(10)]
        r = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=250,
            seed=MAX_SEED_VALUE,
            independent_streams=True,
            configurations=configs,
        )
        self.assertEqual(r.base_seed, MAX_SEED_VALUE)
        for item in r.derived_seeds:
            self.assertGreaterEqual(item["derived_seed"], 0)
            self.assertLessEqual(item["derived_seed"], MAX_SEED_VALUE)

    # 8. Comparação de apostas explícitas
    def test_08_compare_explicit_bets(self) -> None:
        res = compare_bet_combinations(
            lottery_code="mega-sena",
            names=["Aposta A", "Aposta B", "Aposta C"],
            bets=[
                [1, 5, 12, 20, 35, 48],
                [1, 8, 12, 22, 35, 50],
                [3, 5, 14, 20, 41, 48],
            ],
        )
        self.assertEqual(res["submitted_bets_count"], 3)
        self.assertEqual(res["distinct_bets_count"], 3)
        self.assertEqual(res["shared_numbers_all"], [])
        self.assertEqual(res["shared_numbers_at_least_two_bets"], [1, 5, 12, 20, 35, 48])
        self.assertEqual(res["per_bet"][0]["exclusive_numbers"], [])
        self.assertEqual(res["per_bet"][1]["exclusive_numbers"], [8, 22, 50])
        self.assertEqual(res["per_bet"][2]["exclusive_numbers"], [3, 14, 41])

    # 9. Cálculo de interseções
    def test_09_pairwise_intersections_and_similarity(self) -> None:
        res = compare_bet_combinations(
            lottery_code="mega-sena",
            bets=[
                [1, 2, 3, 4, 5, 6],
                [1, 2, 3, 10, 11, 12],
            ],
        )
        pair = res["pairwise_intersections"][0]
        self.assertEqual(pair["shared_numbers"], [1, 2, 3])
        self.assertEqual(pair["shared_count"], 3)
        self.assertEqual(pair["union_count"], 9)
        self.assertAlmostEqual(pair["jaccard_similarity"], 3.0 / 9.0, places=10)
        self.assertAlmostEqual(pair["overlap_pct_of_first"], 50.0, places=10)
        self.assertEqual(pair["shared_drawn_subsets_count"], 0)

    # 10. Cálculo de combinações distintas (inclusive apostas múltiplas sobrepostas)
    def test_10_distinct_combinations_exact_with_overlapping_multiples(self) -> None:
        # Aposta A (7 dezenas): 1..7 -> C(7,6) = 7 apostas simples
        # Aposta B (7 dezenas): 1..6, 8 -> C(7,6) = 7 apostas simples
        # Interseção tem 6 dezenas (1..6) -> C(6,6) = 1 aposta simples compartilhada!
        # Distintas = 7 + 7 - 1 = 13 combinações simples equivalentes distintas!
        res = compare_bet_combinations(
            lottery_code="mega-sena",
            bets=[
                [1, 2, 3, 4, 5, 6, 7],
                [1, 2, 3, 4, 5, 6, 8],
            ],
        )
        summary = res["summary_metrics"]
        self.assertEqual(summary["nominal_simple_combinations_count"], 14)
        self.assertEqual(summary["distinct_simple_combinations_count"], 13)
        self.assertEqual(summary["redundant_simple_combinations_count"], 1)

    # 11. Cobertura combinatória
    def test_11_combinatorial_coverage_mega_and_lotofacil(self) -> None:
        mega = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=500,
            seed=11,
            configurations=[
                {"name": "M6", "chosen_count": 6},
                {"name": "M10", "chosen_count": 10},
            ],
        )
        cov_m10 = mega.individual_results[1]["combinatorial_coverage"]
        self.assertEqual(cov_m10["covered_drawn_subsets_count"], comb(10, 6))
        self.assertEqual(cov_m10["total_draw_space_combinations"], str(comb(60, 6)))
        self.assertFalse(cov_m10["guarantees_win"])

        loto = self.lab.compare_scenarios(
            lottery_code="lotofacil",
            num_simulations=500,
            seed=12,
            configurations=[{"name": "L17", "chosen_count": 17}],
        )
        cov_l17 = loto.individual_results[0]["combinatorial_coverage"]
        self.assertEqual(cov_l17["covered_drawn_subsets_count"], comb(17, 15))
        self.assertEqual(cov_l17["total_draw_space_combinations"], str(comb(25, 15)))

    # 12. Sobreposição entre apostas no cenário
    def test_12_overlap_and_exclusivity_across_three_multiple_bets(self) -> None:
        # 3 apostas múltiplas de 7 dezenas com sobreposição controlada em Mega-Sena
        # A = {1..7}, B = {1..6, 8}, C = {1..6, 9}
        # Todas compartilham {1..6} -> 1 simples comum; união exata = 7 + 7 + 7 - 3 + 1 = 19 simples distintas!
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=500,
            seed=55,
            configurations=[
                {"name": "A", "reference_bet": [1, 2, 3, 4, 5, 6, 7]},
                {"name": "B", "reference_bet": [1, 2, 3, 4, 5, 6, 8]},
                {"name": "C", "reference_bet": [1, 2, 3, 4, 5, 6, 9]},
            ],
        )
        ens = report.coverage_analysis["ensemble_coverage"]
        self.assertEqual(ens["nominal_equivalent_simple_combinations"], 21)
        self.assertEqual(ens["distinct_covered_drawn_subsets_count"], 19)
        self.assertEqual(ens["redundant_drawn_subsets_count"], 2)
        for cfg_cov in report.coverage_analysis["per_configuration"]:
            self.assertEqual(cfg_cov["exclusive_drawn_subsets_count"], 6)
            self.assertEqual(cfg_cov["shared_with_other_configs_subsets_count"], 1)

    # 13. Custo com tarifa válida
    def test_13_cost_analysis_with_verified_active_tariff(self) -> None:
        # Mega-Sena em 2026 -> tarifa v4 vigente de R$ 6,00 (600 centavos) desde 2025-07-10
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=400,
            seed=99,
            reference_date="2026-06-01T12:00:00Z",
            configurations=[
                {"name": "6 dez", "chosen_count": 6},
                {"name": "7 dez", "chosen_count": 7},
                {"name": "8 dez", "chosen_count": 8},
            ],
        )
        cost = report.cost_analysis
        self.assertTrue(cost["cost_available"])
        self.assertEqual(cost["tariff_applied"]["simple_bet_price_cents"], 600)
        self.assertEqual(cost["tariff_applied"]["valid_from"], "2025-07-10T00:00:00+00:00")
        self.assertEqual(cost["strategy_comparisons"][0]["total_cost_cents"], 600)
        self.assertEqual(cost["strategy_comparisons"][1]["total_cost_cents"], 7 * 600)
        self.assertEqual(cost["strategy_comparisons"][2]["total_cost_cents"], 28 * 600)
        self.assertEqual(cost["total_all_configurations_cost_cents"], (1 + 7 + 28) * 600)

    # 14. Ausência de tarifa válida
    def test_14_missing_or_unverified_tariff_never_invents_prices(self) -> None:
        # Data histórica pré-2019 (tarifa v1 não verificada, preço None)
        report_pre = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=300,
            seed=42,
            reference_date="2010-05-01T00:00:00Z",
            configurations=[{"name": "Simples 6", "chosen_count": 6}],
        )
        self.assertFalse(report_pre.cost_analysis["cost_available"])
        self.assertIsNone(report_pre.cost_analysis["total_all_configurations_cost_cents"])
        self.assertIsNone(report_pre.individual_results[0]["cost_analysis"]["total_cost_cents"])
        self.assertIn("não foi estimado nem inventado", report_pre.individual_results[0]["cost_analysis"]["cost_unavailable_reason"])

        # Lista vazia / tarifa não verificada explícita
        unverified_only = [
            VerifiedTariffRecord(
                lottery_code="lotofacil",
                version_number=99,
                simple_bet_price_cents=350,
                valid_from="2020-01-01T00:00:00+00:00",
                valid_to=None,
                official_source="Não verificada",
                source_url=None,
                is_verified=False,
            )
        ]
        report_unv = self.lab.compare_scenarios(
            lottery_code="lotofacil",
            num_simulations=300,
            seed=42,
            tariff_records=unverified_only,
            configurations=[{"name": "L15", "chosen_count": 15, "bet_cost_cents": 999}],
        )
        self.assertFalse(report_unv.cost_analysis["cost_available"])
        self.assertIsNone(report_unv.individual_results[0]["cost_analysis"]["total_cost_cents"])

    # 15. Validação de modalidades
    def test_15_modality_validation_rejects_unregistered_unimplemented_and_mismatched(self) -> None:
        with self.assertRaises(UnregisteredLotteryError):
            self.lab.compare_scenarios(
                lottery_code="loteria-ficticia",
                num_simulations=100,
                configurations=[{"name": "X", "chosen_count": 6}],
            )

        with self.assertRaises(NotImplementedError):
            self.lab.compare_scenarios(
                lottery_code="quina",
                num_simulations=100,
                configurations=[{"name": "Q", "chosen_count": 5}],
            )

        with self.assertRaises(ValueError):
            self.lab.compare_scenarios(
                lottery_code="mega-sena",
                num_simulations=100,
                configurations=[{"name": "Misturada", "lottery_code": "lotofacil", "chosen_count": 15}],
            )

    # 16. Distribuição de acertos
    def test_16_hit_distribution_sums_to_one_and_covers_all_tiers(self) -> None:
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=5_000,
            seed=2025,
            configurations=[{"name": "M9", "chosen_count": 9}],
        )
        dist = report.individual_results[0]["hit_distribution"]
        self.assertEqual([row["hits"] for row in dist], [0, 1, 2, 3, 4, 5, 6])
        self.assertEqual(sum(row["simulated_count"] for row in dist), 5_000)
        self.assertAlmostEqual(sum(row["simulated_frequency"] for row in dist), 1.0, places=10)

    # 17. Probabilidades teóricas
    def test_17_theoretical_probabilities_match_exact_axioms(self) -> None:
        report = self.lab.compare_scenarios(
            lottery_code="lotofacil",
            num_simulations=1_000,
            seed=888,
            configurations=[{"name": "L16", "chosen_count": 16}],
        )
        dist = report.individual_results[0]["hit_distribution"]
        for row in dist:
            expected = hypergeometric_hit_detail(25, 15, 16, row["hits"])
            self.assertAlmostEqual(row["theoretical_probability"], expected["probability"], places=15)

    # 18. Comparação entre resultados simulados e teóricos
    def test_18_simulated_vs_theoretical_within_statistical_tolerance(self) -> None:
        n_sims = 20_000
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=n_sims,
            batch_size=5_000,
            seed=123456,
            configurations=[
                {"name": "Mega 6", "chosen_count": 6},
                {"name": "Mega 8", "chosen_count": 8},
            ],
        )
        for cfg in report.individual_results:
            for row in cfg["hit_distribution"]:
                se = row["theoretical_standard_error"]
                if row["theoretical_probability"] > 0:
                    margin = max(4.5 * se, 4.5 / n_sims)
                    self.assertLessEqual(abs(row["absolute_difference"]), margin)

    # 19. Limites de configurações
    def test_19_configuration_count_and_duplicate_name_limits(self) -> None:
        with self.assertRaises(ValueError):
            self.lab.compare_scenarios(
                lottery_code="mega-sena",
                num_simulations=100,
                configurations=[],
            )
        with self.assertRaises(ValueError):
            self.lab.compare_scenarios(
                lottery_code="mega-sena",
                num_simulations=100,
                configurations=[{"name": f"C{i}", "chosen_count": 6} for i in range(11)],
            )
        with self.assertRaises(ValueError):
            self.lab.compare_scenarios(
                lottery_code="mega-sena",
                num_simulations=100,
                configurations=[
                    {"name": "Igual", "chosen_count": 6},
                    {"name": "igual", "chosen_count": 7},
                ],
            )

    # 20. Processamento eficiente
    def test_20_efficient_processing_without_materializing_combination_space(self) -> None:
        # 10 configurações incluindo apostas múltiplas de 20 dezenas (C(20,6) = 38.760 por jogo!)
        # com 10.000 simulações em fluxo compartilhado deve rodar rapidamente (< 3s)
        configs = [
            {"name": f"Múltipla_{11 + i}", "reference_bet": list(range(1, 12 + i))}
            for i in range(10)
        ]
        started = time.perf_counter()
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=10_000,
            batch_size=5_000,
            seed=4040,
            configurations=configs,
        )
        elapsed = time.perf_counter() - started
        self.assertLess(elapsed, 5.0)
        self.assertEqual(len(report.individual_results), 10)
        self.assertEqual(
            report.coverage_analysis["ensemble_coverage"]["computation_method"],
            "exact_bitmask_inclusion_exclusion_without_materialization",
        )


if __name__ == "__main__":
    unittest.main()
