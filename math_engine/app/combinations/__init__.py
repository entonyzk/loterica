"""Módulo Python do Laboratório Avançado de Combinações (Etapa 3 — LOTUS AI)."""

from .combinatorics_ops import (
    analyze_bet_set,
    analyze_constrained_universe,
    compare_strategies,
)
from .coverage import analyze_subset_coverage
from .generator import generate_controlled_bets
from .mega_virada import (
    compute_exact_multi_bet_tier_probabilities,
    generate_mega_virada_bundle,
)

__all__ = [
    "analyze_bet_set",
    "analyze_constrained_universe",
    "analyze_subset_coverage",
    "compare_strategies",
    "compute_exact_multi_bet_tier_probabilities",
    "generate_controlled_bets",
    "generate_mega_virada_bundle",
]
