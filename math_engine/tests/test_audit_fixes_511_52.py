"""Testes obrigatórios das 4 correções da auditoria 5.1.1 + 5.2 (LOTUS AI)."""

from __future__ import annotations

from math import comb
import sys
import tracemalloc
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.monte_carlo import MonteCarloEngine  # noqa: E402
from app.scenario_lab import (  # noqa: E402
    ScenarioLab,
    VerifiedTariffRecord,
    build_configuration_cost_analysis,
    resolve_active_verified_tariff,
)


def _sample_tariff_dict(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "lottery_code": "mega-sena",
        "version_number": 10,
        "simple_bet_price_cents": 600,
        "valid_from": "2025-01-01T00:00:00+00:00",
        "valid_to": None,
        "official_source": "Fonte Oficial Auditada",
        "source_url": "https://loterias.caixa.gov.br",
        "is_verified": True,
        "notes": "Teste estrito de tarifa",
    }
    base.update(overrides)
    return base


class TestAuditFixes511And52(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = MonteCarloEngine()
        self.lab = ScenarioLab(self.engine)

    # =========================================================================
    # CORREÇÃO 1 — VALIDAÇÃO ESTRITA DE TARIFAS
    # =========================================================================
    def test_c1_01_is_verified_true_authorizes_tariff_and_cost(self) -> None:
        resolved = resolve_active_verified_tariff(
            lottery_code="mega-sena",
            reference_date="2026-01-15T12:00:00Z",
            tariff_records=[_sample_tariff_dict(is_verified=True, simple_bet_price_cents=600)],
        )
        self.assertIsNotNone(resolved)
        assert resolved is not None
        self.assertIs(resolved.is_verified, True)

        cost = build_configuration_cost_analysis(
            name="Múltipla 7",
            lottery_code="mega-sena",
            equivalent_simple_combinations=7,
            active_tariff=resolved,
        )
        self.assertTrue(cost["cost_available"])
        self.assertEqual(cost["total_cost_cents"], 4200)

    def test_c1_02_is_verified_false_blocks_tariff_and_cost(self) -> None:
        records = [_sample_tariff_dict(is_verified=False, simple_bet_price_cents=600)]
        resolved = resolve_active_verified_tariff(
            lottery_code="mega-sena",
            reference_date="2026-01-15T12:00:00Z",
            tariff_records=records,
        )
        self.assertIsNone(resolved)

        rec = VerifiedTariffRecord(**_sample_tariff_dict(is_verified=False))  # type: ignore[arg-type]
        cost = build_configuration_cost_analysis(
            name="Simples 6",
            lottery_code="mega-sena",
            equivalent_simple_combinations=1,
            active_tariff=rec,
            explicit_bet_cost_cents=600,
        )
        self.assertFalse(cost["cost_available"])
        self.assertIsNone(cost["total_cost_cents"])

    def test_c1_03_string_false_is_strictly_rejected(self) -> None:
        with self.assertRaises(ValueError):
            resolve_active_verified_tariff(
                lottery_code="mega-sena",
                reference_date="2026-01-15T12:00:00Z",
                tariff_records=[_sample_tariff_dict(is_verified="false")],
            )

    def test_c1_04_string_true_is_strictly_rejected(self) -> None:
        with self.assertRaises(ValueError):
            resolve_active_verified_tariff(
                lottery_code="mega-sena",
                reference_date="2026-01-15T12:00:00Z",
                tariff_records=[_sample_tariff_dict(is_verified="true")],
            )

    def test_c1_05_integer_zero_is_strictly_rejected(self) -> None:
        with self.assertRaises(ValueError):
            resolve_active_verified_tariff(
                lottery_code="mega-sena",
                reference_date="2026-01-15T12:00:00Z",
                tariff_records=[_sample_tariff_dict(is_verified=0)],
            )

    def test_c1_06_integer_one_is_strictly_rejected(self) -> None:
        with self.assertRaises(ValueError):
            resolve_active_verified_tariff(
                lottery_code="mega-sena",
                reference_date="2026-01-15T12:00:00Z",
                tariff_records=[_sample_tariff_dict(is_verified=1)],
            )

    def test_c1_07_missing_is_verified_key_is_rejected(self) -> None:
        bad = _sample_tariff_dict()
        bad.pop("is_verified")
        with self.assertRaises(ValueError):
            resolve_active_verified_tariff(
                lottery_code="mega-sena",
                reference_date="2026-01-15T12:00:00Z",
                tariff_records=[bad],
            )

    def test_c1_08_verified_tariff_record_with_invalid_types_rejected(self) -> None:
        with self.assertRaises(ValueError):
            VerifiedTariffRecord(**_sample_tariff_dict(is_verified="false"))  # type: ignore[arg-type]

        with self.assertRaises(ValueError):
            VerifiedTariffRecord(**_sample_tariff_dict(is_verified=None))  # type: ignore[arg-type]

        with self.assertRaises(ValueError):
            VerifiedTariffRecord(**_sample_tariff_dict(simple_bet_price_cents=True))  # type: ignore[arg-type]

        # Mesmo que um objeto já instanciado seja adulterado por object.__setattr__,
        # resolve_active_verified_tariff e build_configuration_cost_analysis revalidam e rejeitam.
        valid = VerifiedTariffRecord(**_sample_tariff_dict(is_verified=True))  # type: ignore[arg-type]
        object.__setattr__(valid, "is_verified", "false")
        with self.assertRaises(ValueError):
            resolve_active_verified_tariff(
                lottery_code="mega-sena",
                reference_date="2026-01-15T12:00:00Z",
                tariff_records=[valid],
            )
        with self.assertRaises(ValueError):
            build_configuration_cost_analysis(
                name="Adulterada",
                lottery_code="mega-sena",
                equivalent_simple_combinations=1,
                active_tariff=valid,
            )

    # =========================================================================
    # CORREÇÃO 2 — COBERTURA COM APOSTAS CANÔNICAS VS EXPLÍCITAS
    # =========================================================================
    def test_c2_01_canonical_bets_mark_aggregate_and_redundancy_undetermined(self) -> None:
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=500,
            seed=2026,
            configurations=[
                {"name": "Canônica 6", "chosen_count": 6},
                {"name": "Canônica 7", "chosen_count": 7},
            ],
        )
        cov = report.coverage_analysis
        ens = cov["ensemble_coverage"]
        overlap = report.overlap_analysis

        self.assertFalse(cov["is_aggregate_coverage_determined"])
        self.assertEqual(cov["canonical_configurations"], ["Canônica 6", "Canônica 7"])
        self.assertFalse(ens["is_determined"])
        self.assertEqual(ens["determination_status"], "undetermined_canonical_configurations_present")
        self.assertIn("Canônica 6", ens["undetermined_reason"])
        self.assertIsNone(ens["distinct_covered_drawn_subsets_count"])
        self.assertIsNone(ens["redundant_drawn_subsets_count"])
        self.assertIsNone(ens["redundancy_percentage"])
        self.assertIsNone(ens["ensemble_space_coverage_fraction"])
        self.assertEqual(ens["nominal_equivalent_simple_combinations"], 8)
        self.assertEqual(cov["pairwise_subset_intersections"], [])
        self.assertFalse(overlap["is_portfolio_overlap_determined"])
        self.assertFalse(overlap["ensemble_redundancy"]["is_determined"])
        self.assertIsNone(overlap["ensemble_redundancy"]["redundant_drawn_subsets_count"])

        # Coberturas individuais C(k, s) permanecem exatas e exclusividade conjunta fica None
        self.assertEqual(cov["per_configuration"][0]["covered_drawn_subsets_count"], comb(6, 6))
        self.assertEqual(cov["per_configuration"][1]["covered_drawn_subsets_count"], comb(7, 6))
        self.assertIsNone(cov["per_configuration"][0]["exclusive_drawn_subsets_count"])
        self.assertIsNone(cov["per_configuration"][1]["shared_with_other_configs_subsets_count"])
        self.assertIsNotNone(cov["canonical_symmetry_notice"])

        # Cenário misto (1 explícita + 1 canônica) também não pode fabricar interseção conjunta
        mixed = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=300,
            seed=2026,
            configurations=[
                {"name": "Explícita 6", "reference_bet": [10, 20, 30, 40, 50, 60]},
                {"name": "Canônica 7", "chosen_count": 7},
            ],
        )
        self.assertFalse(mixed.coverage_analysis["is_aggregate_coverage_determined"])
        self.assertIsNone(mixed.coverage_analysis["ensemble_coverage"]["distinct_covered_drawn_subsets_count"])
        self.assertEqual(mixed.coverage_analysis["pairwise_subset_intersections"], [])

    def test_c2_02_explicit_disjoint_bets_6_and_7_exact_zero_redundancy(self) -> None:
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=500,
            seed=2026,
            configurations=[
                {"name": "Simples 6", "reference_bet": [1, 2, 3, 4, 5, 6]},
                {"name": "Múltipla 7", "reference_bet": [11, 12, 13, 14, 15, 16, 17]},
            ],
        )
        cov = report.coverage_analysis
        ens = cov["ensemble_coverage"]

        self.assertTrue(cov["is_aggregate_coverage_determined"])
        self.assertTrue(ens["is_determined"])
        self.assertEqual(ens["nominal_equivalent_simple_combinations"], 8)
        self.assertEqual(ens["distinct_covered_drawn_subsets_count"], 8)
        self.assertEqual(ens["redundant_drawn_subsets_count"], 0)
        self.assertEqual(ens["redundancy_percentage"], 0.0)
        self.assertEqual(cov["per_configuration"][0]["exclusive_drawn_subsets_count"], 1)
        self.assertEqual(cov["per_configuration"][1]["exclusive_drawn_subsets_count"], 7)
        self.assertEqual(cov["pairwise_subset_intersections"][0]["shared_drawn_subsets_count"], 0)

    def test_c2_03_explicit_overlapping_bets_6_and_7_reduce_distinct_union(self) -> None:
        # A aposta de 6 dezenas [1..6] está inteiramente contida na múltipla de 7 [1..7]
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=500,
            seed=2026,
            configurations=[
                {"name": "Contida 6", "reference_bet": [1, 2, 3, 4, 5, 6]},
                {"name": "Contém 7", "reference_bet": [1, 2, 3, 4, 5, 6, 7]},
            ],
        )
        cov = report.coverage_analysis
        ens = cov["ensemble_coverage"]

        self.assertTrue(ens["is_determined"])
        self.assertEqual(ens["nominal_equivalent_simple_combinations"], 8)
        self.assertEqual(ens["distinct_covered_drawn_subsets_count"], 7)
        self.assertEqual(ens["redundant_drawn_subsets_count"], 1)
        self.assertAlmostEqual(ens["redundancy_percentage"], 12.5, places=6)
        self.assertEqual(cov["per_configuration"][0]["exclusive_drawn_subsets_count"], 0)
        self.assertEqual(cov["per_configuration"][0]["shared_with_other_configs_subsets_count"], 1)
        self.assertEqual(cov["per_configuration"][1]["exclusive_drawn_subsets_count"], 6)
        self.assertEqual(cov["pairwise_subset_intersections"][0]["shared_drawn_subsets_count"], 1)

    def test_c2_04_individual_vs_ensemble_coverage_explicitly_distinguished(self) -> None:
        # Duas apostas de 7 dezenas compartilhando 6 dezenas: C(7,6)=7 individuais cada;
        # união real = 7 + 7 - 1 = 13 (não 14), garantindo separação explícita sem garantir prêmio.
        report = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            num_simulations=400,
            seed=10,
            configurations=[
                {"name": "G7_A", "reference_bet": [1, 2, 3, 4, 5, 6, 7]},
                {"name": "G7_B", "reference_bet": [1, 2, 3, 4, 5, 6, 8]},
            ],
        )
        per_cfg = report.coverage_analysis["per_configuration"]
        ens = report.coverage_analysis["ensemble_coverage"]

        self.assertEqual(per_cfg[0]["covered_drawn_subsets_count"], 7)
        self.assertEqual(per_cfg[1]["covered_drawn_subsets_count"], 7)
        self.assertEqual(ens["nominal_equivalent_simple_combinations"], 14)
        self.assertEqual(ens["distinct_covered_drawn_subsets_count"], 13)
        self.assertNotEqual(
            per_cfg[0]["space_coverage_fraction"],
            ens["ensemble_space_coverage_fraction"],
        )
        self.assertFalse(per_cfg[0]["guarantees_win"])
        self.assertFalse(ens["guarantees_win"])

    # =========================================================================
    # CORREÇÃO 3 — ASSINATURAS DE REPRODUTIBILIDADE
    # =========================================================================
    def _baseline_lab_kwargs(self) -> dict[str, object]:
        return {
            "lottery_code": "mega-sena",
            "num_simulations": 600,
            "batch_size": 300,
            "seed": 4242,
            "reference_date": "2026-01-15T12:00:00Z",
            "configurations": [
                {"name": "S6", "chosen_count": 6},
                {"name": "M7", "chosen_count": 7},
            ],
        }

    def test_c3_01_signature_changes_when_seed_changes(self) -> None:
        mc1 = self.engine.simulate(lottery_code="mega-sena", num_simulations=300, batch_size=150, seed=101, chosen_count=6)
        mc2 = self.engine.simulate(lottery_code="mega-sena", num_simulations=300, batch_size=150, seed=102, chosen_count=6)
        self.assertNotEqual(mc1.metadata.reproducibility_signature, mc2.metadata.reproducibility_signature)

        kw1 = self._baseline_lab_kwargs()
        kw2 = {**kw1, "seed": 4243}
        r1 = self.lab.compare_scenarios(**kw1)  # type: ignore[arg-type]
        r2 = self.lab.compare_scenarios(**kw2)  # type: ignore[arg-type]
        self.assertNotEqual(r1.reproducibility_signature, r2.reproducibility_signature)

    def test_c3_02_signature_changes_when_configuration_changes(self) -> None:
        kw1 = self._baseline_lab_kwargs()
        kw2 = {
            **kw1,
            "configurations": [
                {"name": "S6", "chosen_count": 6},
                {"name": "M8", "chosen_count": 8},
            ],
        }
        r1 = self.lab.compare_scenarios(**kw1)  # type: ignore[arg-type]
        r2 = self.lab.compare_scenarios(**kw2)  # type: ignore[arg-type]
        self.assertNotEqual(r1.reproducibility_signature, r2.reproducibility_signature)

    def test_c3_03_signature_changes_when_batch_size_changes(self) -> None:
        mc1 = self.engine.simulate(lottery_code="mega-sena", num_simulations=600, batch_size=200, seed=77, chosen_count=6)
        mc2 = self.engine.simulate(lottery_code="mega-sena", num_simulations=600, batch_size=300, seed=77, chosen_count=6)
        self.assertNotEqual(mc1.metadata.reproducibility_signature, mc2.metadata.reproducibility_signature)
        self.assertEqual(mc1.hit_distribution, mc2.hit_distribution)

        kw1 = self._baseline_lab_kwargs()
        kw2 = {**kw1, "batch_size": 150}
        r1 = self.lab.compare_scenarios(**kw1)  # type: ignore[arg-type]
        r2 = self.lab.compare_scenarios(**kw2)  # type: ignore[arg-type]
        self.assertNotEqual(r1.reproducibility_signature, r2.reproducibility_signature)

    def test_c3_04_signature_changes_when_tariff_changes(self) -> None:
        kw1 = self._baseline_lab_kwargs()
        kw2 = {
            **kw1,
            "tariff_records": [_sample_tariff_dict(version_number=99, simple_bet_price_cents=750)],
        }
        r1 = self.lab.compare_scenarios(**kw1)  # type: ignore[arg-type]
        r2 = self.lab.compare_scenarios(**kw2)  # type: ignore[arg-type]
        self.assertNotEqual(r1.reproducibility_signature, r2.reproducibility_signature)

    def test_c3_05_signature_changes_when_reference_date_changes_and_stays_deterministic(self) -> None:
        # 2024 -> R$ 5,00 (v3); 2026 -> R$ 6,00 (v4); 2010 -> indisponível
        kw_2024 = {**self._baseline_lab_kwargs(), "reference_date": "2024-06-01T12:00:00Z"}
        kw_2026 = {**self._baseline_lab_kwargs(), "reference_date": "2026-06-01T12:00:00Z"}
        kw_2010 = {**self._baseline_lab_kwargs(), "reference_date": "2010-06-01T12:00:00Z"}

        r_2024 = self.lab.compare_scenarios(**kw_2024)  # type: ignore[arg-type]
        r_2026 = self.lab.compare_scenarios(**kw_2026)  # type: ignore[arg-type]
        r_2010 = self.lab.compare_scenarios(**kw_2010)  # type: ignore[arg-type]
        self.assertEqual(len({r_2024.reproducibility_signature, r_2026.reproducibility_signature, r_2010.reproducibility_signature}), 3)

        # Sem reference_date explícita, execuções seguidas permanecem determinísticas (sem timestamp de segundo/microsegundo)
        kw_auto = {k: v for k, v in self._baseline_lab_kwargs().items() if k != "reference_date"}
        a1 = self.lab.compare_scenarios(**kw_auto)  # type: ignore[arg-type]
        a2 = self.lab.compare_scenarios(**kw_auto)  # type: ignore[arg-type]
        self.assertEqual(a1.reproducibility_signature, a2.reproducibility_signature)

    # =========================================================================
    # CORREÇÃO 4 — MONITORAMENTO DE MEMÓRIA REAL E NÃO DESTRUTIVO
    # =========================================================================
    def test_c4_01_shared_stream_compare_configurations_tracks_real_memory(self) -> None:
        if tracemalloc.is_tracing():
            tracemalloc.stop()

        res = self.engine.compare_configurations(
            lottery_code="mega-sena",
            configurations=[
                {"name": "S6", "chosen_count": 6},
                {"name": "M7", "chosen_count": 7},
                {"name": "M8", "chosen_count": 8},
            ],
            num_simulations=2_000,
            batch_size=1_000,
            seed=99,
            independent_streams=False,
            track_memory=True,
        )
        self.assertTrue(res.track_memory_enabled)
        self.assertGreater(res.peak_traced_memory_bytes, 0)
        self.assertEqual(res.memory_tracking_scope, "shared_draw_stream_isolated_tracemalloc")
        self.assertFalse(tracemalloc.is_tracing())

        lab_rep = self.lab.compare_scenarios(
            lottery_code="mega-sena",
            configurations=[
                {"name": "S6", "chosen_count": 6},
                {"name": "M7", "chosen_count": 7},
            ],
            num_simulations=1_500,
            batch_size=500,
            seed=99,
            track_memory=True,
        )
        self.assertTrue(lab_rep.track_memory_enabled)
        self.assertGreater(lab_rep.peak_traced_memory_bytes, 0)
        self.assertEqual(lab_rep.memory_tracking_scope, "shared_draw_stream_isolated_tracemalloc")
        self.assertFalse(tracemalloc.is_tracing())

    def test_c4_02_external_tracemalloc_session_is_never_stopped_or_reset(self) -> None:
        if tracemalloc.is_tracing():
            tracemalloc.stop()

        tracemalloc.start()
        canary: list[bytes] | None = None
        try:
            # Aloca buffer externo grande (~2 MiB) para estabelecer pico prévio no chamador
            canary = [b"x" * (1024 * 1024), b"y" * (1024 * 1024)]
            baseline_cur, baseline_peak = tracemalloc.get_traced_memory()
            self.assertGreaterEqual(baseline_peak, 2 * 1024 * 1024)
            del canary
            canary = None

            # Mesmo após liberar `canary`, o pico da sessão externa deve ser preservado (não zerado por reset_peak!)
            sim_res = self.engine.simulate(
                lottery_code="mega-sena",
                num_simulations=500,
                batch_size=250,
                seed=555,
                chosen_count=6,
                track_memory=True,
            )
            self.assertTrue(tracemalloc.is_tracing())
            after_sim_cur, after_sim_peak = tracemalloc.get_traced_memory()
            self.assertGreaterEqual(after_sim_peak, baseline_peak)
            self.assertGreaterEqual(sim_res.metadata.peak_traced_memory_bytes, baseline_peak)

            comp_shared = self.engine.compare_configurations(
                lottery_code="mega-sena",
                configurations=[
                    {"name": "A", "chosen_count": 6},
                    {"name": "B", "chosen_count": 7},
                ],
                num_simulations=500,
                batch_size=250,
                seed=555,
                independent_streams=False,
                track_memory=True,
            )
            self.assertTrue(tracemalloc.is_tracing())
            self.assertEqual(
                comp_shared.memory_tracking_scope,
                "shared_draw_stream_existing_tracemalloc_session",
            )
            self.assertGreaterEqual(comp_shared.peak_traced_memory_bytes, after_sim_peak)
            _, after_shared_peak = tracemalloc.get_traced_memory()
            self.assertGreaterEqual(after_shared_peak, baseline_peak)

            comp_indep = self.engine.compare_configurations(
                lottery_code="mega-sena",
                configurations=[
                    {"name": "A", "chosen_count": 6},
                    {"name": "B", "chosen_count": 7},
                ],
                num_simulations=400,
                batch_size=200,
                seed=555,
                independent_streams=True,
                track_memory=True,
            )
            self.assertTrue(tracemalloc.is_tracing())
            self.assertEqual(
                comp_indep.memory_tracking_scope,
                "independent_streams_existing_tracemalloc_session",
            )
            _, after_indep_peak = tracemalloc.get_traced_memory()
            self.assertGreaterEqual(after_indep_peak, baseline_peak)
            _ = (baseline_cur, after_sim_cur)
        finally:
            if tracemalloc.is_tracing():
                tracemalloc.stop()


if __name__ == "__main__":
    unittest.main()
