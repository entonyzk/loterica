"""Gerador Matemático Inteligente da Mega da Virada — Motor Python LOTUS AI.

Reutiliza os módulos combinatórios oficiais (`generator.py`, `coverage.py`, `combinatorics_ops.py`
e `core/axioms.py`) e calcula probabilidades EXATAS para a união das 5 apostas simples por
programação dinâmica sobre átomos de Venn (equivalente à inclusão-exclusão exata, sem suposição
de independência e sem aproximação numérica).

Princípio fundamental: sorteios são independentes e equiprováveis — P(E_t | H_{t-1}) = P(E_t).
Nenhuma estatística descritiva (paridade, soma, faixas ou frequência) é tratada como vantagem
preditiva, e nenhuma combinação válida é descartada por parecer "incomum".
"""

from collections import Counter, defaultdict
from datetime import datetime, timezone
from decimal import Decimal, getcontext
from fractions import Fraction
from itertools import combinations
from math import comb
import secrets
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from ..core.axioms import INDEPENDENCE_AXIOM_STATEMENT, exact_combination_count
from .combinatorics_ops import analyze_bet_set
from .coverage import analyze_subset_coverage
from .generator import generate_controlled_bets

getcontext().prec = 60

MEGA_VIRADA_LOTTERY_CODE = "mega-sena"
MEGA_VIRADA_UNIVERSE_SIZE = 60
MEGA_VIRADA_DRAWN_COUNT = 6
MEGA_VIRADA_CHOSEN_COUNT = 6
MEGA_VIRADA_GAMES_COUNT = 5
MEGA_VIRADA_TOTAL_POSITIONS = MEGA_VIRADA_GAMES_COUNT * MEGA_VIRADA_CHOSEN_COUNT
MEGA_VIRADA_ENGINE_VERSION = "0.5.0"
MEGA_VIRADA_MAX_SEED = 2_147_483_647

MEGA_VIRADA_TIER_NAMES: Dict[int, str] = {
    6: "Sena (6 acertos)",
    5: "Quina (5 acertos)",
    4: "Quadra (4 acertos)",
}

METHODOLOGICAL_LIMITATIONS: List[str] = [
    "Cada sorteio da Mega-Sena/Mega da Virada é estatisticamente independente e equiprovável: P(E_t | H_{t-1}) = P(E_t).",
    "Reduzir sobreposição e aumentar a cobertura de pares/ternos melhora a eficiência combinatória do conjunto de 5 bilhetes, mas NÃO aumenta a probabilidade individual de qualquer dezena ser sorteada.",
    "A probabilidade exata da Sena para 5 apostas simples distintas é sempre 5 / 50.063.860 = 1 / 10.012.772, independentemente da escolha das dezenas.",
    "Paridade, soma das dezenas, faixas numéricas e distribuição de frequência são exibidas exclusivamente para fins descritivos — não constituem vantagem preditiva.",
    "Cobertura de pares e ternos não equivale a garantia de premiação: um prêmio só ocorre se o sorteio oficial coincidir com pelo menos 4 dezenas de uma mesma aposta.",
    "As 5 apostas selecionadas por busca combinatória local têm caráter heurístico sob semente reproduzível e não garantem ótimo global sobre todo o espaço C(50.063.860, 5).",
    "Este módulo não estima valores de rateio nem retorno financeiro esperado, pois o prêmio real depende da arrecadação e do número de ganhadores.",
]

