"""Ponto de entrada FastAPI para o Motor Matemático LOTUS AI (Execução Externa)."""

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from .core.service_auth import verify_service_token_headers
from .combinations import (
    analyze_bet_set,
    analyze_constrained_universe,
    analyze_subset_coverage,
    compare_strategies,
    generate_controlled_bets,
    generate_mega_virada_bundle,
)
from .core.axioms import (
    DISTRIBUTION_SUM_TOLERANCE,
    INDEPENDENCE_AXIOM_STATEMENT,
    exact_combination_count,
    theoretical_distribution_detailed,
)
from .core.contracts import (
    CombinationsAnalyzeRequest,
    CombinationsCompareRequest,
    CombinationsCoverageRequest,
    CombinationsGenerateRequest,
    HitProbabilityDetail,
    MegaViradaGenerateRequest,
    MonteCarloCompareRequest,
    MonteCarloCompareResponse,
    MonteCarloSimulateRequest,
    MonteCarloSimulateResponse,
    ScenarioCompareRequest,
    ScenarioCompareResponse,
    SpecializedProbabilityRequest,
    StatisticsBaseRequest,
    StatisticsComparePeriodsRequest,
    StatisticsCooccurrencesRequest,
    StatisticsFrequenciesRequest,
    TheoreticalProbabilityRequest,
    TheoreticalProbabilityResponse,
    parse_decimal_seed_to_int,
    serialize_monte_carlo_compare_response,
    serialize_monte_carlo_simulate_response,
    serialize_scenario_compare_response,
)
from .models import (
    UnregisteredLotteryError,
    list_registered_models,
    resolve_lottery_model,
    validate_specialized_lottery_params,
)
from .monte_carlo import (
    compare_game_configurations,
    run_monte_carlo_simulation,
)
from .scenario_lab import run_scenario_comparison
from .statistics import (
    compare_historical_periods,
    compute_cooccurrences,
    compute_contest_distributions,
    compute_frequencies_and_chi_square,
    compute_intervals_and_recency,
    compute_statistics_overview,
)

app = FastAPI(
    title="LOTUS AI Mathematical Engine",
    version="0.5.0",
    description=(
        "Motor matemático especializado por modalidade para cálculo combinatório racional exato, "
        "faixas de premiação, estudo de cobertura, geração controlada e comparação de estratégias."
    ),
)


@app.middleware("http")
async def require_internal_service_token(request: Request, call_next):
    ok, status_code, detail = verify_service_token_headers(request.headers)
    if not ok:
        return JSONResponse(status_code=status_code, content={"detail": detail})
    return await call_next(request)


@app.get("/health")
def health():
    return {
        "status": "ready",
        "service": "lotus-math-engine",
        "version": app.version,
        "execution_source": "python_fastapi_engine",
        "stage": "etapa-5.5.1-simulacao-e-historico",
        "axiom": INDEPENDENCE_AXIOM_STATEMENT,
    }


@app.get("/v1/models")
def get_registered_models():
    return {
        "execution_source": "python_fastapi_engine",
        "models": list_registered_models(),
    }


@app.post("/v1/probabilities/theoretical", response_model=TheoreticalProbabilityResponse)
def compute_theoretical_probability(payload: TheoreticalProbabilityRequest):
    if payload.chosen_count > payload.universe_size or payload.drawn_count > payload.universe_size:
        raise HTTPException(
            status_code=422,
            detail="chosen_count e drawn_count devem ser <= universe_size.",
        )

    total = exact_combination_count(payload.universe_size, payload.chosen_count)
    dist_raw = theoretical_distribution_detailed(
        payload.universe_size,
        payload.drawn_count,
        payload.chosen_count,
    )
    dist_formatted = {
        str(h): HitProbabilityDetail(**detail) for h, detail in dist_raw.items()
    }
    dist_sum = sum(item.probability for item in dist_formatted.values())

    return TheoreticalProbabilityResponse(
        lottery_code=payload.lottery_code,
        universe_size=payload.universe_size,
        drawn_count=payload.drawn_count,
        chosen_count=payload.chosen_count,
        total_combinations=str(total),
        distribution_by_hits=dist_formatted,
        distribution_sum=dist_sum,
        distribution_sum_tolerance=DISTRIBUTION_SUM_TOLERANCE,
        axiom_notice=INDEPENDENCE_AXIOM_STATEMENT,
        execution_source="python_fastapi_engine",
        engine_status="verified_combinatorics",
    )


