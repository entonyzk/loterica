"""Laboratório de Cenários LOTUS AI — Comparação pareada justa, cobertura exata e custos (Etapa 5.2)."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from math import comb
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence

from ..core.axioms import INDEPENDENCE_AXIOM_STATEMENT
from ..monte_carlo import (
    MONTE_CARLO_DISCLAIMER,
    REPRODUCIBILITY_NOTICE,
    MonteCarloEngine,
    get_supported_monte_carlo_spec,
)
from .coverage import (
    COVERAGE_VS_GUARANTEE_STATEMENT,
    EQUIPROBABILITY_STATEMENT,
    analyze_multi_configuration_coverage_and_overlap,
    compare_explicit_combinations,
)
from .schemas import ScenarioComparisonReport
from .tariffs import (
    VerifiedTariffRecord,
    build_comparative_cost_summary,
    build_configuration_cost_analysis,
    parse_utc_datetime,
    resolve_active_verified_tariff,
)

SCENARIO_LAB_VERSION = "1.0.0"
MAX_SCENARIO_CONFIGURATIONS = 10

PAIRED_STREAM_METHODOLOGY_NOTICE = (
    "Comparação pareada por fluxo compartilhado: a mesma sequência de sorteios simulados é aplicada a todas as "
    "configurações em paralelo (Sorteio t avalia simultaneamente A, B, C...). Isso elimina ruído aleatório "
    "adicional entre estratégias e permite comparação justa em condições idênticas, sem favorecer qualquer aposta."
)

INDEPENDENT_STREAMS_METHODOLOGY_NOTICE = (
    "Fluxos independentes por configuração: cada configuração recebe uma sequência distinta derivada por hash "
    "criptográfico SHA-256 com separação de domínio e garantia contra overflow de seed. Útil para testar "
    "variabilidade amostral entre rodadas independentes, à custa de maior variância na diferença entre estratégias."
)

COST_AND_COVERAGE_INTEGRITY_NOTICE = (
    "Mais simulações reduzem o erro amostral da estimativa na escala 1/sqrt(n), mas não aumentam a probabilidade "
    "de ganhar. Apostas múltiplas oferecem maior cobertura combinatória porque contêm mais combinações simples "
    "equivalentes C(k, s) e exigem custo proporcionalmente maior, jamais garantindo acerto."
)


class ScenarioLab:
    """Orquestrador do Laboratório de Cenários sobre o Motor Monte Carlo LOTUS AI."""

    version = SCENARIO_LAB_VERSION

    def __init__(self, monte_carlo_engine: Optional[MonteCarloEngine] = None) -> None:
        self.mc_engine = monte_carlo_engine or MonteCarloEngine()

    def compare_scenarios(
        self,
        *,
        lottery_code: str,
        configurations: Sequence[Dict[str, Any]],
        num_simulations: int,
        batch_size: Optional[int] = None,
        seed: Optional[int] = None,
        confidence_level: float = 0.95,
        observation_points: Optional[Iterable[int]] = None,
        independent_streams: bool = False,
        reference_date: Optional[datetime | str] = None,
        tariff_records: Optional[Sequence[VerifiedTariffRecord | Dict[str, Any]]] = None,
        track_memory: bool = False,
    ) -> ScenarioComparisonReport:
        """
        Executa um experimento comparativo completo entre 1 e 10 configurações de apostas
        para Mega-Sena ou Lotofácil usando a fonte única de regras do LOTUS AI.
        """
        started_perf = time.perf_counter()
        spec = get_supported_monte_carlo_spec(lottery_code)
        drawn_count = int(spec.drawn_count)  # type: ignore[arg-type]

        if isinstance(configurations, (str, bytes)) or not isinstance(configurations, Sequence):
            raise ValueError("configurations deve ser uma sequência de dicionários.")
        if len(configurations) < 1 or len(configurations) > MAX_SCENARIO_CONFIGURATIONS:
            raise ValueError(
                f"O Laboratório de Cenários permite entre 1 e {MAX_SCENARIO_CONFIGURATIONS} configurações por execução."
            )

        normalized_inputs: List[Dict[str, Any]] = []
        explicit_cost_overrides: List[Optional[int]] = []

        for idx, raw in enumerate(configurations):
            if not isinstance(raw, dict):
                raise ValueError(f"Configuração #{idx + 1} deve ser um dicionário.")

            # Se a configuração informar modalidade explícita, valida contra a fonte única e exige coerência
            raw_mod = raw.get("lottery_code")
            if raw_mod is not None:
                cfg_spec = get_supported_monte_carlo_spec(str(raw_mod))
                if cfg_spec.code != spec.code:
                    raise ValueError(
                        f"Configuração #{idx + 1} informou modalidade '{cfg_spec.code}' incompatível com o cenário '{spec.code}'."
                    )

            cfg_name = str(raw.get("name", f"Cenário {idx + 1}")).strip()
            if not cfg_name:
                raise ValueError(f"Nome da configuração #{idx + 1} não pode ser vazio.")

            raw_bet = raw.get("reference_bet")
            if raw_bet is None and "numbers" in raw:
                raw_bet = raw.get("numbers")

            raw_chosen = raw.get("chosen_count")
            cleaned_entry: Dict[str, Any] = {"name": cfg_name}
            if raw_chosen is not None:
                cleaned_entry["chosen_count"] = raw_chosen
            if raw_bet is not None:
                cleaned_entry["reference_bet"] = raw_bet
            normalized_inputs.append(cleaned_entry)

            raw_cost = raw.get("bet_cost_cents")
            if raw_cost is not None:
                if isinstance(raw_cost, bool) or not isinstance(raw_cost, int) or raw_cost < 0:
                    raise ValueError(f"bet_cost_cents na configuração '{cfg_name}' deve ser inteiro >= 0.")
                explicit_cost_overrides.append(raw_cost)
            else:
                explicit_cost_overrides.append(None)

        mc_comparison = self.mc_engine.compare_configurations(
            lottery_code=spec.code,
            configurations=normalized_inputs,
            num_simulations=num_simulations,
            batch_size=batch_size,
            seed=seed,
            confidence_level=confidence_level,
            observation_points=observation_points,
            independent_streams=independent_streams,
            track_memory=track_memory,
        )

        # Resolução de tarifa oficial vigente na data de referência (nunca inventa preço)
        ref_dt = (
            parse_utc_datetime(reference_date)
            if reference_date is not None
            else datetime.now(timezone.utc)
        )
        ref_dt_iso = ref_dt.isoformat()
        active_tariff = resolve_active_verified_tariff(
            lottery_code=spec.code,
            reference_date=ref_dt,
            tariff_records=tariff_records,
        )

        # Cobertura combinatória e interseção entre configurações sem materialização
        coverage_entries = [entry["configuration"] for entry in mc_comparison.configurations]
        coverage_analysis = analyze_multi_configuration_coverage_and_overlap(
            spec=spec,
            config_entries=coverage_entries,
        )
        coverage_by_name = {item["name"]: item for item in coverage_analysis["per_configuration"]}

        # Se todas as apostas tiverem dezenas explícitas, executa também análise detalhada de combinações
        explicit_bets_only = [
            entry["configuration"]["reference_bet"]
            for entry in mc_comparison.configurations
            if entry["configuration"].get("reference_bet_mode") == "explicit_reference_bet"
            and entry["configuration"].get("reference_bet") is not None
        ]
        explicit_names_only = [
            entry["configuration"]["name"]
            for entry in mc_comparison.configurations
            if entry["configuration"].get("reference_bet_mode") == "explicit_reference_bet"
            and entry["configuration"].get("reference_bet") is not None
        ]

        if explicit_bets_only:
            explicit_overlap_detail = compare_explicit_combinations(
                lottery_code=spec.code,
                bets=explicit_bets_only,
                names=explicit_names_only,
            )
        else:
            explicit_overlap_detail = None

        overlap_analysis: Dict[str, Any] = {
            "has_explicit_bets": len(explicit_bets_only) > 0,
            "explicit_bets_count": len(explicit_bets_only),
            "all_configurations_have_explicit_bets": len(explicit_bets_only) == len(mc_comparison.configurations),
            "is_portfolio_overlap_determined": coverage_analysis["is_aggregate_coverage_determined"],
            "pairwise_subset_intersections": coverage_analysis["pairwise_subset_intersections"],
            "ensemble_redundancy": {
                "is_determined": coverage_analysis["ensemble_coverage"]["is_determined"],
                "undetermined_reason": coverage_analysis["ensemble_coverage"]["undetermined_reason"],
                "nominal_equivalent_simple_combinations": coverage_analysis["ensemble_coverage"][
                    "nominal_equivalent_simple_combinations"
                ],
                "distinct_covered_drawn_subsets_count": coverage_analysis["ensemble_coverage"][
                    "distinct_covered_drawn_subsets_count"
                ],
                "redundant_drawn_subsets_count": coverage_analysis["ensemble_coverage"][
                    "redundant_drawn_subsets_count"
                ],
                "redundancy_percentage": coverage_analysis["ensemble_coverage"]["redundancy_percentage"],
            },
            "explicit_combinations_analysis": explicit_overlap_detail,
            "note": (
                "Análise exata de interseções sobre todas as apostas explícitas informadas."
                if len(explicit_bets_only) == len(mc_comparison.configurations)
                else "Pelo menos uma configuração utilizou apenas quantidade de dezenas (representante canônico "
                     "simétrico [1..k]). A redundância conjunta e a sobreposição da carteira não estão determinadas."
            ),
            "equiprobability_notice": EQUIPROBABILITY_STATEMENT,
        }

        per_config_costs: List[Dict[str, Any]] = []
        individual_results: List[Dict[str, Any]] = []
        theoretical_and_simulated_comparison: List[Dict[str, Any]] = []

        for idx, entry in enumerate(mc_comparison.configurations):
            cfg_meta = entry["configuration"]
            cfg_name = cfg_meta["name"]
            chosen_count = int(cfg_meta["chosen_count"])
            eq_simple = comb(chosen_count, drawn_count) if chosen_count >= drawn_count else 0

            cost_row = build_configuration_cost_analysis(
                name=cfg_name,
                lottery_code=spec.code,
                equivalent_simple_combinations=eq_simple,
                active_tariff=active_tariff,
                explicit_bet_cost_cents=explicit_cost_overrides[idx],
            )
            per_config_costs.append(cost_row)

            cov_row = coverage_by_name[cfg_name]

            individual_results.append(
                {
                    "name": cfg_name,
                    "lottery_code": spec.code,
                    "chosen_count": chosen_count,
                    "reference_bet": cfg_meta["reference_bet"],
                    "reference_bet_mode": cfg_meta["reference_bet_mode"],
                    "equivalent_simple_combinations": eq_simple,
                    "execution_id": entry["execution_id"],
                    "seed_used": entry["seed_used"],
                    "seed_derivation_method": entry["seed_derivation_method"],
                    "seed_domain": entry["seed_domain"],
                    "reproducibility_signature": entry["reproducibility_signature"],
                    "processing_time_seconds": entry["processing_time_seconds"],
                    "hit_statistics": entry["hit_statistics"],
                    "hit_distribution": entry["hit_distribution"],
                    "theoretical_comparison": entry["theoretical_comparison"],
                    "convergence_summary": entry["convergence_summary"],
                    "combinatorial_coverage": cov_row,
                    "cost_analysis": cost_row,
                }
            )

            # Resumo limpo comparando observado vs teórico por faixa de acerto
            tier_comparisons = [
                {
                    "hits": row["hits"],
                    "simulated_count": row["simulated_count"],
                    "observed_frequency": row["simulated_frequency"],
                    "observed_percentage": row["simulated_percentage"],
                    "theoretical_probability": row["theoretical_probability"],
                    "theoretical_percentage": row["theoretical_percentage"],
                    "signed_difference": row["absolute_difference"],
                    "absolute_difference": abs(row["absolute_difference"]),
                    "confidence_interval": row["confidence_interval"],
                }
                for row in entry["hit_distribution"]
            ]

            theoretical_and_simulated_comparison.append(
                {
                    "name": cfg_name,
                    "chosen_count": chosen_count,
                    "equivalent_simple_combinations": eq_simple,
                    "observed_mean_hits": entry["hit_statistics"]["mean"],
                    "theoretical_mean_hits": entry["hit_statistics"]["theoretical_mean"],
                    "observed_std_dev": entry["hit_statistics"]["std_dev"],
                    "theoretical_std_dev": entry["hit_statistics"]["theoretical_std_dev"],
                    "total_variation_distance": entry["theoretical_comparison"]["total_variation_distance"],
                    "max_absolute_difference": entry["theoretical_comparison"]["max_absolute_difference"],
                    "tiers": tier_comparisons,
                }
            )

        cost_analysis = build_comparative_cost_summary(
            lottery_code=spec.code,
            reference_datetime_utc=ref_dt_iso,
            active_tariff=active_tariff,
            per_config_costs=per_config_costs,
        )

        tariff_ref_for_sig = (
            ref_dt.isoformat()
            if reference_date is not None
            else f"auto_utc_date:{ref_dt.date().isoformat()}"
        )
        applied_tariff_for_sig = (
            {
                "version_number": active_tariff.version_number,
                "simple_bet_price_cents": active_tariff.simple_bet_price_cents,
                "valid_from": active_tariff.valid_from,
                "valid_to": active_tariff.valid_to,
                "official_source": active_tariff.official_source,
                "is_verified": active_tariff.is_verified,
            }
            if active_tariff is not None
            else None
        )
        per_config_costs_for_sig = [
            {
                "name": row["name"],
                "cost_available": row["cost_available"],
                "tariff_version_number": row["tariff_version_number"],
                "simple_bet_price_cents": row["simple_bet_price_cents"],
                "total_cost_cents": row["total_cost_cents"],
            }
            for row in per_config_costs
        ]

        sig_payload = {
            "scenario_lab_version": self.version,
            "engine_version": mc_comparison.engine_version,
            "python_version": mc_comparison.python_version,
            "python_implementation": mc_comparison.python_implementation,
            "rng_algorithm": mc_comparison.rng_algorithm,
            "rng_generator_id": mc_comparison.rng_generator_id,
            "lottery_code": spec.code,
            "num_simulations": mc_comparison.num_simulations,
            "batch_size": mc_comparison.batch_size,
            "base_seed": mc_comparison.seed,
            "comparison_methodology": mc_comparison.comparison_methodology,
            "tariff_reference_date": tariff_ref_for_sig,
            "cost_available": cost_analysis["cost_available"],
            "applied_tariff": applied_tariff_for_sig,
            "per_configuration_costs": per_config_costs_for_sig,
            "config_signatures": [item["reproducibility_signature"] for item in individual_results],
        }
        # Compatibilidade Node ↔ Python (F-17):
        # json.dumps usa ensure_ascii=True por padrão, divergindo de RFC 8785 (JCS)
        # para strings não-ASCII. Preservado intencionalmente para não quebrar
        # assinaturas já persistidas: no Node, `reproducibility_signature` é tratada
        # como string opaca e o hash canônico RFC 8785 do payload persistido é
        # calculado separadamente em `server/modules/simulation-persistence/canonical-json.ts`.
        report_signature = hashlib.sha256(
            json.dumps(sig_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()

        total_elapsed = max(1e-9, time.perf_counter() - started_perf)

        methodological_notices = {
            "comparison_methodology": (
                INDEPENDENT_STREAMS_METHODOLOGY_NOTICE
                if independent_streams
                else PAIRED_STREAM_METHODOLOGY_NOTICE
            ),
            "independence_axiom": INDEPENDENCE_AXIOM_STATEMENT,
            "equiprobability": EQUIPROBABILITY_STATEMENT,
            "coverage_vs_guarantee": COVERAGE_VS_GUARANTEE_STATEMENT,
            "cost_and_volume": COST_AND_COVERAGE_INTEGRITY_NOTICE,
            "reproducibility": REPRODUCIBILITY_NOTICE,
            "monte_carlo_disclaimer": MONTE_CARLO_DISCLAIMER,
        }

        return ScenarioComparisonReport(
            comparison_id=mc_comparison.comparison_id,
            lottery_code=mc_comparison.lottery_code,
            num_simulations=mc_comparison.num_simulations,
            batch_size=mc_comparison.batch_size,
            base_seed=mc_comparison.seed,
            seed_auto_generated=seed is None,
            derived_seeds=mc_comparison.derived_seeds,
            comparison_methodology=mc_comparison.comparison_methodology,
            same_draw_stream_for_comparison=mc_comparison.same_draw_stream_for_comparison,
            seed_derivation_method=mc_comparison.seed_derivation_method,
            engine_version=mc_comparison.engine_version,
            scenario_lab_version=self.version,
            python_version=mc_comparison.python_version,
            python_implementation=mc_comparison.python_implementation,
            rng_algorithm=mc_comparison.rng_algorithm,
            rng_generator_id=mc_comparison.rng_generator_id,
            executed_at_utc=mc_comparison.executed_at_utc,
            execution_time_seconds=total_elapsed,
            track_memory_enabled=mc_comparison.track_memory_enabled,
            peak_traced_memory_bytes=mc_comparison.peak_traced_memory_bytes,
            memory_tracking_scope=mc_comparison.memory_tracking_scope,
            reproducibility_signature=report_signature,
            individual_results=individual_results,
            coverage_analysis=coverage_analysis,
            overlap_analysis=overlap_analysis,
            cost_analysis=cost_analysis,
            theoretical_and_simulated_comparison=theoretical_and_simulated_comparison,
            methodological_notices=methodological_notices,
        )

    def compare_combinations(
        self,
        *,
        lottery_code: str,
        bets: Sequence[Sequence[int]],
        names: Optional[Sequence[str]] = None,
    ) -> Dict[str, Any]:
        """Analisa interseções, dezenas compartilhadas/exclusivas e combinações distintas de apostas explícitas."""
        return compare_explicit_combinations(
            lottery_code=lottery_code,
            bets=bets,
            names=names,
        )


def run_scenario_comparison(**kwargs: Any) -> Dict[str, Any]:
    """Executa comparação completa no Laboratório de Cenários e retorna dicionário pronto para JSON."""
    return ScenarioLab().compare_scenarios(**kwargs).to_dict()


def compare_bet_combinations(**kwargs: Any) -> Dict[str, Any]:
    """Analisa apostas explícitas quanto a interseções, similaridade e cobertura combinatória."""
    return ScenarioLab().compare_combinations(**kwargs)