FORMULAS_USED: List[Dict[str, str]] = [
    {
        "name": "Espaço amostral da Mega-Sena",
        "expression": "C(60, 6) = 60! / (6! × 54!) = 50.063.860",
    },
    {
        "name": "Probabilidade exata da Sena (5 apostas simples distintas)",
        "expression": "P(⋃_{i=1}^{5} { |D ∩ B_i| = 6 }) = 5 / C(60, 6) = 1 / 10.012.772",
    },
    {
        "name": "União exata por faixa (Quina e Quadra — sem independência)",
        "expression": "P(⋃_{i=1}^{5} E_{i,h}) = |{ D ⊆ {1..60}, |D|=6 : ∃i, |D ∩ B_i| = h }| / C(60, 6)",
    },
    {
        "name": "Cálculo exato via átomos de Venn (equivalente à inclusão-exclusão)",
        "expression": "Partição de {1..N} segundo assinatura binária nos 5 bilhetes B_1..B_5 e contagem inteira exata DP sobre k=6 dezenas sorteadas",
    },
    {
        "name": "Probabilidade exata por melhor faixa (eventos mutuamente exclusivos)",
        "expression": "P(max_i |D ∩ B_i| = h) para h ∈ {6, 5, 4}; ∑ P(best=h) + P(sem prêmio) = 1",
    },
    {
        "name": "Probabilidade individual de referência (1 aposta simples)",
        "expression": "P(|D ∩ B| = h) = C(6, h) × C(54, 6 − h) / C(60, 6)",
    },
    {
        "name": "Cobertura combinatória de t-subconjuntos (t ∈ {2, 3})",
        "expression": "Cobertura(t) = |⋃_{i=1}^{5} C(B_i, t)| / C(60, t)",
    },
]


def _format_decimal_pct(frac: Fraction) -> str:
    if frac.numerator == 0:
        return "0%"
    if frac.numerator == frac.denominator:
        return "100%"
    val = (Decimal(frac.numerator) * Decimal(100)) / Decimal(frac.denominator)
    return f"{val:.6g}%"


def _format_decimal_sci(frac: Fraction) -> str:
    if frac.numerator == 0:
        return "0"
    if frac.numerator == frac.denominator:
        return "1"
    val = Decimal(frac.numerator) / Decimal(frac.denominator)
    return f"{val:.8E}"


