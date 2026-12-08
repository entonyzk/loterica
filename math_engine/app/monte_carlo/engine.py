"""Motor Monte Carlo LOTUS AI — Orquestração em lotes, reprodutibilidade e relatórios."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import time
import tracemalloc
from typing import Any, Dict, Iterable, List, Optional, Sequence
import uuid

from ..core.axioms import INDEPENDENCE_AXIOM_STATEMENT, exact_combination_count
from ..models.registry import REGISTERED_LOTTERY_SPECS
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
from .sampling import (
    SEED_DERIVATION_DOMAIN,
    SEED_DERIVATION_METHOD,
    DrawSampler,
    derive_configuration_seed,
    get_rng_environment_info,
)
from .schemas import (
    ConfigurationComparisonResult,
    MonteCarloSimulationConfig,
    MonteCarloSimulationResult,
    SimulationMetadata,
)
from .validation import MAX_SEED_VALUE, validate_game_configurations, validate_simulation_config

MONTE_CARLO_ENGINE_VERSION = "1.1.0"

MONTE_CARLO_DISCLAIMER = (
    "Simulação Monte Carlo baseada em amostragem pseudoaleatória uniforme sem reposição "
    "sob as regras oficiais verificadas da modalidade. Resultados simulados não preveem "
    "sorteios futuros, não identificam dezenas 'mais prováveis' e não garantem premiação."
)

REPRODUCIBILITY_NOTICE = (
    "A reprodutibilidade bit-a-bit é garantida exclusivamente sob as mesmas condições documentadas de ambiente "
    "(versão e implementação do Python, algoritmo RNG utilizado, versão do motor Monte Carlo, regras matemáticas "
    "aplicadas, seed e parâmetros de simulação). A execução em versões diferentes do Python pode não reproduzir "
    "a mesma sequência apenas com a mesma seed."
)


def _extract_math_rules_payload(lottery_code: str) -> Dict[str, Any]:
    spec = REGISTERED_LOTTERY_SPECS[lottery_code]
    return {
        "lottery_code": spec.code,
        "math_model_type": spec.math_model_type,
        "universe_size": spec.universe_size,
        "drawn_count": spec.drawn_count,
        "min_numbers_to_choose": spec.min_numbers_to_choose,
        "max_numbers_to_choose": spec.max_numbers_to_choose,
        "official_prize_hits": sorted(spec.official_prize_hits) if spec.official_prize_hits is not None else None,
        "sampling_without_replacement": True,
        "hypergeometric_exact": True,
    }


def compute_reproducibility_signature(
    config: MonteCarloSimulationConfig,
    engine_version: str,
    env_info: Optional[Dict[str, str]] = None,
) -> str:
    """Calcula assinatura SHA-256 canônica cobrindo ambiente Python, RNG, motor, regras e parâmetros."""
    resolved_env = env_info or get_rng_environment_info()
    payload = {
        "environment": {
            "python_version": resolved_env["python_version"],
            "python_implementation": resolved_env["python_implementation"],
            "rng_algorithm": resolved_env["rng_algorithm"],
            "rng_generator_id": resolved_env["rng_generator_id"],
        },
        "engine_version": engine_version,
        "math_rules": _extract_math_rules_payload(config.lottery_code),
        "simulation_parameters": {
            "lottery_code": config.lottery_code,
            "universe_size": config.universe_size,
            "drawn_count": config.drawn_count,
            "num_simulations": config.num_simulations,
            "batch_size": config.batch_size,
            "seed": config.seed,
            "chosen_count": config.chosen_count,
            "reference_bet": list(config.reference_bet) if config.reference_bet is not None else None,
            "reference_bet_mode": config.reference_bet_mode,
            "consider_order": config.consider_order,
            "confidence_level": config.confidence_level,
            "observation_points": list(config.observation_points),
        },
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


# Compatibilidade interna com assinatura anterior
def _compute_reproducibility_signature(
    config: MonteCarloSimulationConfig,
    engine_version: str,
) -> str:
    return compute_reproducibility_signature(config, engine_version)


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

        env_info = get_rng_environment_info()
        execution_id = str(uuid.uuid4())
        executed_at_utc = datetime.now(timezone.utc).isoformat()
        started_perf = time.perf_counter()

        tracemalloc_started_here = False
        if track_memory and not tracemalloc.is_tracing():
            tracemalloc.start()
            tracemalloc_started_here = True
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
            "math_rules": _extract_math_rules_payload(cfg.lottery_code),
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
            python_version=env_info["python_version"],
            python_implementation=env_info["python_implementation"],
            rng_algorithm=sampler.rng_algorithm,
            rng_generator_id=sampler.rng_generator_id,
            execution_time_seconds=elapsed,
            simulations_per_second=cfg.num_simulations / elapsed,
            peak_traced_memory_bytes=peak_mem,
            config=cfg.to_dict(),
            mathematical_parameters=math_params,
            reproducibility_signature=compute_reproducibility_signature(
                cfg,
                self.engine_version,
                env_info=env_info,
            ),
            reproducibility_notice=REPRODUCIBILITY_NOTICE,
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
        """
        Compara múltiplas configurações de aposta (ex.: 6 vs 7 vs 8 dezenas) via Monte Carlo.
        Por padrão (`independent_streams=False`), usa um fluxo único compartilhado de sorteios
        para comparação pareada justa e sem ruído adicional entre configurações.
        Quando `independent_streams=True`, deriva seeds criptograficamente sem overflow de `MAX_SEED_VALUE`.
        """
        if not isinstance(independent_streams, bool):
            raise ValueError("independent_streams deve ser booleano.")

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

        if not isinstance(track_memory, bool):
            raise ValueError("track_memory deve ser booleano.")

        env_info = get_rng_environment_info()
        comparison_id = str(uuid.uuid4())
        executed_at_utc = datetime.now(timezone.utc).isoformat()
        started = time.perf_counter()

        entries: List[Dict[str, Any]] = []
        derived_seeds: List[Dict[str, Any]] = []
        peak_traced_memory_bytes = 0
        external_tracemalloc_active = tracemalloc.is_tracing() if track_memory else False

        if independent_streams:
            used_seeds: set[int] = set()
            for idx, g_spec in enumerate(parsed_configs):
                run_seed = derive_configuration_seed(
                    base_seed=base_cfg.seed,
                    config_index=idx,
                    config_name=g_spec.name,
                    lottery_code=base_cfg.lottery_code,
                    chosen_count=g_spec.chosen_count,
                    reference_bet=g_spec.reference_bet,
                    max_seed_value=MAX_SEED_VALUE,
                    used_seeds=used_seeds,
                )
                derived_seeds.append(
                    {
                        "config_index": idx,
                        "name": g_spec.name,
                        "derived_seed": run_seed,
                        "derivation_method": SEED_DERIVATION_METHOD,
                        "domain": SEED_DERIVATION_DOMAIN,
                    }
                )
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
                if track_memory and res.metadata.peak_traced_memory_bytes > peak_traced_memory_bytes:
                    peak_traced_memory_bytes = res.metadata.peak_traced_memory_bytes
                entries.append(
                    {
                        "configuration": g_spec.to_dict(),
                        "execution_id": res.metadata.execution_id,
                        "seed_used": res.metadata.seed,
                        "seed_derivation_method": SEED_DERIVATION_METHOD,
                        "seed_domain": SEED_DERIVATION_DOMAIN,
                        "reproducibility_signature": res.metadata.reproducibility_signature,
                        "processing_time_seconds": res.metadata.execution_time_seconds,
                        "peak_traced_memory_bytes": res.metadata.peak_traced_memory_bytes,
                        "hit_statistics": res.hit_statistics,
                        "hit_distribution": res.hit_distribution,
                        "theoretical_comparison": res.theoretical_comparison,
                        "convergence_summary": res.convergence_report.get("summary"),
                    }
                )
            memory_scope = (
                "disabled"
                if not track_memory
                else (
                    "independent_streams_existing_tracemalloc_session"
                    if external_tracemalloc_active
                    else "independent_streams_max_tracemalloc"
                )
            )
        else:
            # Fluxo compartilhado pareado: gera cada sorteio uma única vez e avalia todas as configurações
            tracemalloc_started_here = False
            if track_memory and not tracemalloc.is_tracing():
                tracemalloc.start()
                tracemalloc_started_here = True
                tracemalloc.reset_peak()

            try:
                sampler = DrawSampler(
                    universe_size=base_cfg.universe_size,
                    drawn_count=base_cfg.drawn_count,
                    seed=base_cfg.seed,
                    preserve_order=False,
                )
                num_configs = len(parsed_configs)
                bet_lookups: List[tuple[int, ...]] = []
                hit_counts_list: List[List[int]] = []
                trackers: List[ConvergenceTracker] = []
                config_exec_times = [0.0] * num_configs

                for g_spec in parsed_configs:
                    bet_set = set(g_spec.reference_bet or ())
                    bet_lookups.append(
                        tuple(1 if x in bet_set else 0 for x in range(base_cfg.universe_size + 1))
                    )
                    max_hits = min(base_cfg.drawn_count, g_spec.chosen_count)
                    hit_counts_list.append([0] * (max_hits + 1))
                    trackers.append(
                        ConvergenceTracker(
                            universe_size=base_cfg.universe_size,
                            drawn_count=base_cfg.drawn_count,
                            chosen_count=g_spec.chosen_count,
                            observation_points=base_cfg.observation_points,
                            confidence_level=base_cfg.confidence_level,
                        )
                    )

                number_counts = [0] * (base_cfg.universe_size + 1)
                obs_points = base_cfg.observation_points
                obs_idx = 0
                next_milestone = obs_points[0] if obs_points else None
                processed = 0
                total_sum_acc = 0
                total_evens_acc = 0

                for _batch_idx, batch_draws in sampler.iter_batches(
                    num_simulations=base_cfg.num_simulations,
                    batch_size=base_cfg.batch_size,
                ):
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

                        for draw in sub_draws:
                            d_sum = 0
                            evens = 0
                            for x in draw:
                                number_counts[x] += 1
                                d_sum += x
                                if (x & 1) == 0:
                                    evens += 1
                            total_sum_acc += d_sum
                            total_evens_acc += evens

                        for c_idx in range(num_configs):
                            c_start = time.perf_counter()
                            b_lookup = bet_lookups[c_idx]
                            h_counts = hit_counts_list[c_idx]
                            for draw in sub_draws:
                                hits = 0
                                for x in draw:
                                    if b_lookup[x]:
                                        hits += 1
                                h_counts[hits] += 1
                            config_exec_times[c_idx] += time.perf_counter() - c_start

                        processed += take
                        cursor = sub_end

                        if next_milestone is not None and processed == next_milestone:
                            for c_idx in range(num_configs):
                                c_start = time.perf_counter()
                                trackers[c_idx].record_checkpoint(
                                    simulations_completed=processed,
                                    number_counts=number_counts,
                                    total_sum_acc=total_sum_acc,
                                    total_evens_acc=total_evens_acc,
                                    hit_counts=hit_counts_list[c_idx],
                                )
                                config_exec_times[c_idx] += time.perf_counter() - c_start
                            obs_idx += 1
                            next_milestone = obs_points[obs_idx] if obs_idx < len(obs_points) else None

                if track_memory:
                    peak_traced_memory_bytes = tracemalloc.get_traced_memory()[1]
            finally:
                if tracemalloc_started_here:
                    tracemalloc.stop()

            memory_scope = (
                "disabled"
                if not track_memory
                else (
                    "shared_draw_stream_existing_tracemalloc_session"
                    if external_tracemalloc_active
                    else "shared_draw_stream_isolated_tracemalloc"
                )
            )

            for idx, g_spec in enumerate(parsed_configs):
                c_start = time.perf_counter()
                cfg_for_sig = MonteCarloSimulationConfig(
                    lottery_code=base_cfg.lottery_code,
                    universe_size=base_cfg.universe_size,
                    drawn_count=base_cfg.drawn_count,
                    num_simulations=base_cfg.num_simulations,
                    batch_size=base_cfg.batch_size,
                    seed=base_cfg.seed,
                    seed_auto_generated=base_cfg.seed_auto_generated,
                    chosen_count=g_spec.chosen_count,
                    reference_bet=g_spec.reference_bet,
                    reference_bet_mode=g_spec.reference_bet_mode,
                    consider_order=False,
                    confidence_level=base_cfg.confidence_level,
                    observation_points=base_cfg.observation_points,
                )
                hit_distribution, theoretical_comparison = build_hit_distribution_and_comparison(
                    lottery_code=base_cfg.lottery_code,
                    universe_size=base_cfg.universe_size,
                    drawn_count=base_cfg.drawn_count,
                    chosen_count=g_spec.chosen_count,
                    hit_counts=hit_counts_list[idx],
                    num_simulations=base_cfg.num_simulations,
                    confidence_level=base_cfg.confidence_level,
                )
                theo_hit_mean, theo_hit_std = compute_theoretical_hit_moments(
                    base_cfg.universe_size,
                    base_cfg.drawn_count,
                    g_spec.chosen_count,
                )
                hit_statistics = summarize_integer_histogram(
                    hit_counts_list[idx],
                    base_cfg.num_simulations,
                    theoretical_mean=theo_hit_mean,
                    theoretical_std_dev=theo_hit_std,
                )
                conv_report = trackers[idx].build_report()
                config_exec_times[idx] += time.perf_counter() - c_start

                entries.append(
                    {
                        "configuration": g_spec.to_dict(),
                        "execution_id": str(uuid.uuid4()),
                        "seed_used": base_cfg.seed,
                        "seed_derivation_method": "shared_base_seed",
                        "seed_domain": None,
                        "reproducibility_signature": compute_reproducibility_signature(
                            cfg_for_sig,
                            self.engine_version,
                            env_info=env_info,
                        ),
                        "processing_time_seconds": max(1e-9, config_exec_times[idx]),
                        "hit_statistics": hit_statistics,
                        "hit_distribution": hit_distribution,
                        "theoretical_comparison": theoretical_comparison,
                        "convergence_summary": conv_report.get("summary"),
                    }
                )

        elapsed = max(1e-9, time.perf_counter() - started)
        methodology = (
            "independent_cryptographic_streams"
            if independent_streams
            else "shared_paired_draw_stream"
        )
        seed_method = (
            SEED_DERIVATION_METHOD if independent_streams else "shared_base_seed"
        )

        return ConfigurationComparisonResult(
            comparison_id=comparison_id,
            lottery_code=base_cfg.lottery_code,
            num_simulations=base_cfg.num_simulations,
            batch_size=base_cfg.batch_size,
            seed=base_cfg.seed,
            same_draw_stream_for_comparison=not independent_streams,
            comparison_methodology=methodology,
            seed_derivation_method=seed_method,
            derived_seeds=derived_seeds,
            executed_at_utc=executed_at_utc,
            engine_version=self.engine_version,
            python_version=env_info["python_version"],
            python_implementation=env_info["python_implementation"],
            rng_algorithm=env_info["rng_algorithm"],
            rng_generator_id=env_info["rng_generator_id"],
            execution_time_seconds=elapsed,
            track_memory_enabled=track_memory,
            peak_traced_memory_bytes=peak_traced_memory_bytes,
            memory_tracking_scope=memory_scope,
            configurations=entries,
            reproducibility_notice=REPRODUCIBILITY_NOTICE,
            independence_axiom_notice=INDEPENDENCE_AXIOM_STATEMENT,
            monte_carlo_disclaimer=MONTE_CARLO_DISCLAIMER,
        )


def run_monte_carlo_simulation(**kwargs: Any) -> Dict[str, Any]:
    """Função utilitária de alto nível que retorna o relatório Monte Carlo serializável."""
    return MonteCarloEngine().simulate(**kwargs).to_dict()


def compare_game_configurations(**kwargs: Any) -> Dict[str, Any]:
    """Função utilitária de alto nível para comparar configurações de apostas via Monte Carlo."""
    return MonteCarloEngine().compare_configurations(**kwargs).to_dict()
