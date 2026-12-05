"""Acompanhamento de convergência estatística em pontos de observação."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence

from ..core.axioms import hypergeometric_hit_detail
from .metrics import compute_binomial_ci

CONVERGENCE_DISCLAIMER = (
    "O acompanhamento de convergência ilustra a redução esperada do erro amostral médio na escala 1/√n "
    "(Lei dos Grandes Números). Atingir um volume elevado de simulações não garante convergência perfeita "
    "em amostra finita e nunca aumenta a probabilidade de ganho em concursos futuros."
)


class ConvergenceTracker:
    """Registra métricas de aproximação empírica vs teórica ao longo dos marcos de simulação."""

    def __init__(
        self,
        *,
        universe_size: int,
        drawn_count: int,
        chosen_count: Optional[int],
        observation_points: Sequence[int],
        confidence_level: float,
    ) -> None:
        self.universe_size = universe_size
        self.drawn_count = drawn_count
        self.chosen_count = chosen_count
        self.observation_points = tuple(observation_points)
        self.confidence_level = confidence_level
        self.checkpoints: List[Dict[str, Any]] = []

        self._theo_number_prob = drawn_count / universe_size
        self._theo_mean_sum = drawn_count * (universe_size + 1) / 2.0
        self._theo_even_ratio = (universe_size // 2) / universe_size

        self._hit_theoretical: Dict[int, Dict[str, Any]] = {}
        if chosen_count is not None:
            max_hits = min(drawn_count, chosen_count)
            for r in range(0, max_hits + 1):
                detail = hypergeometric_hit_detail(universe_size, drawn_count, chosen_count, r)
                self._hit_theoretical[r] = detail

    def record_checkpoint(
        self,
        *,
        simulations_completed: int,
        number_counts: Sequence[int],
        total_sum_acc: int,
        total_evens_acc: int,
        hit_counts: Optional[Sequence[int]],
    ) -> None:
        """Captura foto exata do erro observado vs valores teóricos em `simulations_completed`."""
        n = simulations_completed
        if n <= 0:
            raise ValueError("simulations_completed deve ser positivo para checkpoint.")

        # 1. Uniformidade das dezenas
        theo_p = self._theo_number_prob
        max_num_abs_diff = 0.0
        sum_num_abs_diff = 0.0
        for num in range(1, self.universe_size + 1):
            freq = number_counts[num] / n
            diff = abs(freq - theo_p)
            sum_num_abs_diff += diff
            if diff > max_num_abs_diff:
                max_num_abs_diff = diff
        mean_num_abs_diff = sum_num_abs_diff / self.universe_size

        # 2. Média da soma e paridade
        obs_mean_sum = total_sum_acc / n
        sum_mean_abs_diff = abs(obs_mean_sum - self._theo_mean_sum)
        obs_even_ratio = total_evens_acc / (n * self.drawn_count)
        even_ratio_abs_diff = abs(obs_even_ratio - self._theo_even_ratio)

        # 3. Distribuição de acertos (se aposta de referência estiver configurada)
        hit_metrics: Optional[Dict[str, Any]] = None
        if self.chosen_count is not None and hit_counts is not None:
            max_hits = min(self.drawn_count, self.chosen_count)
            l1_err = 0.0
            max_hit_abs_diff = 0.0
            tracked_tiers: List[Dict[str, Any]] = []

            for r in range(0, max_hits + 1):
                detail = self._hit_theoretical[r]
                theo_r = float(detail["probability"])
                is_imp = bool(detail["is_impossible"])
                cnt_r = int(hit_counts[r])
                sim_r = cnt_r / n
                diff_r = sim_r - theo_r
                abs_diff_r = abs(diff_r)
                l1_err += abs_diff_r
                if abs_diff_r > max_hit_abs_diff:
                    max_hit_abs_diff = abs_diff_r

                if not is_imp:
                    rel_pct = (diff_r / theo_r) * 100.0 if theo_r > 0.0 else None
                    theo_se = math.sqrt(theo_r * (1.0 - theo_r) / n)
                    ci = compute_binomial_ci(
                        successes=cnt_r,
                        trials=n,
                        theoretical_probability=theo_r,
                        confidence_level=self.confidence_level,
                    )
                    tracked_tiers.append(
                        {
                            "hits": r,
                            "simulated_count": cnt_r,
                            "observed_frequency": sim_r,
                            "theoretical_probability": theo_r,
                            "absolute_difference": diff_r,
                            "relative_difference_pct": rel_pct,
                            "theoretical_standard_error": theo_se,
                            "confidence_interval": ci.to_dict(),
                        }
                    )

            hit_metrics = {
                "total_variation_distance": 0.5 * l1_err,
                "l1_error": l1_err,
                "max_absolute_difference": max_hit_abs_diff,
                "by_hits": tracked_tiers,
            }

        self.checkpoints.append(
            {
                "simulations_completed": n,
                "number_uniformity": {
                    "theoretical_marginal_probability": theo_p,
                    "max_absolute_difference": max_num_abs_diff,
                    "mean_absolute_difference": mean_num_abs_diff,
                },
                "draw_sum": {
                    "observed_mean": obs_mean_sum,
                    "theoretical_mean": self._theo_mean_sum,
                    "absolute_difference": sum_mean_abs_diff,
                },
                "parity": {
                    "observed_even_proportion": obs_even_ratio,
                    "theoretical_even_proportion": self._theo_even_ratio,
                    "absolute_difference": even_ratio_abs_diff,
                },
                "hit_distribution": hit_metrics,
            }
        )

    def build_report(self) -> Dict[str, Any]:
        """Consolida relatório sem declarar convergência definitiva por volume fixo."""
        summary: Dict[str, Any] = {
            "checkpoints_count": len(self.checkpoints),
            "observation_points": [cp["simulations_completed"] for cp in self.checkpoints],
            "converged_guaranteed": False,
        }

        if self.checkpoints:
            first = self.checkpoints[0]
            last = self.checkpoints[-1]
            n_first = first["simulations_completed"]
            n_last = last["simulations_completed"]
            summary["expected_se_scaling_factor"] = math.sqrt(n_first / n_last) if n_last > 0 else 1.0
            summary["initial_mean_number_abs_diff"] = first["number_uniformity"]["mean_absolute_difference"]
            summary["final_mean_number_abs_diff"] = last["number_uniformity"]["mean_absolute_difference"]
            summary["initial_max_number_abs_diff"] = first["number_uniformity"]["max_absolute_difference"]
            summary["final_max_number_abs_diff"] = last["number_uniformity"]["max_absolute_difference"]

            if first["hit_distribution"] is not None and last["hit_distribution"] is not None:
                summary["initial_hit_tvd"] = first["hit_distribution"]["total_variation_distance"]
                summary["final_hit_tvd"] = last["hit_distribution"]["total_variation_distance"]
                summary["initial_hit_max_abs_diff"] = first["hit_distribution"]["max_absolute_difference"]
                summary["final_hit_max_abs_diff"] = last["hit_distribution"]["max_absolute_difference"]

        return {
            "summary": summary,
            "checkpoints": self.checkpoints,
            "convergence_disclaimer": CONVERGENCE_DISCLAIMER,
        }