@app.post("/v1/probabilities/specialized")
def compute_specialized_probability(payload: SpecializedProbabilityRequest):
    try:
        min_choose = (
            payload.min_numbers_to_choose
            if payload.min_numbers_to_choose is not None
            else payload.chosen_count
        )
        max_choose = (
            payload.max_numbers_to_choose
            if payload.max_numbers_to_choose is not None
            else payload.chosen_count
        )
        prize_tier_dicts = [t.model_dump() for t in payload.prize_tiers]
        validate_specialized_lottery_params(
            lottery_code=payload.lottery_code,
            math_model_type=payload.math_model_type,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            min_numbers_to_choose=min_choose,
            max_numbers_to_choose=max_choose,
            prize_tiers=prize_tier_dicts,
        )
        model = resolve_lottery_model(payload.lottery_code, payload.math_model_type)
        return model.compute_specialized(
            lottery_code=payload.lottery_code,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            min_numbers_to_choose=min_choose,
            max_numbers_to_choose=max_choose,
            prize_tiers=prize_tier_dicts,
            simple_bet_price_cents=payload.simple_bet_price_cents,
            price_updated_at=payload.price_updated_at,
            price_source=payload.price_source,
            simple_games_count=payload.simple_games_count,
            simple_bets=payload.simple_bets,
        )
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/combinations/analyze")
def combinations_analyze_endpoint(payload: CombinationsAnalyzeRequest):
    try:
        min_choose = (
            payload.min_numbers_to_choose
            if payload.min_numbers_to_choose is not None
            else payload.chosen_count
        )
        max_choose = (
            payload.max_numbers_to_choose
            if payload.max_numbers_to_choose is not None
            else payload.chosen_count
        )
        prize_tier_dicts = [t.model_dump() for t in payload.prize_tiers]
        validate_specialized_lottery_params(
            lottery_code=payload.lottery_code,
            math_model_type=payload.math_model_type,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            min_numbers_to_choose=min_choose,
            max_numbers_to_choose=max_choose,
            prize_tiers=prize_tier_dicts,
        )
        universe_res = analyze_constrained_universe(
            lottery_code=payload.lottery_code,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            fixed_numbers=payload.fixed_numbers,
            excluded_numbers=payload.excluded_numbers,
            variable_numbers=payload.variable_numbers,
            desired_games_count=payload.desired_games_count,
            max_budget_cents=payload.max_budget_cents,
            simple_bet_price_cents=payload.simple_bet_price_cents,
            price_updated_at=payload.price_updated_at,
            price_source=payload.price_source,
        )
        bet_set_analysis = (
            analyze_bet_set(
                lottery_code=payload.lottery_code,
                universe_size=payload.universe_size,
                drawn_count=payload.drawn_count,
                chosen_count=payload.chosen_count,
                bets=payload.bets,
                fixed_numbers=universe_res["partition"]["fixed_numbers"],
                excluded_numbers=universe_res["partition"]["excluded_numbers"],
                simple_bet_price_cents=payload.simple_bet_price_cents,
                price_updated_at=payload.price_updated_at,
                price_source=payload.price_source,
            )
            if payload.bets is not None
            else None
        )
        return {
            **universe_res,
            "bet_set_analysis": bet_set_analysis,
        }
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/combinations/coverage")
def combinations_coverage_endpoint(payload: CombinationsCoverageRequest):
    try:
        min_choose = (
            payload.min_numbers_to_choose
            if payload.min_numbers_to_choose is not None
            else payload.chosen_count
        )
        max_choose = (
            payload.max_numbers_to_choose
            if payload.max_numbers_to_choose is not None
            else payload.chosen_count
        )
        prize_tier_dicts = [t.model_dump() for t in payload.prize_tiers]
        validate_specialized_lottery_params(
            lottery_code=payload.lottery_code,
            math_model_type=payload.math_model_type,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            min_numbers_to_choose=min_choose,
            max_numbers_to_choose=max_choose,
            prize_tiers=prize_tier_dicts,
        )
        return analyze_subset_coverage(
            lottery_code=payload.lottery_code,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            bets=payload.bets,
            target_subset_size=payload.target_subset_size,
            pool_numbers=payload.pool_numbers,
            fixed_numbers=payload.fixed_numbers,
            excluded_numbers=payload.excluded_numbers,
        )
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/combinations/generate")
def combinations_generate_endpoint(payload: CombinationsGenerateRequest):
    try:
        min_choose = (
            payload.min_numbers_to_choose
            if payload.min_numbers_to_choose is not None
            else payload.chosen_count
        )
        max_choose = (
            payload.max_numbers_to_choose
            if payload.max_numbers_to_choose is not None
            else payload.chosen_count
        )
        prize_tier_dicts = [t.model_dump() for t in payload.prize_tiers]
        validate_specialized_lottery_params(
            lottery_code=payload.lottery_code,
            math_model_type=payload.math_model_type,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            min_numbers_to_choose=min_choose,
            max_numbers_to_choose=max_choose,
            prize_tiers=prize_tier_dicts,
        )
        generated = generate_controlled_bets(
            lottery_code=payload.lottery_code,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            fixed_numbers=payload.fixed_numbers,
            excluded_numbers=payload.excluded_numbers,
            variable_numbers=payload.variable_numbers,
            desired_games_count=payload.desired_games_count,
            method=payload.method,
            coverage_target_t=payload.coverage_target_t,
            seed=payload.seed,
            max_budget_cents=payload.max_budget_cents,
            simple_bet_price_cents=payload.simple_bet_price_cents,
            price_updated_at=payload.price_updated_at,
            price_source=payload.price_source,
            min_even=payload.min_even,
            max_even=payload.max_even,
            min_sum=payload.min_sum,
            max_sum=payload.max_sum,
            max_consecutive=payload.max_consecutive,
        )
        set_analysis = analyze_bet_set(
            lottery_code=payload.lottery_code,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.chosen_count,
            bets=generated["generated_bets"],
            fixed_numbers=generated["partition"]["fixed_numbers"],
            excluded_numbers=generated["partition"]["excluded_numbers"],
            simple_bet_price_cents=payload.simple_bet_price_cents,
            price_updated_at=payload.price_updated_at,
            price_source=payload.price_source,
        )
        return {
            **generated,
            "bet_set_analysis": set_analysis,
        }
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/combinations/compare")
def combinations_compare_endpoint(payload: CombinationsCompareRequest):
    try:
        min_choose = (
            payload.min_numbers_to_choose
            if payload.min_numbers_to_choose is not None
            else payload.drawn_count
        )
        max_choose = (
            payload.max_numbers_to_choose
            if payload.max_numbers_to_choose is not None
            else payload.universe_size
        )
        prize_tier_dicts = [t.model_dump() for t in payload.prize_tiers]
        spec = validate_specialized_lottery_params(
            lottery_code=payload.lottery_code,
            math_model_type=payload.math_model_type,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            chosen_count=payload.strategies[0].chosen_count,
            min_numbers_to_choose=min_choose,
            max_numbers_to_choose=max_choose,
            prize_tiers=prize_tier_dicts,
        )
        eff_min = spec.min_numbers_to_choose or min_choose
        eff_max = spec.max_numbers_to_choose or max_choose
        return compare_strategies(
            lottery_code=payload.lottery_code,
            universe_size=payload.universe_size,
            drawn_count=payload.drawn_count,
            min_numbers_to_choose=eff_min,
            max_numbers_to_choose=eff_max,
            prize_tiers=prize_tier_dicts,
            simple_bet_price_cents=payload.simple_bet_price_cents,
            price_updated_at=payload.price_updated_at,
            price_source=payload.price_source,
            strategies=[s.model_dump() for s in payload.strategies],
        )
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/combinations/mega-virada")
def mega_virada_generate_endpoint(payload: MegaViradaGenerateRequest):
    try:
        return generate_mega_virada_bundle(
            seed=payload.seed,
            simple_bet_price_cents=payload.simple_bet_price_cents,
            price_updated_at=payload.price_updated_at,
            price_source=payload.price_source,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


# --- Endpoints da Etapa 4: Estatística Descritiva Histórica ---


@app.post("/v1/statistics/overview")
def statistics_overview_endpoint(payload: StatisticsBaseRequest):
    try:
        return compute_statistics_overview(
            lottery_code=payload.lottery_code,
            universe_min=payload.universe_min,
            universe_max=payload.universe_max,
            drawn_count=payload.drawn_count,
            contests=[c.model_dump() for c in payload.contests],
            period_label=payload.period_label,
            total_available_contests=payload.total_available_contests,
            missing_contests_count=payload.missing_contests_count,
            dataset_version=payload.dataset_version,
            last_updated_at=payload.last_updated_at,
            source_summary=payload.source_summary,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/statistics/frequencies")
def statistics_frequencies_endpoint(payload: StatisticsFrequenciesRequest):
    try:
        return compute_frequencies_and_chi_square(
            lottery_code=payload.lottery_code,
            universe_min=payload.universe_min,
            universe_max=payload.universe_max,
            drawn_count=payload.drawn_count,
            contests=[c.model_dump() for c in payload.contests],
            period_label=payload.period_label,
            total_available_contests=payload.total_available_contests,
            missing_contests_count=payload.missing_contests_count,
            dataset_version=payload.dataset_version,
            last_updated_at=payload.last_updated_at,
            source_summary=payload.source_summary,
            sort_by=payload.sort_by,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/statistics/intervals")
def statistics_intervals_endpoint(payload: StatisticsBaseRequest):
    try:
        return compute_intervals_and_recency(
            lottery_code=payload.lottery_code,
            universe_min=payload.universe_min,
            universe_max=payload.universe_max,
            drawn_count=payload.drawn_count,
            contests=[c.model_dump() for c in payload.contests],
            period_label=payload.period_label,
            total_available_contests=payload.total_available_contests,
            missing_contests_count=payload.missing_contests_count,
            dataset_version=payload.dataset_version,
            last_updated_at=payload.last_updated_at,
            source_summary=payload.source_summary,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/statistics/distributions")
def statistics_distributions_endpoint(payload: StatisticsBaseRequest):
    try:
        return compute_contest_distributions(
            lottery_code=payload.lottery_code,
            universe_min=payload.universe_min,
            universe_max=payload.universe_max,
            drawn_count=payload.drawn_count,
            contests=[c.model_dump() for c in payload.contests],
            period_label=payload.period_label,
            total_available_contests=payload.total_available_contests,
            missing_contests_count=payload.missing_contests_count,
            dataset_version=payload.dataset_version,
            last_updated_at=payload.last_updated_at,
            source_summary=payload.source_summary,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/statistics/cooccurrences")
def statistics_cooccurrences_endpoint(payload: StatisticsCooccurrencesRequest):
    try:
        return compute_cooccurrences(
            lottery_code=payload.lottery_code,
            universe_min=payload.universe_min,
            universe_max=payload.universe_max,
            drawn_count=payload.drawn_count,
            contests=[c.model_dump() for c in payload.contests],
            focus_number=payload.focus_number,
            top_limit=payload.top_limit,
            include_triples=payload.include_triples,
            period_label=payload.period_label,
            total_available_contests=payload.total_available_contests,
            missing_contests_count=payload.missing_contests_count,
            dataset_version=payload.dataset_version,
            last_updated_at=payload.last_updated_at,
            source_summary=payload.source_summary,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/statistics/compare-periods")
def statistics_compare_periods_endpoint(payload: StatisticsComparePeriodsRequest):
    try:
        return compare_historical_periods(
            lottery_code=payload.lottery_code,
            universe_min=payload.universe_min,
            universe_max=payload.universe_max,
            drawn_count=payload.drawn_count,
            periods=[{"label": p.label, "contests": [c.model_dump() for c in p.contests]} for p in payload.periods],
            dataset_version=payload.dataset_version,
            last_updated_at=payload.last_updated_at,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


# --- Endpoints da Etapa 5.3: Motor Monte Carlo e Laboratório de Cenários ---


@app.post("/v1/monte-carlo/simulate", response_model=MonteCarloSimulateResponse)
def monte_carlo_simulate_endpoint(payload: MonteCarloSimulateRequest):
    try:
        parsed_seed = parse_decimal_seed_to_int(payload.seed)
        raw = run_monte_carlo_simulation(
            lottery_code=payload.lottery_code,
            num_simulations=payload.num_simulations,
            batch_size=payload.batch_size,
            seed=parsed_seed,
            chosen_count=payload.chosen_count,
            reference_bet=payload.reference_bet,
            consider_order=payload.consider_order,
            confidence_level=payload.confidence_level,
            observation_points=payload.observation_points,
            track_memory=payload.track_memory,
        )
        return serialize_monte_carlo_simulate_response(raw)
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/monte-carlo/compare", response_model=MonteCarloCompareResponse)
def monte_carlo_compare_endpoint(payload: MonteCarloCompareRequest):
    try:
        parsed_seed = parse_decimal_seed_to_int(payload.seed)
        raw = compare_game_configurations(
            lottery_code=payload.lottery_code,
            configurations=[c.model_dump(exclude_none=True) for c in payload.configurations],
            num_simulations=payload.num_simulations,
            batch_size=payload.batch_size,
            seed=parsed_seed,
            confidence_level=payload.confidence_level,
            observation_points=payload.observation_points,
            independent_streams=payload.independent_streams,
            track_memory=payload.track_memory,
        )
        return serialize_monte_carlo_compare_response(raw)
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/v1/scenarios/compare", response_model=ScenarioCompareResponse)
def scenarios_compare_endpoint(payload: ScenarioCompareRequest):
    try:
        parsed_seed = parse_decimal_seed_to_int(payload.seed)
        raw = run_scenario_comparison(
            lottery_code=payload.lottery_code,
            configurations=[c.model_dump(exclude_none=True) for c in payload.configurations],
            num_simulations=payload.num_simulations,
            batch_size=payload.batch_size,
            seed=parsed_seed,
            confidence_level=payload.confidence_level,
            observation_points=payload.observation_points,
            independent_streams=payload.independent_streams,
            reference_date=payload.reference_date,
            tariff_records=[t.model_dump() for t in payload.tariff_records],
            track_memory=payload.track_memory,
        )
        return serialize_scenario_compare_response(raw)
    except UnregisteredLotteryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


