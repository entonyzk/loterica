"""Esquemas e contratos estruturados para o Laboratório de Cenários LOTUS AI (Etapa 5.2)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
import json
from typing import Any, Dict, List, Optional


@dataclass(frozen=True)
class ScenarioComparisonReport:
    """Relatório estruturado e exportável para JSON do Laboratório de Cenários."""

    comparison_id: str
    lottery_code: str
    num_simulations: int
    batch_size: int
    base_seed: int
    seed_auto_generated: bool
    derived_seeds: List[Dict[str, Any]]
    comparison_methodology: str
    same_draw_stream_for_comparison: bool
    seed_derivation_method: str
    engine_version: str
    scenario_lab_version: str
    python_version: str
    python_implementation: str
    rng_algorithm: str
    rng_generator_id: str
    executed_at_utc: str
    execution_time_seconds: float
    track_memory_enabled: bool
    peak_traced_memory_bytes: int
    memory_tracking_scope: str
    reproducibility_signature: str
    individual_results: List[Dict[str, Any]]
    coverage_analysis: Dict[str, Any]
    overlap_analysis: Dict[str, Any]
    cost_analysis: Dict[str, Any]
    theoretical_and_simulated_comparison: List[Dict[str, Any]]
    methodological_notices: Dict[str, str]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    def to_json(self, *, indent: Optional[int] = 2) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent)
