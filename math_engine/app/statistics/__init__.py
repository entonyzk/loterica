"""Módulo de estatística descritiva histórica do Motor Matemático LOTUS AI (Etapa 4)."""

from .descriptive import (
    DESCRIPTIVE_STATISTICS_DISCLAIMER,
    compare_historical_periods,
    compute_cooccurrences,
    compute_contest_distributions,
    compute_frequencies_and_chi_square,
    compute_intervals_and_recency,
    compute_statistics_overview,
)

__all__ = [
    "DESCRIPTIVE_STATISTICS_DISCLAIMER",
    "compute_frequencies_and_chi_square",
    "compute_intervals_and_recency",
    "compute_contest_distributions",
    "compute_cooccurrences",
    "compare_historical_periods",
    "compute_statistics_overview",
]
