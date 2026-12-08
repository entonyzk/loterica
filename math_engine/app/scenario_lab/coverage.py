"""Análise exata de cobertura combinatória, interseções e comparação de combinações (Etapa 5.2)."""

from __future__ import annotations

from collections import Counter
from decimal import Decimal, getcontext
from fractions import Fraction
from math import comb
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..core.axioms import exact_combination_count, hypergeometric_hit_detail
from ..models.registry import RegisteredLotterySpec
from ..monte_carlo.sampling import numbers_to_bitmask
from ..monte_carlo.validation import get_supported_monte_carlo_spec, validate_reference_bet

getcontext().prec = 60

EQUIPROBABILITY_STATEMENT = (
    "Em sorteios justos e independentes, toda combinação individual válida do mesmo tamanho possui exatamente "
    "a mesma probabilidade matemática (1 / C(N, s) para aposta simples). Padrões visuais, paridade, sequência "
    "ou ausência de interseções não tornam nenhuma aposta individual mais provável."
)

COVERAGE_VS_GUARANTEE_STATEMENT = (
    "Cobertura combinatória indica a fração exata dos C(N, s) subconjuntos de sorteio cobertos pelas "
    "combinações simples equivalentes analisadas. Maior cobertura reduz o espaço não coberto apenas mediante "
    "maior quantidade de combinações equivalentes (e maior custo), sem jamais constituir garantia de acerto."
)


def _frac_pct(frac: Fraction) -> float:
    if frac.numerator == 0:
        return 0.0
    if frac.numerator == frac.denominator:
        return 100.0
    return float((Decimal(frac.numerator) * Decimal(100)) / Decimal(frac.denominator))


def _frac_sci(frac: Fraction) -> str:
    if frac.numerator == 0:
        return "0"
    if frac.numerator == frac.denominator:
        return "1"
    val = Decimal(frac.numerator) / Decimal(frac.denominator)
    return f"{val:.8E}"


