"""Pacote do Laboratório de Cenários do Motor Matemático LOTUS AI (Etapa 5.2)."""

from .coverage import (
    COVERAGE_VS_GUARANTEE_STATEMENT,
    EQUIPROBABILITY_STATEMENT,
    analyze_multi_configuration_coverage_and_overlap,
    compare_explicit_combinations,
    compute_configuration_coverage,
)
from .engine import (
    COST_AND_COVERAGE_INTEGRITY_NOTICE,
    INDEPENDENT_STREAMS_METHODOLOGY_NOTICE,
    MAX_SCENARIO_CONFIGURATIONS,
    PAIRED_STREAM_METHODOLOGY_NOTICE,
    SCENARIO_LAB_VERSION,
    ScenarioLab,
    compare_bet_combinations,
    run_scenario_comparison,
)
from .schemas import ScenarioComparisonReport
from .tariffs import (
    REGISTERED_TARIFF_CATALOG,
    VerifiedTariffRecord,
    build_comparative_cost_summary,
    build_configuration_cost_analysis,
    format_brl_from_cents,
    resolve_active_verified_tariff,
)

__all__ = [
    "COST_AND_COVERAGE_INTEGRITY_NOTICE",
    "COVERAGE_VS_GUARANTEE_STATEMENT",
    "EQUIPROBABILITY_STATEMENT",
    "INDEPENDENT_STREAMS_METHODOLOGY_NOTICE",
    "MAX_SCENARIO_CONFIGURATIONS",
    "PAIRED_STREAM_METHODOLOGY_NOTICE",
    "REGISTERED_TARIFF_CATALOG",
    "SCENARIO_LAB_VERSION",
    "ScenarioComparisonReport",
    "ScenarioLab",
    "VerifiedTariffRecord",
    "analyze_multi_configuration_coverage_and_overlap",
    "build_comparative_cost_summary",
    "build_configuration_cost_analysis",
    "compare_bet_combinations",
    "compare_explicit_combinations",
    "compute_configuration_coverage",
    "format_brl_from_cents",
    "resolve_active_verified_tariff",
    "run_scenario_comparison",
]
