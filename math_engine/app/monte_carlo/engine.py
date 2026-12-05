"""Motor Monte Carlo LOTUS AI — Orquestração em lotes, reprodutibilidade e relatórios."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import time
import tracemalloc
from typing import Any, Dict, Iterable, Optional, Sequence
import uuid

from ..core.axioms import INDEPENDENCE_AXIOM_STATEMENT, exact_combination_count
from .convergence import ConvergenceTracker
from .metrics import (
    build_hit_distribution_and_comparison,
    build_number_frequencies,
    build_parity_distribution,
    build_positional_frequencies,
    compute_theoretical_hit_moments,
    compute_theoretical_sum_moments,
    summarize_integer_histogram,
)
from .sampling import DrawSampler
from .schemas import (
    ConfigurationComparisonResult,
    MonteCarloSimulationConfig,
    MonteCarloSimulationResult,
    SimulationMetadata,
)
from .validation import validate_game_configurations, validate_simulation_config

MONTE_CARLO_ENGINE_VERSION = "1.0.0"

MONTE_CARLO_DISCLAIMER = (
    "Simulação Monte Carlo baseada em amostragem pseudoaleatória uniforme sem reposição "
    "sob as regras oficiais verificadas da modalidade. Resultados simulados não preveem "
    "sorteios futuros, não identificam dezenas 'mais prováveis' e não garantem premiação."
)


def _compute_reproducibility_signature(
    config: MonteCarloSimulationConfig,
    engine_version: str,
) -> str:
    payload = {
        "engine_version": engine_version,
        "lottery_code": config.lottery_code,
        "universe_size": config.universe_size,
        "drawn_count": config.drawn_count,
        "num_simulations": config.num_simulations,
        "seed": config.seed,
        "chosen_count": config.chosen_count,
        "reference_bet": list(config.reference_bet) if config.reference_bet is not None else None,
        "reference_bet_mode": config.reference_bet_mode,
        "consider_order": config.consider_order,
        "confidence_level": config.confidence_level,
        "observation_points": list(config.observation_points),
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class MonteCarloEngine:
    """Executor principal de simulações Monte Carlo em lotes com rastreabilidade completa."""

    engine_version = MONTE_CARLO_ENGINE_VERSION

    def simulate(
        self,
        *,
        lottery_code: str,
        num_simulations: int,
        batch_size: Optional[int] = None,
        seed: Optional[int] = None,
        drawn_count: Optional[int] = None,
        chosen_count: Optional[int] = None,
        reference_bet: Optional[Sequence[int]] = None,
        consider_order: bool = False,
        confidence_level: float = 0.95,
        observation_points: Optional[Iterable[int]] = None,
        track_memory: bool = False,
    ) -> MonteCarloSimulationResult:
        """Executa a simulação Monte Carlo em lotes respeitando as regras oficiais."""
        cfg = validate_simulation_config(
            lottery_code=lottery_code,
            num_simulations=num_simulations,
            batch_size=batch_size,
            seed=seed,
            drawn_count=drawn_count,
            chosen_count=chosen_count,
            reference_bet=reference_bet,
            consider_order=consider_order,
            confidence_level=confidence_level,
            observation_points=observation_points,
        )

        execution_id = str(uuid.uuid4())
        executed_at_utc = datetime.now(timezone.utc).isoformat()
        started_perf = time.perf_counter()

        tracemalloc_started_here = False
        if track_memory and not tracemalloc.is_tracing():
            tracemalloc.start()
            tracemalloc_started_here = True
        if track_memory:
            tracemalloc.reset_peak()

        try:
            sampler = DrawSampler(
                universe_size=cfg.universe_size,
                drawn_count=cfg.drawn_count,
                seed=cfg.seed,
                preserve_order=cfg.consider_order,
            )

            number_counts = [0] * (cfg.universe_size + 1)
            positional_counts = (
                [[0] * (cfg.universe_size + 1) for _ in range(cfg.drawn_count)]
                if cfg.consider_order
                else None
            )
            even_counts = [0] * (cfg.drawn_count + 1)

            max_possible_sum = sum(
                range(cfg.universe_size - cfg.drawn_count + 1, cfg.universe_size + 1)
            )
            sum_counts = [0] * (max_possible_sum + 1)

            has_bet = cfg.reference_bet is not None and cfg.chosen_count is not None
            bet_lookup: Optional[tuple[int, ...]] = None
            hit_counts: Optional[list[int]] = None
            max_hits = 0

            if has_bet and cfg.reference_bet is not None and cfg.chosen_count is not None:
                bet_set = set(cfg.reference_bet)
                bet_lookup = tuple(1 if x in bet_set else 0 for x in range(cfg.universe_size + 1))
                max_hits = min(cfg.drawn_count, cfg.chosen_count)
                hit_counts = [0] * (max_hits + 1)

            tracker = ConvergenceTracker(
                universe_size=cfg.universe_size,
                drawn_count=cfg.drawn_count,
                chosen_count=cfg.chosen_count if has_bet else None,
                observation_points=cfg.observation_points,
                confidence_level=cfg.confidence_level,
            )

            obs_points = cfg.observation_points
            obs_idx = 0
            next_milestone = obs_points[0] if obs_points else None

            processed = 0
            batches_executed = 0
            total_sum_acc = 0
            total_evens_acc = 0

            for _batch_idx, batch_draws in sampler.iter_batches(
                num_simulations=cfg.num_simulations,
                batch_size=cfg.batch_size,
            ):
                batches_executed += 1
                batch_len = len(batch_draws)
                cursor = 0

                while cursor < batch_len:
                    if next_milestone is not None:
                        until_milestone = next_milestone - processed
                        take = batch_len - cursor
                        if until_milestone < take:
                            take = until_milestone
                    else:
                        take = batch_len - cursor

                    sub_end = cursor + take
                    sub_draws = batch_draws[cursor:sub_end]

                    if positional_counts is not None and bet_lookup is not None and hit_counts is not None:
                        for draw in sub_draws:
                            d_sum = 0
                            evens = 0
                            hits = 0
                            for pos_i, x in enumerate(draw):
                                number_counts[x] += 1
                                positional_counts[pos_i][x] += 1
                                d_sum += x
                                if (x & 1) == 0:
                                    evens += 1
                                if bet_lookup[x]:
                                    hits += 1
                            sum_counts[d_sum] += 1
                            even_counts[evens] += 1
                            hit_counts[hits] += 1
                            total_sum_acc += d_sum
                            total_evens_acc += evens
                    elif positional_counts is not None:
                        for draw in sub_draws:
                            d_sum = 0
                            evens = 0
                            for pos_i, x in enumerate(draw):
                                number_counts[x] += 1
                                positional_counts[pos_i][x] += 1
                                d_sum += x
                                if (x & 1) == 0:
                                    evens += 1
                            sum_counts[d_sum] += 1
                            even_counts[evens] += 1
                            total_sum_acc += d_sum
                            total_evens_acc += evens
                    elif bet_lookup is not None and hit_counts is not None:
                        for draw in sub_draws:
                            d_sum = 0
                            evens = 0
                            hits = 0
                            for x in draw:
                                number_counts[x] += 1
                                d_sum += x
                                if (x & 1) == 0:
                                    evens += 1
                                if bet_lookup[x]:
                                    hits += 1
                            sum_counts[d_sum] += 1
                            even_counts[evens] += 1
                            hit_counts[hits] += 1
                            total_sum_acc += d_sum
                            total_evens_acc += evens
                    else:
                        for draw in sub_draws:
                            d_sum = 0
                            evens = 0
                            for x in draw:
                                number_counts[x] += 1
                                d_sum += x
                                if (x & 1) == 0:
                                    evens += 1
                            sum_counts[d_sum] += 1
                            even_counts[evens] += 1
                            total_sum_acc += d_sum
                            total_evens_acc += evens

                    processed += take
                    cursor = sub_end

                    if next_milestone is not None and processed == next_milestone:
                        tracker.record_checkpoint(
                            simulations_completed=processed,
                            number_counts=number_counts,
                            total_sum_acc=total_sum_acc,
                            total_evens_acc=total_evens_acc,
                            hit_counts=hit_counts,
                        )
                        obs_idx += 1
                        next_milestone = obs_points[obs_idx] if obs_idx < len(obs_points) else None

            peak_mem = tracemalloc.get_traced_memory()[1] if track_memory else 0
        finally:
            if tracemalloc_started_here:
                tracemalloc.stop()

        number_frequencies = build_number_frequencies(
            number_counts=number_counts,
            universe_size=cfg.universe_size,
            drawn_count=cfg.drawn_count,
            num_simulations=cfg.num_simulations,
            confidence_level=cfg.confidence_level,
        )

        positional_frequencies = (
            build_positional_frequencies(
                positional_counts=positional_counts,
                universe_size=cfg.universe_size,
                drawn_count=cfg.drawn_count,
                num_simulations=cfg.num_simulations,
            )
            if cfg.consider_order and positional_counts is not None
            else None
        )

        parity_distribution = build_parity_distribution(
            even_counts=even_counts,
            universe_size=cfg.universe_size,
            drawn_count=cfg.drawn_count,
            num_simulations=cfg.num_simulations,
            confidence_level=cfg.confidence_level,
        )

        theo_sum_mean, theo_sum_std = compute_theoretical_sum_moments(
            cfg.universe_size,
            cfg.drawn_count,
        )
        sum_statistics = summarize_integer_histogram(
            sum_counts,
            cfg.num_simulations,
            theoretical_mean=theo_sum_mean,
            theoretical_std_dev=theo_sum_std,
        )

        theo_even_mean, theo_even_std = compute_theoretical_hit_moments(
            cfg.universe_size,
            cfg.drawn_count,
            cfg.universe_size // 2,
        )
        even_count_statistics = summarize_integer_histogram(
            even_counts,
            cfg.num_simulations,
            theoretical_mean=theo_even_mean,
            theoretical_std_dev=theo_even_std,
        )

        hit_distribution = None
        hit_statistics = None
        theoretical_comparison = None
        if has_bet and cfg.chosen_count is not None and hit_counts is not None:
            hit_distribution, theoretical_comparison = build_hit_distribution_and_comparison(
                lottery_code=cfg.lottery_code,
                universe_size=cfg.universe_size,
                drawn_count=cfg.drawn_count,
                chosen_count=cfg.chosen_count,
                hit_counts=hit_counts,
                num_simulations=cfg.num_simulations,
                confidence_level=cfg.confidence_level,
            )
            theo_hit_mean, theo_hit_std = compute_theoretical_hit_moments(
                cfg.universe_size,
                cfg.drawn_count,
                cfg.chosen_count,
            )
            hit_statistics = summarize_integer_histogram(
                hit_counts,
                cfg.num_simulations,
                theoretical_mean=theo_hit_mean,
                theoretical_std_dev=theo_hit_std,
            )

        convergence_report = tracker.build_report()
        elapsed = max(1e-9, time.perf_counter() - started_perf)

        total_draw_space = exact_combination_count(cfg.universe_size, cfg.drawn_count)
        math_params: Dict[str, Any] = {
            "lottery_code": cfg.lottery_code,
            "universe_size": cfg.universe_size,
            "drawn_count": cfg.drawn_count,
            "total_draw_space_combinations": str(total_draw_space),
            "order_matters": cfg.consider_order,
            "sampling_without_replacement": True,
            "chosen_count": cfg.chosen_count,
            "reference_bet": list(cfg.reference_bet) if cfg.reference_bet is not None else None,
            "reference_bet_mode": cfg.reference_bet_mode,
        }

        metadata = SimulationMetadata(
            execution_id=execution_id,
            lottery_code=cfg.lottery_code,
            num_simulations=cfg.num_simulations,
            batch_size=cfg.batch_size,
            batches_executed=batches_executed,
            seed=cfg.seed,
            seed_auto_generated=cfg.seed_auto_generated,
            executed_at_utc=executed_at_utc,
            engine_version=self.engine_version,
            execution_time_seconds=elapsed,
            simulations_per_second=cfg.num_simulations / elapsed,
            peak_traced_memory_bytes=peak_mem,
            config=cfg.to_dict(),
            mathematical_parameters=math_params,
            reproducibility_signature=_compute_reproducibility_signature(cfg, self.engine_version),
            independence_axiom_notice=INDEPENDENCE_AXIOM_STATEMENT,
            monte_carlo_disclaimer=MONTE_CARLO_DISCLAIMER,
        )

        return MonteCarloSimulationResult(
            metadata=metadata,
            number_frequencies=number_frequencies,
            positional_frequencies=positional_frequencies,
            parity_distribution=parity_distribution,
            sum_statistics=sum_statistics,
            even_count_statistics=even_count_statistics,
            hit_distribution=hit_distribution,
            hit_statistics=hit_statistics,
            theoretical_comparison=theoretical_comparison,
            convergence_report=convergence_report,
        )

    def compare_configurations(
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
        track_memory: bool = False,
    ) -> ConfigurationComparisonResult:
        """Compara múltiplas configurações de aposta (ex.: 6 vs 7 vs 8 dezenas) via Monte Carlo."""
        parsed_configs = validate_game_configurations(
            lottery_code=lottery_code,
            configurations=configurations,
        )
        base_cfg = validate_simulation_config(
            lottery_code=lottery_code,
            num_simulations=num_simulations,
            batch_size=batch_size,
            seed=seed,
            confidence_level=confidence_level,
            observation_points=observation_points,
        )

        comparison_id = str(uuid.uuid4())
        executed_at_utc = datetime.now(timezone.utc).isoformat()
        started = time.perf_counter()

        entries: list[Dict[str, Any]] = []
        for idx, g_spec in enumerate(parsed_configs):
            run_seed = (base_cfg.seed + idx) if independent_streams else base_cfg.seed
            res = self.simulate(
                lottery_code=base_cfg.lottery_code,
                num_simulations=base_cfg.num_simulations,
                batch_size=base_cfg.batch_size,
                seed=run_seed,
                chosen_count=g_spec.chosen_count,
                reference_bet=g_spec.reference_bet,
                consider_order=False,
                confidence_level=base_cfg.confidence_level,
                observation_points=base_cfg.observation_points,
                track_memory=track_memory,
            )
            entries.append(
                {
                    "configuration": g_spec.to_dict(),
                    "execution_id": res.metadata.execution_id,
                    "seed_used": res.metadata.seed,
                    "reproducibility_signature": res.metadata.reproducibility_signature,
                    "hit_statistics": res.hit_statistics,
                    "hit_distribution": res.hit_distribution,
                    "theoretical_comparison": res.theoretical_comparison,
                    "convergence_summary": res.convergence_report.get("summary"),
                }
            )

        elapsed = max(1e-9, time.perf_counter() - started)
        return ConfigurationComparisonResult(
            comparison_id=comparison_id,
            lottery_code=base_cfg.lottery_code,
            num_simulations=base_cfg.num_simulations,
            batch_size=base_cfg.batch_size,
            seed=base_cfg.seed,
            same_draw_stream_for_comparison=not independent_streams,
            executed_at_utc=executed_at_utc,
            engine_version=self.engine_version,
            execution_time_seconds=elapsed,
            configurations=entries,
            independence_axiom_notice=INDEPENDENCE_AXIOM_STATEMENT,
            monte_carlo_disclaimer=MONTE_CARLO_DISCLAIMER,
        )


def run_monte_carlo_simulation(**kwargs: Any) -> Dict[str, Any]:
    """Função utilitária de alto nível que retorna o relatório Monte Carlo serializável."""
    return MonteCarloEngine().simulate(**kwargs).to_dict()


def compare_game_configurations(**kwargs: Any) -> Dict[str, Any]:
    """Função utilitária de alto nível para comparar configurações de apostas via Monte Carlo."""
    return MonteCarloEngine().compare_configurations(**kwargs).to_dict()