def _odds_one_in(frac: Fraction) -> Optional[str]:
    if frac.numerator <= 0:
        return None
    return str((frac.denominator + frac.numerator // 2) // frac.numerator)


def compute_configuration_coverage(
    *,
    spec: RegisteredLotterySpec,
    chosen_count: int,
    name: str,
) -> Dict[str, Any]:
    """
    Calcula exatamente, sem materialização do espaço amostral:
    - Quantidade de combinações simples equivalentes C(k, s)
    - Subconjuntos de s dezenas cobertos (6 na Mega-Sena, 15 na Lotofácil)
    - Cobertura exata do espaço total C(N, s)
    - Probabilidades teóricas de prêmio principal e de ao menos uma faixa premiada (separadas da cobertura)
    """
    universe_size = int(spec.universe_size)  # type: ignore[arg-type]
    drawn_count = int(spec.drawn_count)  # type: ignore[arg-type]

    eq_simple = comb(chosen_count, drawn_count) if chosen_count >= drawn_count else 0
    total_draw_space = exact_combination_count(universe_size, drawn_count)

    cov_frac = Fraction(eq_simple, total_draw_space)
    cov_pct = _frac_pct(cov_frac)

    # Probabilidade exata de acertar todas as s dezenas sorteadas (faixa principal)
    main_detail = hypergeometric_hit_detail(universe_size, drawn_count, chosen_count, drawn_count)
    main_frac = Fraction(int(main_detail["exact_numerator"]), int(main_detail["exact_denominator"]))

    # Probabilidade exata de atingir alguma faixa oficial premiada (P(X in official_prize_hits))
    official_hits = sorted(spec.official_prize_hits or ())
    any_prize_frac = Fraction(0, 1)
    for h in official_hits:
        det = hypergeometric_hit_detail(universe_size, drawn_count, chosen_count, h)
        if not det["is_impossible"]:
            any_prize_frac += Fraction(int(det["exact_numerator"]), int(det["exact_denominator"]))

    any_prize_prob = float(Decimal(any_prize_frac.numerator) / Decimal(any_prize_frac.denominator))

    return {
        "name": name,
        "lottery_code": spec.code,
        "universe_size": universe_size,
        "drawn_count": drawn_count,
        "chosen_count": chosen_count,
        "equivalent_simple_combinations": eq_simple,
        "covered_drawn_subsets_count": eq_simple,
        "covered_drawn_subset_size": drawn_count,
        "total_draw_space_combinations": str(total_draw_space),
        "space_coverage_fraction": f"{cov_frac.numerator} / {cov_frac.denominator}",
        "space_coverage_exact_numerator": str(cov_frac.numerator),
        "space_coverage_exact_denominator": str(cov_frac.denominator),
        "space_coverage_percentage": cov_pct,
        "space_coverage_scientific": _frac_sci(cov_frac),
        "main_prize_probability": float(main_detail["probability"]),
        "main_prize_odds_one_in": _odds_one_in(main_frac),
        "any_prize_probability": any_prize_prob,
        "any_prize_odds_one_in": _odds_one_in(any_prize_frac),
        "official_prize_hit_tiers": official_hits,
        "guarantees_win": False,
        "coverage_vs_prize_distinction": (
            f"Esta configuração de {chosen_count} dezenas equivale a {eq_simple} apostas simples de {drawn_count} dezenas, "
            f"cobrindo {cov_pct:.6g}% dos {total_draw_space} sorteios possíveis para a faixa principal ({drawn_count} acertos). "
            f"A probabilidade de acertar ao menos uma faixa premiada ({official_hits}) em um único sorteio é {any_prize_prob * 100:.6g}%."
        ),
    }


def _exact_union_drawn_subsets_via_inclusion_exclusion(
    masks: Sequence[int],
    drawn_count: int,
) -> int:
    """
    Calcula |⋃_{i=1}^m S(B_i)| exato via Princípio da Inclusão-Exclusão usando bitmasks,
    onde S(B_i) = {D ⊂ B_i : |D| = drawn_count}, sem materializar nenhum subconjunto.
    Complexidade O(2^m) (máximo 1.023 iterações para m <= 10).
    """
    m = len(masks)
    if m == 0:
        return 0
    if m == 1:
        k = masks[0].bit_count()
        return comb(k, drawn_count) if k >= drawn_count else 0

    all_ones = (1 << max(1, max(m, 1))) - 1
    _ = all_ones  # apenas clareza

    # DP sobre subconjuntos por máscara de seleção 1..(2^m - 1): O(2^m) com 1 AND por estado
    full_limit = 1 << m
    inter_masks = [0] * full_limit
    signs = [0] * full_limit

    for idx in range(m):
        bit = 1 << idx
        inter_masks[bit] = masks[idx]
        signs[bit] = 1

    total_union = 0
    for subset in range(1, full_limit):
        lsb = subset & -subset
        prev = subset ^ lsb
        if prev != 0:
            inter_masks[subset] = inter_masks[prev] & inter_masks[lsb]
            signs[subset] = -signs[prev]

        inter_size = inter_masks[subset].bit_count()
        if inter_size >= drawn_count:
            total_union += signs[subset] * comb(inter_size, drawn_count)

    return total_union


def analyze_multi_configuration_coverage_and_overlap(
    *,
    spec: RegisteredLotterySpec,
    config_entries: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Calcula cobertura combinatória individual exata C(k, s) para cada configuração e,
    SOMENTE quando todas as configurações possuem apostas explícitas (`explicit_reference_bet`),
    calcula cobertura conjunta real, interseções e redundância via inclusão-exclusão sem materialização.
    Se houver qualquer representante canônico (`chosen_count` sem dezenas explícitas),
    a cobertura agregada e a redundância real são marcadas explicitamente como não determinadas.
    """
    universe_size = int(spec.universe_size)  # type: ignore[arg-type]
    drawn_count = int(spec.drawn_count)  # type: ignore[arg-type]
    total_draw_space = exact_combination_count(universe_size, drawn_count)

    per_config: List[Dict[str, Any]] = []
    masks: List[int] = []
    modes: List[str] = []
    names: List[str] = []
    bets: List[Tuple[int, ...]] = []

    for cfg in config_entries:
        name = str(cfg["name"])
        chosen_count = int(cfg["chosen_count"])
        bet_tuple = tuple(int(x) for x in cfg["reference_bet"])
        mode = str(cfg.get("reference_bet_mode", "explicit_reference_bet"))

        cov_item = compute_configuration_coverage(
            spec=spec,
            chosen_count=chosen_count,
            name=name,
        )
        cov_item["reference_bet_mode"] = mode
        cov_item["reference_bet"] = list(bet_tuple) if mode == "explicit_reference_bet" else None
        per_config.append(cov_item)

        masks.append(numbers_to_bitmask(bet_tuple))
        modes.append(mode)
        names.append(name)
        bets.append(bet_tuple)

    all_explicit = len(modes) > 0 and all(m == "explicit_reference_bet" for m in modes)
    canonical_names = [names[idx] for idx, m in enumerate(modes) if m != "explicit_reference_bet"]
    nominal_simple_sum = sum(int(item["equivalent_simple_combinations"]) for item in per_config)

    if all_explicit:
        union_covered = _exact_union_drawn_subsets_via_inclusion_exclusion(masks, drawn_count)
        redundant_simple = nominal_simple_sum - union_covered
        union_frac = Fraction(union_covered, total_draw_space)
        redundancy_frac = (
            Fraction(redundant_simple, nominal_simple_sum) if nominal_simple_sum > 0 else Fraction(0, 1)
        )

        # Subconjuntos exclusivos cobertos somente por cada configuração i:
        # |S(B_i) \ ⋃_{j != i} S(B_j)| = |⋃ S| - |⋃_{j != i} S(B_j)|
        for idx, item in enumerate(per_config):
            other_masks = [masks[j] for j in range(len(masks)) if j != idx]
            union_without_i = _exact_union_drawn_subsets_via_inclusion_exclusion(other_masks, drawn_count)
            exclusive_i = union_covered - union_without_i
            item["exclusive_drawn_subsets_count"] = exclusive_i
            item["shared_with_other_configs_subsets_count"] = (
                int(item["equivalent_simple_combinations"]) - exclusive_i
            )

        pairwise_drawn_intersections: List[Dict[str, Any]] = []
        for i in range(len(masks)):
            for j in range(i + 1, len(masks)):
                shared_nums_mask = masks[i] & masks[j]
                shared_nums_count = shared_nums_mask.bit_count()
                shared_drawn_subsets = (
                    comb(shared_nums_count, drawn_count) if shared_nums_count >= drawn_count else 0
                )
                union_nums_count = (masks[i] | masks[j]).bit_count()
                min_len = min(len(bets[i]), len(bets[j]))
                pairwise_drawn_intersections.append(
                    {
                        "first_name": names[i],
                        "second_name": names[j],
                        "shared_numbers_count": shared_nums_count,
                        "shared_drawn_subsets_count": shared_drawn_subsets,
                        "jaccard_number_similarity": (
                            (shared_nums_count / union_nums_count) if union_nums_count > 0 else 0.0
                        ),
                        "overlap_coefficient": (shared_nums_count / min_len) if min_len > 0 else 0.0,
                    }
                )

        ensemble_coverage: Dict[str, Any] = {
            "is_determined": True,
            "determination_status": "exact_explicit_portfolio",
            "undetermined_reason": None,
            "nominal_equivalent_simple_combinations": nominal_simple_sum,
            "distinct_covered_drawn_subsets_count": union_covered,
            "redundant_drawn_subsets_count": redundant_simple,
            "redundancy_percentage": _frac_pct(redundancy_frac),
            "ensemble_space_coverage_fraction": f"{union_frac.numerator} / {union_frac.denominator}",
            "ensemble_space_coverage_exact_numerator": str(union_frac.numerator),
            "ensemble_space_coverage_exact_denominator": str(union_frac.denominator),
            "ensemble_space_coverage_percentage": _frac_pct(union_frac),
            "computation_method": "exact_bitmask_inclusion_exclusion_without_materialization",
            "guarantees_win": False,
        }
        canonical_warning: Optional[str] = None
    else:
        for item in per_config:
            item["exclusive_drawn_subsets_count"] = None
            item["shared_with_other_configs_subsets_count"] = None

        pairwise_drawn_intersections = []
        undetermined_msg = (
            "Cobertura agregada, redundância e interseções reais da carteira não estão determinadas porque as "
            f"configurações {canonical_names} informaram apenas quantidade de dezenas (representante canônico "
            "simétrico [1..k] usado exclusivamente para métricas individuais na simulação). "
            "Informe dezenas explícitas em todas as configurações para calcular cobertura conjunta real."
        )
        ensemble_coverage = {
            "is_determined": False,
            "determination_status": "undetermined_canonical_configurations_present",
            "undetermined_reason": undetermined_msg,
            "canonical_configurations": canonical_names,
            "nominal_equivalent_simple_combinations": nominal_simple_sum,
            "distinct_covered_drawn_subsets_count": None,
            "redundant_drawn_subsets_count": None,
            "redundancy_percentage": None,
            "ensemble_space_coverage_fraction": None,
            "ensemble_space_coverage_exact_numerator": None,
            "ensemble_space_coverage_exact_denominator": None,
            "ensemble_space_coverage_percentage": None,
            "computation_method": "not_computed_requires_explicit_bets_for_all_configurations",
            "guarantees_win": False,
        }
        canonical_warning = undetermined_msg

    return {
        "lottery_code": spec.code,
        "drawn_subset_size": drawn_count,
        "total_draw_space_combinations": str(total_draw_space),
        "configurations_count": len(per_config),
        "is_aggregate_coverage_determined": all_explicit,
        "canonical_configurations": canonical_names,
        "per_configuration": per_config,
        "ensemble_coverage": ensemble_coverage,
        "pairwise_subset_intersections": pairwise_drawn_intersections,
        "canonical_symmetry_notice": canonical_warning,
        "coverage_vs_guarantee_notice": COVERAGE_VS_GUARANTEE_STATEMENT,
    }


def compare_explicit_combinations(
    *,
    lottery_code: str,
    bets: Sequence[Sequence[int]],
    names: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    """
    Analisa de 1 a 10 apostas explícitas da modalidade (Mega-Sena ou Lotofácil), calculando:
    - Dezenas compartilhadas e exclusivas
    - Interseção par-a-par e similaridade (Jaccard e percentual de sobreposição)
    - Quantidade de apostas distintas e combinações simples equivalentes distintas (sem materialização)
    - Redundância entre apostas
    """
    spec = get_supported_monte_carlo_spec(lottery_code)
    if isinstance(bets, (str, bytes)) or not isinstance(bets, Sequence):
        raise ValueError("bets deve ser uma sequência de apostas.")
    if len(bets) < 1 or len(bets) > 10:
        raise ValueError("compare_explicit_combinations suporta entre 1 e 10 apostas por execução.")

    if names is not None:
        if len(names) != len(bets):
            raise ValueError("names deve ter o mesmo tamanho de bets.")
        resolved_names = [str(n).strip() or f"Aposta {idx + 1}" for idx, n in enumerate(names)]
    else:
        resolved_names = [f"Aposta {idx + 1}" for idx in range(len(bets))]

    normalized_bets: List[Tuple[int, ...]] = []
    for raw_bet in bets:
        normalized_bets.append(validate_reference_bet(raw_bet, spec=spec))

    drawn_count = int(spec.drawn_count)  # type: ignore[arg-type]
    universe_size = int(spec.universe_size)  # type: ignore[arg-type]
    total_draw_space = exact_combination_count(universe_size, drawn_count)

    bet_sets = [set(b) for b in normalized_bets]
    masks = [numbers_to_bitmask(b) for b in normalized_bets]

    distinct_bet_counts = Counter(normalized_bets)
    distinct_bets = list(distinct_bet_counts.keys())

    # Dezenas compartilhadas e exclusivas
    all_shared = sorted(set.intersection(*bet_sets)) if bet_sets else []
    union_numbers = sorted(set.union(*bet_sets)) if bet_sets else []

    number_appearances: Counter[int] = Counter()
    for bset in bet_sets:
        for num in bset:
            number_appearances[num] += 1

    shared_by_at_least_two = sorted(num for num, cnt in number_appearances.items() if cnt >= 2)

    per_bet_details: List[Dict[str, Any]] = []
    for idx, bset in enumerate(bet_sets):
        others_union: set[int] = set()
        for jdx, oset in enumerate(bet_sets):
            if jdx != idx:
                others_union |= oset
        exclusive = sorted(bset - others_union)
        shared_with_any = sorted(bset & others_union)
        eq_simple = comb(len(bset), drawn_count)
        per_bet_details.append(
            {
                "name": resolved_names[idx],
                "numbers": list(normalized_bets[idx]),
                "chosen_count": len(normalized_bets[idx]),
                "equivalent_simple_combinations": eq_simple,
                "exclusive_numbers": exclusive,
                "exclusive_count": len(exclusive),
                "shared_with_at_least_one_other": shared_with_any,
                "shared_count": len(shared_with_any),
            }
        )

    pairwise: List[Dict[str, Any]] = []
    for i in range(len(bet_sets)):
        for j in range(i + 1, len(bet_sets)):
            inter = sorted(bet_sets[i] & bet_sets[j])
            uni = bet_sets[i] | bet_sets[j]
            excl_i = sorted(bet_sets[i] - bet_sets[j])
            excl_j = sorted(bet_sets[j] - bet_sets[i])
            len_i = len(bet_sets[i])
            len_j = len(bet_sets[j])
            inter_len = len(inter)
            jaccard = inter_len / len(uni) if uni else 0.0
            overlap_coeff = inter_len / min(len_i, len_j) if min(len_i, len_j) > 0 else 0.0
            pct_i = (inter_len / len_i) * 100.0 if len_i > 0 else 0.0
            pct_j = (inter_len / len_j) * 100.0 if len_j > 0 else 0.0
            shared_drawn_sub = comb(inter_len, drawn_count) if inter_len >= drawn_count else 0

            pairwise.append(
                {
                    "first_name": resolved_names[i],
                    "second_name": resolved_names[j],
                    "shared_numbers": inter,
                    "shared_count": inter_len,
                    "exclusive_to_first": excl_i,
                    "exclusive_to_second": excl_j,
                    "union_count": len(uni),
                    "jaccard_similarity": jaccard,
                    "overlap_coefficient": overlap_coeff,
                    "overlap_pct_of_first": pct_i,
                    "overlap_pct_of_second": pct_j,
                    "average_overlap_pct": 0.5 * (pct_i + pct_j),
                    "shared_drawn_subsets_count": shared_drawn_sub,
                }
            )

    nominal_simple_count = sum(comb(len(b), drawn_count) for b in normalized_bets)
    distinct_simple_count = _exact_union_drawn_subsets_via_inclusion_exclusion(masks, drawn_count)
    redundant_simple_count = nominal_simple_count - distinct_simple_count
    red_frac = Fraction(redundant_simple_count, nominal_simple_count) if nominal_simple_count > 0 else Fraction(0, 1)
    cov_frac = Fraction(distinct_simple_count, total_draw_space)

    avg_overlap_pct = (
        sum(p["average_overlap_pct"] for p in pairwise) / len(pairwise)
        if pairwise
        else 0.0
    )
    avg_jaccard = (
        sum(p["jaccard_similarity"] for p in pairwise) / len(pairwise)
        if pairwise
        else 0.0
    )

    return {
        "lottery_code": spec.code,
        "universe_size": universe_size,
        "drawn_count": drawn_count,
        "submitted_bets_count": len(normalized_bets),
        "distinct_bets_count": len(distinct_bets),
        "duplicate_bets_count": len(normalized_bets) - len(distinct_bets),
        "distinct_numbers_union": union_numbers,
        "distinct_numbers_used_count": len(union_numbers),
        "shared_numbers_all": all_shared,
        "shared_numbers_at_least_two_bets": shared_by_at_least_two,
        "number_appearance_counts": {str(k): v for k, v in sorted(number_appearances.items())},
        "per_bet": per_bet_details,
        "pairwise_intersections": pairwise,
        "summary_metrics": {
            "average_pairwise_jaccard_similarity": avg_jaccard,
            "average_pairwise_overlap_percentage": avg_overlap_pct,
            "nominal_simple_combinations_count": nominal_simple_count,
            "distinct_simple_combinations_count": distinct_simple_count,
            "redundant_simple_combinations_count": redundant_simple_count,
            "redundancy_percentage": _frac_pct(red_frac),
            "distinct_space_coverage_percentage": _frac_pct(cov_frac),
            "distinct_space_coverage_fraction": f"{cov_frac.numerator} / {cov_frac.denominator}",
        },
        "equiprobability_notice": EQUIPROBABILITY_STATEMENT,
        "coverage_vs_guarantee_notice": COVERAGE_VS_GUARANTEE_STATEMENT,
    }
