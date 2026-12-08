"""Esquemas e contratos estruturados para o Motor Monte Carlo LOTUS AI (Etapa 5.1)."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Tuple


@dataclass(frozen=True)
class GameConfigurationSpec:
    """Configuração de um jogo ou aposta analisada na simulação Monte Carlo."""

    name: str
    chosen_count: int
    reference_bet: Optional[Tuple[int, ...]] = None
    reference_bet_mode: str = "explicit_reference_bet"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "chosen_count": self.chosen_count,
            "reference_bet": list(self.reference_bet) if self.reference_bet is not None else None,
            "reference_bet_mode": self.reference_bet_mode,
        }


@dataclass(frozen=True)
class MonteCarloSimulationConfig:
    """Parâmetros validados de entrada para execução Monte Carlo."""

    lottery_code: str
    universe_size: int
    drawn_count: int
    num_simulations: int
    batch_size: int
    seed: int
    seed_auto_generated: bool
    chosen_count: Optional[int] = None
    reference_bet: Optional[Tuple[int, ...]] = None
    reference_bet_mode: str = "none"
    consider_order: bool = False
    confidence_level: float = 0.95
    observation_points: Tuple[int, ...] = ()

    def to_dict(self) -> Dict[str, Any]:
        return {
            "lottery_code": self.lottery_code,
            "universe_size": self.universe_size,
            "drawn_count": self.drawn_count,
            "num_simulations": self.num_simulations,
            "batch_size": self.batch_size,
            "seed": self.seed,
            "seed_auto_generated": self.seed_auto_generated,
            "chosen_count": self.chosen_count,
            "reference_bet": list(self.reference_bet) if self.reference_bet is not None else None,
            "reference_bet_mode": self.reference_bet_mode,
            "consider_order": self.consider_order,
            "confidence_level": self.confidence_level,
            "observation_points": list(self.observation_points),
        }


@dataclass(frozen=True)
class SimulationMetadata:
    """Metadados de rastreabilidade, reprodutibilidade e desempenho da simulação."""

    execution_id: str
    lottery_code: str
    num_simulations: int
    batch_size: int
    batches_executed: int
    seed: int
    seed_auto_generated: bool
    executed_at_utc: str
    engine_version: str
    python_version: str
    python_implementation: str
    rng_algorithm: str
    rng_generator_id: str
    execution_time_seconds: float
    simulations_per_second: float
    peak_traced_memory_bytes: int
    config: Dict[str, Any]
    mathematical_parameters: Dict[str, Any]
    reproducibility_signature: str
    reproducibility_notice: str
    independence_axiom_notice: str
    monte_carlo_disclaimer: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class BinomialConfidenceInterval:
    """Intervalo de confiança binomial com escolha fundamentada para eventos raros."""

    confidence_level: float
    recommended_method: str
    normal_approximation_valid: bool
    normal_approximation_rule: str
    wilson_lower: float
    wilson_upper: float
    clopper_pearson_lower: float
    clopper_pearson_upper: float
    recommended_lower: float
    recommended_upper: float

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class MonteCarloSimulationResult:
    """Relatório completo e reproduzível de uma simulação Monte Carlo."""

    metadata: SimulationMetadata
    number_frequencies: List[Dict[str, Any]]
    positional_frequencies: Optional[List[Dict[str, Any]]]
    parity_distribution: List[Dict[str, Any]]
    sum_statistics: Dict[str, Any]
    even_count_statistics: Dict[str, Any]
    hit_distribution: Optional[List[Dict[str, Any]]] = None
    hit_statistics: Optional[Dict[str, Any]] = None
    theoretical_comparison: Optional[Dict[str, Any]] = None
    convergence_report: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "metadata": self.metadata.to_dict(),
            "number_frequencies": self.number_frequencies,
            "positional_frequencies": self.positional_frequencies,
            "parity_distribution": self.parity_distribution,
            "sum_statistics": self.sum_statistics,
            "even_count_statistics": self.even_count_statistics,
            "hit_distribution": self.hit_distribution,
            "hit_statistics": self.hit_statistics,
            "theoretical_comparison": self.theoretical_comparison,
            "convergence_report": self.convergence_report,
        }


@dataclass(frozen=True)
class ConfigurationComparisonResult:
    """Resultado comparativo entre múltiplas configurações de jogo via Monte Carlo."""

    comparison_id: str
    lottery_code: str
    num_simulations: int
    batch_size: int
    seed: int
    same_draw_stream_for_comparison: bool
    comparison_methodology: str
    seed_derivation_method: str
    derived_seeds: List[Dict[str, Any]]
    executed_at_utc: str
    engine_version: str
    python_version: str
    python_implementation: str
    rng_algorithm: str
    rng_generator_id: str
    execution_time_seconds: float
    track_memory_enabled: bool
    peak_traced_memory_bytes: int
    memory_tracking_scope: str
    configurations: List[Dict[str, Any]]
    reproducibility_notice: str
    independence_axiom_notice: str
    monte_carlo_disclaimer: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