def _rounded_odds_one_in(frac: Fraction) -> Optional[str]:
    if frac.numerator <= 0:
        return None
    return str((frac.denominator + frac.numerator // 2) // frac.numerator)


def _exact_odds_one_in_display(frac: Fraction) -> Optional[str]:
    if frac.numerator <= 0:
        return None
    if frac.denominator % frac.numerator == 0:
        return str(frac.denominator // frac.numerator)
    val = Decimal(frac.denominator) / Decimal(frac.numerator)
    return f"{val:.2f}"


def _build_probability_entry(
    *,
    key: str,
    label: str,
    tier_hits: Optional[int],
    raw_num: int,
    raw_den: int,
    naive_sum_num: int,
    single_bet_raw_num: int,
    definition: str,
) -> Dict[str, Any]:
    frac = Fraction(raw_num, raw_den)
    prob_float = float(Decimal(frac.numerator) / Decimal(frac.denominator))
    overlap_adj = naive_sum_num - raw_num
    return {
        "key": key,
        "label": label,
        "tier_hits": tier_hits,
        "raw_numerator": str(raw_num),
        "raw_denominator": str(raw_den),
        "exact_numerator": str(frac.numerator),
        "exact_denominator": str(frac.denominator),
        "reduced_fraction": f"{frac.numerator} / {frac.denominator}",
        "probability": prob_float,
        "percentage": _format_decimal_pct(frac),
        "scientific_notation": _format_decimal_sci(frac),
        "odds_one_in": _rounded_odds_one_in(frac),
        "odds_one_in_decimal": _exact_odds_one_in_display(frac),
        "single_bet_raw_numerator": str(single_bet_raw_num),
        "naive_sum_numerator": str(naive_sum_num),
        "overlap_adjustment": str(overlap_adj),
        "is_exact": True,
        "method": "exact_venn_atom_dp",
        "definition": definition,
    }


def compute_exact_multi_bet_tier_probabilities(
    *,
    universe_size: int,
    drawn_count: int,
    bets: Sequence[Sequence[int]],
    tier_hits_list: Sequence[int],
) -> Dict[str, Any]:
    """Calcula exatamente a distribuição conjunta de acertos sobre um conjunto de apostas simples.

    Usa programação dinâmica exata com inteiros Python sobre os átomos do diagrama de Venn
    gerado pelos bilhetes em {1..universe_size}. Equivalente algebricamente ao princípio da
    inclusão-exclusão, porém mais rápido, sem erro de cancelamento e verificável contra
    a soma total C(universe_size, drawn_count).
    """
    q = len(bets)
    if q < 1:
        raise ValueError("Informe ao menos 1 aposta para cálculo de união exata.")

    bet_sets: List[Set[int]] = []
    seen_canonical: Set[Tuple[int, ...]] = set()
    for idx, b in enumerate(bets):
        uniq = tuple(sorted(set(b)))
        if len(uniq) != drawn_count or len(uniq) != len(b):
            raise ValueError(
                f"Aposta #{idx + 1} inválida: deve conter exatamente {drawn_count} dezenas distintas."
            )
        for n in uniq:
            if isinstance(n, bool) or not isinstance(n, int) or n < 1 or n > universe_size:
                raise ValueError(
                    f"Dezena {n} na aposta #{idx + 1} fora do universo [1..{universe_size}]."
                )
        if uniq in seen_canonical:
            raise ValueError(f"Aposta #{idx + 1} é duplicada no conjunto.")
        seen_canonical.add(uniq)
        bet_sets.append(set(uniq))

    total_space = exact_combination_count(universe_size, drawn_count)
    sorted_tiers = sorted({int(h) for h in tier_hits_list}, reverse=True)
    if not sorted_tiers:
        raise ValueError("tier_hits_list não pode ser vazio.")
    min_prize_hit = min(sorted_tiers)

    # Partição do universo em átomos de Venn segundo pertinência a cada aposta
    mask_counts: Dict[int, int] = defaultdict(int)
    for x in range(1, universe_size + 1):
        mask = 0
        for i, bs in enumerate(bet_sets):
            if x in bs:
                mask |= 1 << i
        mask_counts[mask] += 1

    outside = mask_counts.pop(0, 0)
    atoms = list(mask_counts.items())

    # DP inteiro exato: estado = (total_drawn_inside_union, hits_bet_0, ..., hits_bet_{q-1})
    state_dp: Dict[Tuple[int, ...], int] = {(0,) * (q + 1): 1}
    for mask, cnt in atoms:
        affected = [i for i in range(q) if mask & (1 << i)]
        next_dp: Dict[Tuple[int, ...], int] = defaultdict(int)
        for state, ways in state_dp.items():
            d = state[0]
            max_take = min(cnt, drawn_count - d)
            for take in range(max_take + 1):
                if take == 0:
                    next_dp[state] += ways
                else:
                    new_hits = list(state[1:])
                    for i in affected:
                        new_hits[i] += take
                    next_dp[(d + take, *new_hits)] += ways * comb(cnt, take)
        state_dp = next_dp

    at_least_one_counts: Dict[int, int] = {h: 0 for h in sorted_tiers}
    best_tier_counts: Dict[int, int] = {h: 0 for h in sorted_tiers}
    any_prize_count = 0
    no_prize_count = 0
    total_counted = 0

    tier_set = set(sorted_tiers)
    for state, ways in state_dp.items():
        need_out = drawn_count - state[0]
        if need_out < 0 or need_out > outside:
            continue
        draw_count_for_state = ways * comb(outside, need_out)
        total_counted += draw_count_for_state
        hits_tuple = state[1:]

        # Evento: ao menos uma aposta atinge EXATAMENTE h acertos
        for h in sorted_tiers:
            if h in hits_tuple:
                at_least_one_counts[h] += draw_count_for_state

        # Evento mutuamente exclusivo: melhor faixa de premiação atingida pelo sorteio
        best_prize = max((h for h in hits_tuple if h in tier_set), default=None)
        if best_prize is not None:
            best_tier_counts[best_prize] += draw_count_for_state
            any_prize_count += draw_count_for_state
        else:
            no_prize_count += draw_count_for_state

    if total_counted != total_space:
        raise RuntimeError(
            f"Falha de invariante no DP de átomos de Venn: contado={total_counted} != esperado={total_space}."
        )

    single_bet_counts: Dict[int, int] = {
        h: comb(drawn_count, h) * comb(universe_size - drawn_count, drawn_count - h)
        for h in sorted_tiers
    }
    single_any_count = sum(single_bet_counts.values())

    at_least_one_entries: List[Dict[str, Any]] = []
    best_tier_entries: List[Dict[str, Any]] = []

    for h in sorted_tiers:
        name = MEGA_VIRADA_TIER_NAMES.get(h, f"{h} acertos")
        at_least_one_entries.append(
            _build_probability_entry(
                key=f"hits_{h}",
                label=name,
                tier_hits=h,
                raw_num=at_least_one_counts[h],
                raw_den=total_space,
                naive_sum_num=q * single_bet_counts[h],
                single_bet_raw_num=single_bet_counts[h],
                definition=f"União exata dos sorteios em que ao menos 1 das {q} apostas faz exatamente {h} acertos.",
            )
        )
        best_tier_entries.append(
            _build_probability_entry(
                key=f"best_hits_{h}",
                label=name,
                tier_hits=h,
                raw_num=best_tier_counts[h],
                raw_den=total_space,
                naive_sum_num=q * single_bet_counts[h],
                single_bet_raw_num=single_bet_counts[h],
                definition=f"Sorteios em que a melhor faixa atingida entre as {q} apostas é exatamente {h} acertos (mutuamente exclusivo).",
            )
        )

    any_prize_entry = _build_probability_entry(
        key="any_prize",
        label="Qualquer prêmio (Quadra, Quina ou Sena)" if min_prize_hit == 4 and sorted_tiers == [6, 5, 4] else "Qualquer faixa premiada",
        tier_hits=None,
        raw_num=any_prize_count,
        raw_den=total_space,
        naive_sum_num=q * single_any_count,
        single_bet_raw_num=single_any_count,
        definition=f"União exata dos sorteios em que ao menos 1 das {q} apostas atinge alguma faixa premiada.",
    )
    no_prize_frac = Fraction(no_prize_count, total_space)

    return {
        "total_combinations": str(total_space),
        "total_counted_check": str(total_counted),
        "calculation_method": "exact_venn_atom_dp",
        "is_exact": True,
        "at_least_one_bet_by_tier": at_least_one_entries,
        "best_tier_exclusive": best_tier_entries,
        "any_prize_union": any_prize_entry,
        "no_prize": {
            "raw_numerator": str(no_prize_count),
            "raw_denominator": str(total_space),
            "exact_numerator": str(no_prize_frac.numerator),
            "exact_denominator": str(no_prize_frac.denominator),
            "probability": float(Decimal(no_prize_frac.numerator) / Decimal(no_prize_frac.denominator)),
            "percentage": _format_decimal_pct(no_prize_frac),
        },
        "best_tier_sum_equals_space": (sum(best_tier_counts.values()) + no_prize_count) == total_space,
    }


def _build_overlap_matrix(bets: Sequence[Sequence[int]]) -> Dict[str, Any]:
    bet_sets = [set(b) for b in bets]
    q = len(bet_sets)
    matrix: List[List[int]] = []
    off_diag: List[int] = []
    for i in range(q):
        row: List[int] = []
        for j in range(q):
            overlap = len(bet_sets[i].intersection(bet_sets[j]))
            row.append(overlap)
            if j > i:
                off_diag.append(overlap)
        matrix.append(row)
    return {
        "matrix": matrix,
        "pair_count": len(off_diag),
        "min_overlap": min(off_diag) if off_diag else 0,
        "max_overlap": max(off_diag) if off_diag else 0,
        "avg_overlap": round(sum(off_diag) / len(off_diag), 4) if off_diag else 0.0,
        "disjoint_pairs_count": sum(1 for o in off_diag if o == 0),
        "total_overlapping_positions": sum(off_diag),
    }


def _build_descriptive_distributions(bets: Sequence[Sequence[int]]) -> Dict[str, Any]:
    ranges_3 = [
        {"label": "01–20", "min": 1, "max": 20, "count": 0},
        {"label": "21–40", "min": 21, "max": 40, "count": 0},
        {"label": "41–60", "min": 41, "max": 60, "count": 0},
    ]
    decades_6 = [
        {"label": f"{start:02d}–{start + 9:02d}", "min": start, "max": start + 9, "count": 0}
        for start in range(1, 61, 10)
    ]

    per_bet: List[Dict[str, Any]] = []
    total_even = 0
    total_odd = 0
    sums: List[int] = []

    for idx, bet in enumerate(bets):
        even_cnt = sum(1 for n in bet if n % 2 == 0)
        odd_cnt = len(bet) - even_cnt
        bet_sum = sum(bet)
        total_even += even_cnt
        total_odd += odd_cnt
        sums.append(bet_sum)

        for n in bet:
            for band in ranges_3:
                if band["min"] <= n <= band["max"]:
                    band["count"] += 1
                    break
            for dec in decades_6:
                if dec["min"] <= n <= dec["max"]:
                    dec["count"] += 1
                    break

        per_bet.append(
            {
                "game_index": idx + 1,
                "numbers": list(bet),
                "even_count": even_cnt,
                "odd_count": odd_cnt,
                "sum": bet_sum,
                "min_number": min(bet),
                "max_number": max(bet),
                "amplitude": max(bet) - min(bet),
            }
        )

    return {
        "parity": {
            "total_even": total_even,
            "total_odd": total_odd,
            "ratio_even_pct": round((total_even / MEGA_VIRADA_TOTAL_POSITIONS) * 100.0, 2),
        },
        "sums": {
            "min": min(sums),
            "max": max(sums),
            "avg": round(sum(sums) / len(sums), 2),
            "per_bet": sums,
        },
        "ranges_thirds": [
            {
                "label": r["label"],
                "count": r["count"],
                "pct_of_positions": round((r["count"] / MEGA_VIRADA_TOTAL_POSITIONS) * 100.0, 2),
            }
            for r in ranges_3
        ],
        "ranges_decades": [
            {
                "label": d["label"],
                "count": d["count"],
                "pct_of_positions": round((d["count"] / MEGA_VIRADA_TOTAL_POSITIONS) * 100.0, 2),
            }
            for d in decades_6
        ],
        "per_bet": per_bet,
        "non_predictive_notice": (
            "Paridade, soma e distribuição por faixas têm função exclusivamente descritiva "
            "e NÃO representam vantagem estatística ou capacidade preditiva."
        ),
    }


def _validate_mega_virada_output(result: Dict[str, Any]) -> None:
    """Validação estrita que bloqueia qualquer saída matematicamente inválida."""
    games = result["games"]
    if len(games) != MEGA_VIRADA_GAMES_COUNT:
        raise RuntimeError(
            f"Saída bloqueada: esperado exatamente {MEGA_VIRADA_GAMES_COUNT} jogos, obtido {len(games)}."
        )

    seen_bets: Set[Tuple[int, ...]] = set()
    used_numbers: Set[int] = set()
    for idx, game in enumerate(games):
        if len(game) != MEGA_VIRADA_CHOSEN_COUNT:
            raise RuntimeError(f"Saída bloqueada: jogo #{idx + 1} não possui 6 dezenas.")
        for n in game:
            if isinstance(n, bool) or not isinstance(n, int):
                raise RuntimeError(f"Saída bloqueada: jogo #{idx + 1} contém valor não inteiro.")
            if n < 1 or n > MEGA_VIRADA_UNIVERSE_SIZE:
                raise RuntimeError(f"Saída bloqueada: dezena {n} fora do intervalo [1..60].")
        if len(set(game)) != MEGA_VIRADA_CHOSEN_COUNT:
            raise RuntimeError(f"Saída bloqueada: jogo #{idx + 1} contém dezenas repetidas.")
        if list(game) != sorted(game):
            raise RuntimeError(f"Saída bloqueada: jogo #{idx + 1} não está ordenado.")
        key = tuple(game)
        if key in seen_bets:
            raise RuntimeError("Saída bloqueada: jogos duplicados detectados.")
        seen_bets.add(key)
        used_numbers.update(game)

    audit = result["audit"]
    if audit["duplicate_combinations_count"] != 0:
        raise RuntimeError("Saída bloqueada: contagem de combinações duplicadas diferente de zero.")
    if audit["distinct_numbers_count"] != len(used_numbers):
        raise RuntimeError("Saída bloqueada: distinct_numbers_count diverge das dezenas reais.")
    if sum(item["count"] for item in audit["number_frequency"]) != MEGA_VIRADA_TOTAL_POSITIONS:
        raise RuntimeError("Saída bloqueada: soma das frequências difere de 30 posições totais.")

    matrix = audit["overlap_matrix"]["matrix"]
    if len(matrix) != MEGA_VIRADA_GAMES_COUNT:
        raise RuntimeError("Saída bloqueada: dimensão inválida da matriz de sobreposição.")
    for i in range(MEGA_VIRADA_GAMES_COUNT):
        if len(matrix[i]) != MEGA_VIRADA_GAMES_COUNT or matrix[i][i] != MEGA_VIRADA_CHOSEN_COUNT:
            raise RuntimeError("Saída bloqueada: diagonal da matriz de sobreposição inválida.")
        for j in range(MEGA_VIRADA_GAMES_COUNT):
            expected = len(set(games[i]).intersection(set(games[j])))
            if matrix[i][j] != expected:
                raise RuntimeError("Saída bloqueada: valor inconsistente na matriz de sobreposição.")

    probs = result["probabilities"]
    if probs["total_combinations"] != "50063860":
        raise RuntimeError("Saída bloqueada: C(60, 6) diverge de 50.063.860.")
    if not probs["best_tier_sum_equals_space"]:
        raise RuntimeError("Saída bloqueada: partição mutuamente exclusiva não soma C(60, 6).")
    sena_entry = next(
        (e for e in probs["at_least_one_bet_by_tier"] if e["tier_hits"] == 6),
        None,
    )
    if (
        sena_entry is None
        or sena_entry["raw_numerator"] != "5"
        or sena_entry["exact_numerator"] != "1"
        or sena_entry["exact_denominator"] != "10012772"
    ):
        raise RuntimeError("Saída bloqueada: probabilidade exata da Sena diverge de 5/50.063.860.")


def generate_mega_virada_bundle(
    *,
    seed: Optional[int] = None,
    simple_bet_price_cents: Optional[int] = None,
    price_updated_at: Optional[str] = None,
    price_source: Optional[str] = None,
) -> Dict[str, Any]:
    """Gera exatamente 5 apostas de 6 dezenas (01–60) para a Mega da Virada com auditoria exata.

    Sem filtros heurísticos de composição (não descarta jogos por paridade/soma/faixa) e sem
    qualquer alegação preditiva. Reproduzível quando `seed` é informado explicitamente.
    """
    if seed is not None:
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0 or seed > MEGA_VIRADA_MAX_SEED:
            raise ValueError(f"seed deve ser inteiro entre 0 e {MEGA_VIRADA_MAX_SEED}.")
        effective_seed = seed
        seed_auto_generated = False
    else:
        effective_seed = secrets.randbelow(MEGA_VIRADA_MAX_SEED) + 1
        seed_auto_generated = True

    if simple_bet_price_cents is not None:
        if (
            isinstance(simple_bet_price_cents, bool)
            or not isinstance(simple_bet_price_cents, int)
            or simple_bet_price_cents < 0
        ):
            raise ValueError("simple_bet_price_cents inválido.")

    # Reutiliza o gerador combinatório oficial sem filtros de composição discriminatórios
    gen_res = generate_controlled_bets(
        lottery_code=MEGA_VIRADA_LOTTERY_CODE,
        universe_size=MEGA_VIRADA_UNIVERSE_SIZE,
        drawn_count=MEGA_VIRADA_DRAWN_COUNT,
        chosen_count=MEGA_VIRADA_CHOSEN_COUNT,
        fixed_numbers=(),
        excluded_numbers=(),
        desired_games_count=MEGA_VIRADA_GAMES_COUNT,
        method="combinatorial_search",
        coverage_target_t=3,
        seed=effective_seed,
        simple_bet_price_cents=simple_bet_price_cents,
        price_updated_at=price_updated_at,
        price_source=price_source,
    )

    games: List[List[int]] = [sorted(bet) for bet in gen_res["generated_bets"]]
    if len(games) != MEGA_VIRADA_GAMES_COUNT:
        raise RuntimeError(
            f"O gerador retornou {len(games)} jogos; esperado exatamente {MEGA_VIRADA_GAMES_COUNT}."
        )

    # Análises combinatórias oficiais (conjunto, pares t=2 e ternos t=3)
    bet_set_analysis = analyze_bet_set(
        lottery_code=MEGA_VIRADA_LOTTERY_CODE,
        universe_size=MEGA_VIRADA_UNIVERSE_SIZE,
        drawn_count=MEGA_VIRADA_DRAWN_COUNT,
        chosen_count=MEGA_VIRADA_CHOSEN_COUNT,
        bets=games,
        simple_bet_price_cents=simple_bet_price_cents,
        price_updated_at=price_updated_at,
        price_source=price_source,
        strict_constraints=True,
    )

    pairs_cov = analyze_subset_coverage(
        lottery_code=MEGA_VIRADA_LOTTERY_CODE,
        universe_size=MEGA_VIRADA_UNIVERSE_SIZE,
        drawn_count=MEGA_VIRADA_DRAWN_COUNT,
        chosen_count=MEGA_VIRADA_CHOSEN_COUNT,
        bets=games,
        target_subset_size=2,
    )
    triples_cov = analyze_subset_coverage(
        lottery_code=MEGA_VIRADA_LOTTERY_CODE,
        universe_size=MEGA_VIRADA_UNIVERSE_SIZE,
        drawn_count=MEGA_VIRADA_DRAWN_COUNT,
        chosen_count=MEGA_VIRADA_CHOSEN_COUNT,
        bets=games,
        target_subset_size=3,
    )

    overlap_matrix = _build_overlap_matrix(games)
    descriptive = _build_descriptive_distributions(games)
    probabilities = compute_exact_multi_bet_tier_probabilities(
        universe_size=MEGA_VIRADA_UNIVERSE_SIZE,
        drawn_count=MEGA_VIRADA_DRAWN_COUNT,
        bets=games,
        tier_hits_list=(6, 5, 4),
    )

    max_possible_pairs = MEGA_VIRADA_GAMES_COUNT * comb(MEGA_VIRADA_CHOSEN_COUNT, 2)
    max_possible_triples = MEGA_VIRADA_GAMES_COUNT * comb(MEGA_VIRADA_CHOSEN_COUNT, 3)
    pairs_covered = int(pairs_cov["coverage"]["covered_subsets_count"])
    triples_covered = int(triples_cov["coverage"]["covered_subsets_count"])

    tariff_verified = simple_bet_price_cents is not None
    total_cost_cents = (
        MEGA_VIRADA_GAMES_COUNT * simple_bet_price_cents if tariff_verified else None
    )

    result: Dict[str, Any] = {
        "module": "mega_virada_generator",
        "lottery_code": MEGA_VIRADA_LOTTERY_CODE,
        "configuration": {
            "universe_size": MEGA_VIRADA_UNIVERSE_SIZE,
            "universe_min": 1,
            "universe_max": MEGA_VIRADA_UNIVERSE_SIZE,
            "drawn_count": MEGA_VIRADA_DRAWN_COUNT,
            "chosen_count": MEGA_VIRADA_CHOSEN_COUNT,
            "games_count": MEGA_VIRADA_GAMES_COUNT,
            "total_positions": MEGA_VIRADA_TOTAL_POSITIONS,
            "total_combinations": str(exact_combination_count(MEGA_VIRADA_UNIVERSE_SIZE, MEGA_VIRADA_DRAWN_COUNT)),
        },
        "games": games,
        "probabilities": probabilities,
        "costs": {
            "tariff_status": "verified" if tariff_verified else "unavailable",
            "simple_bet_price_cents": simple_bet_price_cents,
            "unit_bet_cost_cents": str(simple_bet_price_cents) if tariff_verified else None,
            "games_count": MEGA_VIRADA_GAMES_COUNT,
            "total_cost_cents": str(total_cost_cents) if total_cost_cents is not None else None,
            "price_updated_at": price_updated_at if tariff_verified else None,
            "price_source": price_source if tariff_verified else None,
            "tariff_notice": (
                None
                if tariff_verified
                else "Tarifa oficial verificada não disponível no catálogo atual do servidor. O custo total não é estimado com valores fictícios."
            ),
        },
        "audit": {
            "seed": str(effective_seed),
            "seed_auto_generated": seed_auto_generated,
            "generation_method": "combinatorial_search",
            "generation_method_label": gen_res["method_classification"]["label"],
            "engine_version": MEGA_VIRADA_ENGINE_VERSION,
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "distinct_numbers_count": bet_set_analysis["distribution"]["used_numbers_count"],
            "unused_numbers_count": bet_set_analysis["distribution"]["unused_numbers_count"],
            "duplicate_combinations_count": bet_set_analysis["counts"]["repeated_bets_count"],
            "number_frequency": bet_set_analysis["distribution"]["number_frequency"],
            "overlap_matrix": overlap_matrix,
            "coverage": {
                "pairs": {
                    "covered_count": str(pairs_covered),
                    "total_universe_pairs": pairs_cov["coverage"]["total_universe_subsets"],
                    "max_possible_for_5_bets": str(max_possible_pairs),
                    "efficiency_vs_max_pct": round((pairs_covered / max_possible_pairs) * 100.0, 2),
                    "universe_coverage_percentage": pairs_cov["coverage"]["universe_coverage_percentage"],
                    "coverage_fraction": pairs_cov["coverage"]["coverage_fraction"],
                    "repeated_appearances": pairs_cov["redundancy"]["repeated_subset_appearances"],
                    "is_full_coverage_proven": pairs_cov["coverage"]["is_full_coverage_proven"],
                },
                "triples": {
                    "covered_count": str(triples_covered),
                    "total_universe_triples": triples_cov["coverage"]["total_universe_subsets"],
                    "max_possible_for_5_bets": str(max_possible_triples),
                    "efficiency_vs_max_pct": round((triples_covered / max_possible_triples) * 100.0, 2),
                    "universe_coverage_percentage": triples_cov["coverage"]["universe_coverage_percentage"],
                    "coverage_fraction": triples_cov["coverage"]["coverage_fraction"],
                    "repeated_appearances": triples_cov["redundancy"]["repeated_subset_appearances"],
                    "is_full_coverage_proven": triples_cov["coverage"]["is_full_coverage_proven"],
                },
                "coverage_vs_guarantee_notice": pairs_cov["coverage_vs_guarantee_notice"],
            },
            "descriptive_distributions": descriptive,
            "formulas_used": FORMULAS_USED,
            "methodological_limitations": METHODOLOGICAL_LIMITATIONS,
            "axiom_notice": INDEPENDENCE_AXIOM_STATEMENT,
        },
        "execution_source": "python_fastapi_engine",
    }

    _validate_mega_virada_output(result)
    return result
