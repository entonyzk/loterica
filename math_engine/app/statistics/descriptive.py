"""Motor de Estatística Descritiva Histórica LOTUS AI (Etapa 4).

Separa rigorosamente:
  - Estatística descritiva observada em séries históricas oficiais validadas.
  - Comparação com valores teóricos esperados sob sorteios independentes.
  - Proibição explícita de inferências preditivas ou falácia do apostador.

Usa NumPy / Pandas / SciPy quando instalados no container de produção e mantém
fallback matemático exato em stdlib Python 3.11 (sem alterar os resultados).
"""

from __future__ import annotations

from collections import Counter
from itertools import combinations
import math
import statistics
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:  # pragma: no cover - opcional conforme imagem Python
    import numpy as _np  # type: ignore
    import pandas as _pd  # type: ignore
    from scipy import stats as _scipy_stats  # type: ignore

    HAS_SCI_STACK = True
except Exception:  # pragma: no cover
    _np = None
    _pd = None
    _scipy_stats = None
    HAS_SCI_STACK = False

from ..core.axioms import INDEPENDENCE_AXIOM_STATEMENT

DESCRIPTIVE_STATISTICS_DISCLAIMER = (
    "Estatísticas descritivas retratam exclusivamente o comportamento observado nos concursos "
    "históricos analisados. Em sorteios independentes, frequências passadas, atrasos, "
    "somas ou coocorrências não alteram a probabilidade futura de nenhuma dezena."
)

ELIGIBLE_VALIDATION_STATUSES = frozenset({"valid", "warning", "rectified"})


def _chi2_survival_function(x: float, df: int) -> float:
    """Calcula P(X >= x) para X ~ Chi2(df) = Q(df/2, x/2) com alta precisão.

    Usa scipy.stats.chi2.sf quando disponível; caso contrário, implementa a
    função gama incompleta regularizada superior Q(a, z) em stdlib Python.
    """
    if df <= 0:
        raise ValueError("Graus de liberdade (df) devem ser positivos.")
    if x <= 0.0:
        return 1.0
    if HAS_SCI_STACK and _scipy_stats is not None:  # pragma: no cover
        return float(_scipy_stats.chi2.sf(x, df))

    a = df / 2.0
    z = x / 2.0
    log_gamma_a = math.lgamma(a)

    # Série de Taylor para P(a, z) quando z < a + 1; fração contínua de Lentz para Q(a, z) caso contrário.
    if z < a + 1.0:
        ap = a
        term = 1.0 / a
        total = term
        for _ in range(1, 500):
            ap += 1.0
            term *= z / ap
            total += term
            if abs(term) <= abs(total) * 1e-14:
                break
        p_val = total * math.exp(-z + a * math.log(z) - log_gamma_a)
        return max(0.0, min(1.0, 1.0 - p_val))

    # Método de Lentz modificado para fração contínua de Q(a, z)
    tiny = 1e-300
    b = z + 1.0 - a
    c = 1.0 / tiny
    d = 1.0 / b if abs(b) > tiny else 1.0 / tiny
    h = d
    for i in range(1, 500):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < tiny:
            d = tiny
        c = b + an / c
        if abs(c) < tiny:
            c = tiny
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) <= 1e-14:
            break
    q_val = math.exp(-z + a * math.log(z) - log_gamma_a) * h
    return max(0.0, min(1.0, q_val))


def _quantile_linear(sorted_vals: Sequence[float], q: float) -> Optional[float]:
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = (len(sorted_vals) - 1) * q
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def _normalize_contests(
    contests: Sequence[Dict[str, Any]],
    universe_min: int,
    universe_max: int,
    drawn_count: int,
) -> List[Dict[str, Any]]:
    normalized: List[Dict[str, Any]] = []
    seen_numbers_global = set()

    for c in contests:
        c_num = int(c["contest_number"])
        if c_num in seen_numbers_global:
            raise ValueError(f"Concurso duplicado na amostra estatística: #{c_num}.")
        seen_numbers_global.add(c_num)

        v_status = str(c.get("validation_status", "valid")).strip()
        if v_status not in ELIGIBLE_VALIDATION_STATUSES:
            raise ValueError(
                f"Concurso #{c_num} possui estado de validação inelegível para estatísticas: '{v_status}'. "
                f"Estados permitidos: {sorted(ELIGIBLE_VALIDATION_STATUSES)}."
            )

        nums = [int(n) for n in c["numbers"]]
        if len(nums) != drawn_count:
            raise ValueError(
                f"Concurso #{c_num} possui {len(nums)} dezenas (esperado: {drawn_count})."
            )
        if len(set(nums)) != len(nums):
            raise ValueError(f"Concurso #{c_num} contém dezenas repetidas.")
        for n in nums:
            if n < universe_min or n > universe_max:
                raise ValueError(
                    f"Dezena {n} no concurso #{c_num} está fora do universo [{universe_min}..{universe_max}]."
                )

        normalized.append(
            {
                "contest_number": c_num,
                "draw_date": c.get("draw_date"),
                "numbers": sorted(nums),
                "validation_status": v_status,
                "source_name": c.get("source_name"),
            }
        )

    normalized.sort(key=lambda item: item["contest_number"])
    return normalized


def _build_sample_metadata(
    *,
    lottery_code: str,
    period_label: str,
    contests: Sequence[Dict[str, Any]],
    total_available_contests: int,
    missing_contests_count: int,
    dataset_version: Optional[str],
    last_updated_at: Optional[str],
    source_summary: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    count = len(contests)
    first_contest = contests[0]["contest_number"] if count > 0 else None
    last_contest = contests[-1]["contest_number"] if count > 0 else None
    first_draw_date = contests[0].get("draw_date") if count > 0 else None
    last_draw_date = contests[-1].get("draw_date") if count > 0 else None

    status_counts = Counter(str(c.get("validation_status", "valid")) for c in contests)
    excluded_count = int((source_summary or {}).get("excludedCount", 0) or 0)
    is_empty = count == 0
    is_partial = (
        missing_contests_count > 0
        or excluded_count > 0
        or (count > 0 and total_available_contests > count and period_label == "Histórico completo")
        or (0 < count < 10)
    )

    partial_warning: Optional[str] = None
    if is_empty:
        partial_warning = (
            "Amostra vazia: não há concursos oficiais aprovados no recorte selecionado para cálculo estatístico."
        )
    elif missing_contests_count > 0 or excluded_count > 0:
        parts = []
        if missing_contests_count > 0:
            parts.append(f"{missing_contests_count} lacuna(s) de numeração")
        if excluded_count > 0:
            parts.append(f"{excluded_count} registro(s) excluído(s) por validação pendente, divergente ou rejeitada")
        partial_warning = (
            f"Histórico parcial: detectadas {' e '.join(parts)}. "
            "As métricas retratam apenas concursos aprovados (valid/warning/rectified)."
        )
    elif count < 10:
        partial_warning = (
            f"Amostra reduzida ({count} concurso(s)): métricas descritivas e testes de aderência "
            "apresentam alta variabilidade amostral com N pequeno."
        )

    return {
        "lottery_code": lottery_code,
        "period_label": period_label,
        "analyzed_contests_count": count,
        "total_available_contests": total_available_contests,
        "first_contest": first_contest,
        "last_contest": last_contest,
        "first_draw_date": first_draw_date,
        "last_draw_date": last_draw_date,
        "missing_contests_count": missing_contests_count,
        "dataset_version": dataset_version,
        "last_updated_at": last_updated_at,
        "source_summary": source_summary or {},
        "validation_status_summary": dict(status_counts),
        "is_empty_sample": is_empty,
        "is_partial_sample": is_partial,
        "partial_sample_warning": partial_warning,
        "execution_source": "python_fastapi_engine",
        "sci_stack_active": HAS_SCI_STACK,
        "axiom_notice": INDEPENDENCE_AXIOM_STATEMENT,
        "descriptive_disclaimer": DESCRIPTIVE_STATISTICS_DISCLAIMER,
    }


def compute_frequencies_and_chi_square(
    *,
    lottery_code: str,
    universe_min: int,
    universe_max: int,
    drawn_count: int,
    contests: Sequence[Dict[str, Any]],
    period_label: str = "Histórico completo",
    total_available_contests: Optional[int] = None,
    missing_contests_count: int = 0,
    dataset_version: Optional[str] = None,
    last_updated_at: Optional[str] = None,
    source_summary: Optional[Dict[str, Any]] = None,
    sort_by: str = "number_asc",
) -> Dict[str, Any]:
    normalized = _normalize_contests(contests, universe_min, universe_max, drawn_count)
    total_avail = total_available_contests if total_available_contests is not None else len(normalized)
    metadata = _build_sample_metadata(
        lottery_code=lottery_code,
        period_label=period_label,
        contests=normalized,
        total_available_contests=total_avail,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )

    universe_size = universe_max - universe_min + 1
    m_contests = len(normalized)
    if m_contests == 0:
        return {
            "metadata": metadata,
            "items": [],
            "frequency_histogram": [],
            "most_frequent": [],
            "least_frequent": [],
            "chi_square_test": None,
        }

    counts = {n: 0 for n in range(universe_min, universe_max + 1)}
    for c in normalized:
        for n in c["numbers"]:
            counts[n] += 1

    expected_per_number = (m_contests * drawn_count) / universe_size
    p_single_draw = drawn_count / universe_size
    denom_sd = math.sqrt(m_contests * p_single_draw * (1.0 - p_single_draw)) if 0.0 < p_single_draw < 1.0 else 0.0
    total_balls_drawn = m_contests * drawn_count

    items: List[Dict[str, Any]] = []
    chi2_raw = 0.0
    for n in range(universe_min, universe_max + 1):
        obs = counts[n]
        rel_contest = obs / m_contests
        share_draws = obs / total_balls_drawn if total_balls_drawn > 0 else 0.0
        diff = obs - expected_per_number
        z_score = diff / denom_sd if denom_sd > 0 else 0.0
        if expected_per_number > 0:
            chi2_raw += (diff * diff) / expected_per_number
        items.append(
            {
                "number": n,
                "absolute_frequency": obs,
                "relative_frequency_per_contest": rel_contest,
                "percentage_of_contests": rel_contest * 100.0,
                "share_of_drawn_balls": share_draws,
                "expected_frequency": expected_per_number,
                "deviation_from_expected": diff,
                "standardized_residual": z_score,
            }
        )

    if sort_by == "freq_desc":
        sorted_items = sorted(items, key=lambda x: (-x["absolute_frequency"], x["number"]))
    elif sort_by == "freq_asc":
        sorted_items = sorted(items, key=lambda x: (x["absolute_frequency"], x["number"]))
    else:
        sorted_items = items

    freq_hist_counter = Counter(item["absolute_frequency"] for item in items)
    frequency_histogram = [
        {"frequency": k, "numbers_count": freq_hist_counter[k]}
        for k in sorted(freq_hist_counter.keys())
    ]

    ranked_desc = sorted(items, key=lambda x: (-x["absolute_frequency"], x["number"]))
    ranked_asc = sorted(items, key=lambda x: (x["absolute_frequency"], x["number"]))

    # Correção hipergeométrica de população finita para sorteio de m dezenas sem reposição em universo N:
    # Cov(X_i, X_j) = -m*(N-m)/(N^2*(N-1)) => fator de escala (N - 1) / (N - m).
    df = max(1, universe_size - 1)
    finite_correction_factor = (
        (universe_size - 1.0) / (universe_size - drawn_count)
        if universe_size > drawn_count
        else 1.0
    )
    chi2_corrected = chi2_raw * finite_correction_factor
    p_value_corrected = _chi2_survival_function(chi2_corrected, df)
    p_value_uncorrected = _chi2_survival_function(chi2_raw, df)
    cochran_ok = expected_per_number >= 5.0

    chi_square_test = {
        "test_name": "Teste Qui-Quadrado de Aderência à Uniformidade Discreta",
        "null_hypothesis": (
            f"Todas as {universe_size} dezenas possuem igual probabilidade teórica "
            f"p = {drawn_count}/{universe_size} ({p_single_draw * 100:.4f}%) de ocorrer por concurso."
        ),
        "degrees_of_freedom": df,
        "expected_frequency_per_number": expected_per_number,
        "cochran_rule_satisfied": cochran_ok,
        "cochran_note": (
            "Frequência esperada E >= 5 por dezena satisfeita; aproximação assintótica Qui-Quadrado adequada."
            if cochran_ok
            else f"Atenção amostral: E = {expected_per_number:.2f} < 5 por dezena (regra de Cochran recomenda E >= 5 para o teste Qui-Quadrado)."
        ),
        "pearson_chi_square_raw": chi2_raw,
        "p_value_raw": p_value_uncorrected,
        "finite_draw_correction_factor": finite_correction_factor,
        "chi_square_corrected": chi2_corrected,
        "p_value": p_value_corrected,
        "significance_level_alpha": 0.05,
        "rejects_uniformity_at_alpha_05": bool(cochran_ok and p_value_corrected < 0.05),
        "multiple_comparisons_note": (
            f"Ao inspecionar individualmente {universe_size} dezenas, sob H0 espera-se por puro acaso cerca de "
            f"{universe_size * 0.05:.1f} dezenas com |z| > 1,96 (nível marginal 5%). "
            f"Referência conservadora de Bonferroni: alpha_adj = {0.05 / universe_size:.6f}."
        ),
        "limitations": (
            "O teste global avalia apenas desvio agregado da equiprobabilidade na amostra analisada; "
            "não detecta padrões sequenciais específicos e nunca deve ser usado como critério preditivo."
        ),
    }

    return {
        "metadata": metadata,
        "items": sorted_items,
        "frequency_histogram": frequency_histogram,
        "most_frequent": ranked_desc[:10],
        "least_frequent": ranked_asc[:10],
        "chi_square_test": chi_square_test,
    }


def compute_intervals_and_recency(
    *,
    lottery_code: str,
    universe_min: int,
    universe_max: int,
    drawn_count: int,
    contests: Sequence[Dict[str, Any]],
    period_label: str = "Histórico completo",
    total_available_contests: Optional[int] = None,
    missing_contests_count: int = 0,
    dataset_version: Optional[str] = None,
    last_updated_at: Optional[str] = None,
    source_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    normalized = _normalize_contests(contests, universe_min, universe_max, drawn_count)
    total_avail = total_available_contests if total_available_contests is not None else len(normalized)
    metadata = _build_sample_metadata(
        lottery_code=lottery_code,
        period_label=period_label,
        contests=normalized,
        total_available_contests=total_avail,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )

    m_contests = len(normalized)
    if m_contests == 0:
        return {
            "metadata": metadata,
            "items": [],
            "interval_distribution": [],
            "non_predictive_explanation": (
                "O atraso/recência mede quantos concursos decorreram desde a última ocorrência na série. "
                "Por independência dos sorteios, uma dezena atrasada não possui maior probabilidade futura."
            ),
        }

    appearance_indices: Dict[int, List[int]] = {n: [] for n in range(universe_min, universe_max + 1)}
    for idx, c in enumerate(normalized):
        for n in c["numbers"]:
            appearance_indices[n].append(idx)

    items: List[Dict[str, Any]] = []
    all_intervals: List[int] = []

    for n in range(universe_min, universe_max + 1):
        idxs = appearance_indices[n]
        appearances = len(idxs)
        if appearances == 0:
            items.append(
                {
                    "number": n,
                    "appearances_in_period": 0,
                    "never_appeared_in_period": True,
                    "last_contest_number": None,
                    "last_draw_date": None,
                    "contests_since_last_seen": None,
                    "mean_interval": None,
                    "min_interval": None,
                    "max_interval": None,
                    "median_interval": None,
                }
            )
            continue

        last_idx = idxs[-1]
        last_c = normalized[last_idx]
        recency_gap = (m_contests - 1) - last_idx
        gaps = [idxs[i] - idxs[i - 1] for i in range(1, len(idxs))]
        all_intervals.extend(gaps)

        items.append(
            {
                "number": n,
                "appearances_in_period": appearances,
                "never_appeared_in_period": False,
                "last_contest_number": last_c["contest_number"],
                "last_draw_date": last_c.get("draw_date"),
                "contests_since_last_seen": recency_gap,
                "mean_interval": float(statistics.fmean(gaps)) if gaps else None,
                "min_interval": int(min(gaps)) if gaps else None,
                "max_interval": int(max(gaps)) if gaps else None,
                "median_interval": float(statistics.median(gaps)) if gaps else None,
            }
        )

    gap_hist_counter = Counter(all_intervals)
    interval_distribution = [
        {"interval_contests": k, "occurrences": gap_hist_counter[k]}
        for k in sorted(gap_hist_counter.keys())
    ]

    return {
        "metadata": metadata,
        "items": items,
        "interval_distribution": interval_distribution,
        "non_predictive_explanation": (
            "A métrica 'concursos desde a última aparição' descreve apenas a distância temporal observada "
            "até o último sorteio ingerido. Ela não representa 'atraso acumulando chance': a probabilidade "
            "teórica no próximo concurso permanece exatamente idêntica para todas as dezenas."
        ),
    }


def compute_contest_distributions(
    *,
    lottery_code: str,
    universe_min: int,
    universe_max: int,
    drawn_count: int,
    contests: Sequence[Dict[str, Any]],
    period_label: str = "Histórico completo",
    total_available_contests: Optional[int] = None,
    missing_contests_count: int = 0,
    dataset_version: Optional[str] = None,
    last_updated_at: Optional[str] = None,
    source_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    normalized = _normalize_contests(contests, universe_min, universe_max, drawn_count)
    total_avail = total_available_contests if total_available_contests is not None else len(normalized)
    metadata = _build_sample_metadata(
        lottery_code=lottery_code,
        period_label=period_label,
        contests=normalized,
        total_available_contests=total_avail,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )

    m_contests = len(normalized)
    if m_contests == 0:
        return {
            "metadata": metadata,
            "parity_distribution": [],
            "sum_metrics": None,
            "amplitude_metrics": None,
            "bands_distribution": [],
            "consecutives_distribution": [],
            "endings_distribution": [],
            "groups_distribution": [],
        }

    parity_counter: Counter[Tuple[int, int]] = Counter()
    sums: List[int] = []
    amplitudes: List[int] = []
    mins: List[int] = []
    maxs: List[int] = []
    consec_pairs_counter: Counter[int] = Counter()
    max_run_counter: Counter[int] = Counter()
    ending_counter: Counter[int] = Counter()
    midpoint = (universe_min + universe_max) / 2.0
    lower_half_total = 0
    upper_half_total = 0

    # Faixas de décadas de 10 em 10 (ou bloco final)
    bands: List[Tuple[int, int, str]] = []
    start = universe_min
    while start <= universe_max:
        end = min(universe_max, start + 9)
        bands.append((start, end, f"{start:02d}-{end:02d}"))
        start = end + 1
    band_hits: Dict[str, int] = {b[2]: 0 for b in bands}

    for c in normalized:
        nums = c["numbers"]
        evens = sum(1 for n in nums if n % 2 == 0)
        odds = drawn_count - evens
        parity_counter[(evens, odds)] += 1

        s = sum(nums)
        sums.append(s)
        mins.append(nums[0])
        maxs.append(nums[-1])
        amplitudes.append(nums[-1] - nums[0])

        adj_pairs = 0
        current_run = 1
        max_run = 1
        for i in range(1, len(nums)):
            if nums[i] == nums[i - 1] + 1:
                adj_pairs += 1
                current_run += 1
                if current_run > max_run:
                    max_run = current_run
            else:
                current_run = 1
        consec_pairs_counter[adj_pairs] += 1
        max_run_counter[max_run] += 1

        for n in nums:
            ending_counter[n % 10] += 1
            if n <= midpoint:
                lower_half_total += 1
            else:
                upper_half_total += 1
            for b_min, b_max, b_label in bands:
                if b_min <= n <= b_max:
                    band_hits[b_label] += 1
                    break

    sorted_sums = sorted(sums)
    sum_mean = float(statistics.fmean(sums))
    sum_std = float(statistics.pstdev(sums)) if len(sums) > 1 else 0.0
    sum_min = min(sums)
    sum_max = max(sums)

    # Histograma de soma em até 8 faixas
    bins_count = min(8, max(1, len(set(sums))))
    sum_bins: List[Dict[str, Any]] = []
    if sum_max == sum_min or bins_count == 1:
        sum_bins.append({"range_label": f"{sum_min}", "min": sum_min, "max": sum_max, "count": m_contests, "percentage": 100.0})
    else:
        step = max(1, math.ceil((sum_max - sum_min + 1) / bins_count))
        cur = sum_min
        while cur <= sum_max:
            hi = min(sum_max, cur + step - 1)
            cnt = sum(1 for val in sums if cur <= val <= hi)
            sum_bins.append(
                {
                    "range_label": f"{cur}–{hi}",
                    "min": cur,
                    "max": hi,
                    "count": cnt,
                    "percentage": (cnt / m_contests) * 100.0,
                }
            )
            cur = hi + 1

    parity_distribution = [
        {
            "even_count": k[0],
            "odd_count": k[1],
            "label": f"{k[0]}P / {k[1]}I",
            "contests_count": v,
            "percentage": (v / m_contests) * 100.0,
        }
        for k, v in sorted(parity_counter.items(), key=lambda kv: (-kv[1], kv[0][0]))
    ]

    total_balls = m_contests * drawn_count
    universe_size = universe_max - universe_min + 1

    endings_distribution = []
    for digit in range(10):
        obs = ending_counter[digit]
        universe_digits = sum(1 for n in range(universe_min, universe_max + 1) if n % 10 == digit)
        expected_share = universe_digits / universe_size
        endings_distribution.append(
            {
                "ending_digit": digit,
                "count": obs,
                "observed_share": obs / total_balls if total_balls > 0 else 0.0,
                "expected_share": expected_share,
                "percentage": (obs / total_balls) * 100.0 if total_balls > 0 else 0.0,
            }
        )

    bands_distribution = []
    for b_min, b_max, b_label in bands:
        hits = band_hits[b_label]
        band_size = b_max - b_min + 1
        bands_distribution.append(
            {
                "band_label": b_label,
                "range_min": b_min,
                "range_max": b_max,
                "band_size": band_size,
                "total_hits": hits,
                "mean_hits_per_contest": hits / m_contests,
                "expected_hits_per_contest": drawn_count * (band_size / universe_size),
                "share_percentage": (hits / total_balls) * 100.0 if total_balls > 0 else 0.0,
            }
        )

    consecutives_distribution = [
        {
            "adjacent_pairs_count": pairs_cnt,
            "contests_count": cnt,
            "percentage": (cnt / m_contests) * 100.0,
        }
        for pairs_cnt, cnt in sorted(consec_pairs_counter.items())
    ]

    groups_distribution = [
        {
            "group_label": f"Metade Inferior ({universe_min:02d}–{int(math.floor(midpoint)):02d})",
            "total_hits": lower_half_total,
            "mean_per_contest": lower_half_total / m_contests,
            "percentage": (lower_half_total / total_balls) * 100.0 if total_balls > 0 else 0.0,
        },
        {
            "group_label": f"Metade Superior ({int(math.floor(midpoint)) + 1:02d}–{universe_max:02d})",
            "total_hits": upper_half_total,
            "mean_per_contest": upper_half_total / m_contests,
            "percentage": (upper_half_total / total_balls) * 100.0 if total_balls > 0 else 0.0,
        },
    ]

    return {
        "metadata": metadata,
        "parity_distribution": parity_distribution,
        "sum_metrics": {
            "mean": sum_mean,
            "median": float(statistics.median(sorted_sums)),
            "min": sum_min,
            "max": sum_max,
            "std_dev": sum_std,
            "q25": _quantile_linear(sorted_sums, 0.25),
            "q75": _quantile_linear(sorted_sums, 0.75),
            "bins": sum_bins,
        },
        "amplitude_metrics": {
            "min_number_mean": float(statistics.fmean(mins)),
            "max_number_mean": float(statistics.fmean(maxs)),
            "amplitude_mean": float(statistics.fmean(amplitudes)),
            "amplitude_min": min(amplitudes),
            "amplitude_max": max(amplitudes),
        },
        "bands_distribution": bands_distribution,
        "consecutives_distribution": consecutives_distribution,
        "max_consecutive_run_distribution": [
            {"run_length": run_len, "contests_count": cnt, "percentage": (cnt / m_contests) * 100.0}
            for run_len, cnt in sorted(max_run_counter.items())
        ],
        "endings_distribution": endings_distribution,
        "groups_distribution": groups_distribution,
    }


def compute_cooccurrences(
    *,
    lottery_code: str,
    universe_min: int,
    universe_max: int,
    drawn_count: int,
    contests: Sequence[Dict[str, Any]],
    focus_number: Optional[int] = None,
    top_limit: int = 30,
    include_triples: bool = True,
    period_label: str = "Histórico completo",
    total_available_contests: Optional[int] = None,
    missing_contests_count: int = 0,
    dataset_version: Optional[str] = None,
    last_updated_at: Optional[str] = None,
    source_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    normalized = _normalize_contests(contests, universe_min, universe_max, drawn_count)
    total_avail = total_available_contests if total_available_contests is not None else len(normalized)
    metadata = _build_sample_metadata(
        lottery_code=lottery_code,
        period_label=period_label,
        contests=normalized,
        total_available_contests=total_avail,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )

    if focus_number is not None and (focus_number < universe_min or focus_number > universe_max):
        raise ValueError(
            f"focus_number={focus_number} fora do universo [{universe_min}..{universe_max}]."
        )

    m_contests = len(normalized)
    if m_contests == 0:
        return {
            "metadata": metadata,
            "focus_number": focus_number,
            "top_pairs": [],
            "top_triples": [],
            "focus_associations": [],
            "triples_computed": False,
            "computation_notice": None,
        }

    universe_size = universe_max - universe_min + 1
    p_pair = math.comb(drawn_count, 2) / math.comb(universe_size, 2) if drawn_count >= 2 else 0.0
    expected_pair = m_contests * p_pair

    pair_counter: Counter[Tuple[int, int]] = Counter()
    focus_pair_counter: Counter[int] = Counter()
    focus_appearances = 0

    for c in normalized:
        nums = c["numbers"]
        for a, b in combinations(nums, 2):
            pair_counter[(a, b)] += 1
        if focus_number is not None and focus_number in nums:
            focus_appearances += 1
            for n in nums:
                if n != focus_number:
                    focus_pair_counter[n] += 1

    top_pairs = [
        {
            "numbers": [a, b],
            "observed_count": cnt,
            "observed_rate": cnt / m_contests,
            "expected_theoretical_count": expected_pair,
            "expected_theoretical_rate": p_pair,
            "difference_from_expected": cnt - expected_pair,
        }
        for (a, b), cnt in sorted(pair_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:top_limit]
    ]

    focus_associations = []
    if focus_number is not None:
        focus_associations = [
            {
                "partner_number": partner,
                "observed_count": cnt,
                "rate_when_focus_appears": (cnt / focus_appearances) if focus_appearances > 0 else 0.0,
                "rate_over_all_contests": cnt / m_contests,
                "expected_theoretical_count": expected_pair,
            }
            for partner, cnt in sorted(focus_pair_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:top_limit]
        ]

    # Trincas: evita explosão combinatória caso drawn_count seja grande (ex.: Lotomania k=20 -> C(20,3)=1140)
    triples_per_contest = math.comb(drawn_count, 3) if drawn_count >= 3 else 0
    triples_budget_ok = include_triples and drawn_count >= 3 and (m_contests * triples_per_contest) <= 2_500_000
    top_triples: List[Dict[str, Any]] = []
    computation_notice: Optional[str] = None

    if triples_budget_ok:
        p_triple = triples_per_contest / math.comb(universe_size, 3)
        expected_triple = m_contests * p_triple
        triple_counter: Counter[Tuple[int, int, int]] = Counter()
        for c in normalized:
            for tri in combinations(c["numbers"], 3):
                triple_counter[tri] += 1
        top_triples = [
            {
                "numbers": [a, b, d],
                "observed_count": cnt,
                "observed_rate": cnt / m_contests,
                "expected_theoretical_count": expected_triple,
                "expected_theoretical_rate": p_triple,
                "difference_from_expected": cnt - expected_triple,
            }
            for (a, b, d), cnt in sorted(triple_counter.items(), key=lambda kv: (-kv[1], kv[0]))[:top_limit]
        ]
    elif include_triples and drawn_count >= 3:
        computation_notice = (
            "Cálculo exaustivo de trincas limitado para proteger o orçamento computacional da amostra."
        )

    return {
        "metadata": metadata,
        "focus_number": focus_number,
        "focus_appearances": focus_appearances if focus_number is not None else None,
        "top_pairs": top_pairs,
        "top_triples": top_triples,
        "focus_associations": focus_associations,
        "triples_computed": triples_budget_ok,
        "computation_notice": computation_notice,
    }


def compare_historical_periods(
    *,
    lottery_code: str,
    universe_min: int,
    universe_max: int,
    drawn_count: int,
    periods: Sequence[Dict[str, Any]],
    dataset_version: Optional[str] = None,
    last_updated_at: Optional[str] = None,
) -> Dict[str, Any]:
    if len(periods) < 2 or len(periods) > 4:
        raise ValueError("O comparador de períodos exige entre 2 e 4 períodos históricos.")

    summaries: List[Dict[str, Any]] = []
    freq_vectors: List[List[float]] = []

    for period in periods:
        label = str(period["label"]).strip() or "Período"
        freq_res = compute_frequencies_and_chi_square(
            lottery_code=lottery_code,
            universe_min=universe_min,
            universe_max=universe_max,
            drawn_count=drawn_count,
            contests=period["contests"],
            period_label=label,
            dataset_version=dataset_version,
            last_updated_at=last_updated_at,
            sort_by="number_asc",
        )
        dist_res = compute_contest_distributions(
            lottery_code=lottery_code,
            universe_min=universe_min,
            universe_max=universe_max,
            drawn_count=drawn_count,
            contests=period["contests"],
            period_label=label,
            dataset_version=dataset_version,
            last_updated_at=last_updated_at,
        )
        meta = freq_res["metadata"]
        items_sorted = freq_res["items"]
        vec = [float(i["relative_frequency_per_contest"]) for i in items_sorted]
        freq_vectors.append(vec)

        summaries.append(
            {
                "label": label,
                "analyzed_contests_count": meta["analyzed_contests_count"],
                "first_contest": meta["first_contest"],
                "last_contest": meta["last_contest"],
                "is_empty_sample": meta["is_empty_sample"],
                "top_5_numbers": freq_res["most_frequent"][:5],
                "bottom_5_numbers": freq_res["least_frequent"][:5],
                "sum_mean": dist_res["sum_metrics"]["mean"] if dist_res["sum_metrics"] else None,
                "amplitude_mean": (
                    dist_res["amplitude_metrics"]["amplitude_mean"]
                    if dist_res["amplitude_metrics"]
                    else None
                ),
                "chi_square_p_value": (
                    freq_res["chi_square_test"]["p_value"]
                    if freq_res["chi_square_test"]
                    else None
                ),
            }
        )

    counts = [s["analyzed_contests_count"] for s in summaries]
    non_zero_counts = [c for c in counts if c > 0]
    heterogeneous_sizes = len(set(counts)) > 1
    size_warning: Optional[str] = None
    if len(non_zero_counts) < len(counts):
        size_warning = "Um ou mais períodos selecionados não possuem concursos ingeridos."
    elif heterogeneous_sizes:
        size_warning = (
            f"Atenção metodológica: os períodos possuem tamanhos amostrais heterogêneos ({counts}). "
            "Períodos menores apresentam maior variância nas taxas relativas."
        )

    # Deltas entre o Período 1 (referência) e cada período subsequente
    baseline = summaries[0]
    deltas_vs_baseline: List[Dict[str, Any]] = []
    universe_numbers = list(range(universe_min, universe_max + 1))

    for idx in range(1, len(summaries)):
        comp = summaries[idx]
        if baseline["analyzed_contests_count"] == 0 or comp["analyzed_contests_count"] == 0:
            deltas_vs_baseline.append(
                {
                    "period_label": comp["label"],
                    "baseline_label": baseline["label"],
                    "comparable": False,
                    "biggest_relative_increases": [],
                    "biggest_relative_decreases": [],
                }
            )
            continue

        diffs = [
            {
                "number": universe_numbers[i],
                "baseline_rate": freq_vectors[0][i],
                "period_rate": freq_vectors[idx][i],
                "rate_delta": freq_vectors[idx][i] - freq_vectors[0][i],
            }
            for i in range(len(universe_numbers))
        ]
        increases = sorted(diffs, key=lambda d: (-d["rate_delta"], d["number"]))[:5]
        decreases = sorted(diffs, key=lambda d: (d["rate_delta"], d["number"]))[:5]
        deltas_vs_baseline.append(
            {
                "period_label": comp["label"],
                "baseline_label": baseline["label"],
                "comparable": True,
                "biggest_relative_increases": increases,
                "biggest_relative_decreases": decreases,
            }
        )

    return {
        "lottery_code": lottery_code,
        "periods": summaries,
        "deltas_vs_baseline": deltas_vs_baseline,
        "heterogeneous_sizes": heterogeneous_sizes,
        "sample_size_warning": size_warning,
        "execution_source": "python_fastapi_engine",
        "axiom_notice": INDEPENDENCE_AXIOM_STATEMENT,
        "descriptive_disclaimer": DESCRIPTIVE_STATISTICS_DISCLAIMER,
    }


def compute_statistics_overview(
    *,
    lottery_code: str,
    universe_min: int,
    universe_max: int,
    drawn_count: int,
    contests: Sequence[Dict[str, Any]],
    period_label: str = "Histórico completo",
    total_available_contests: Optional[int] = None,
    missing_contests_count: int = 0,
    dataset_version: Optional[str] = None,
    last_updated_at: Optional[str] = None,
    source_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    freq = compute_frequencies_and_chi_square(
        lottery_code=lottery_code,
        universe_min=universe_min,
        universe_max=universe_max,
        drawn_count=drawn_count,
        contests=contests,
        period_label=period_label,
        total_available_contests=total_available_contests,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )
    intervals = compute_intervals_and_recency(
        lottery_code=lottery_code,
        universe_min=universe_min,
        universe_max=universe_max,
        drawn_count=drawn_count,
        contests=contests,
        period_label=period_label,
        total_available_contests=total_available_contests,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )
    distributions = compute_contest_distributions(
        lottery_code=lottery_code,
        universe_min=universe_min,
        universe_max=universe_max,
        drawn_count=drawn_count,
        contests=contests,
        period_label=period_label,
        total_available_contests=total_available_contests,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )
    cooccurrences = compute_cooccurrences(
        lottery_code=lottery_code,
        universe_min=universe_min,
        universe_max=universe_max,
        drawn_count=drawn_count,
        contests=contests,
        top_limit=20,
        include_triples=True,
        period_label=period_label,
        total_available_contests=total_available_contests,
        missing_contests_count=missing_contests_count,
        dataset_version=dataset_version,
        last_updated_at=last_updated_at,
        source_summary=source_summary,
    )
    return {
        "metadata": freq["metadata"],
        "frequencies": {
            "items": freq["items"],
            "frequency_histogram": freq["frequency_histogram"],
            "most_frequent": freq["most_frequent"],
            "least_frequent": freq["least_frequent"],
            "chi_square_test": freq["chi_square_test"],
        },
        "intervals": {
            "items": intervals["items"],
            "interval_distribution": intervals["interval_distribution"],
            "non_predictive_explanation": intervals["non_predictive_explanation"],
        },
        "distributions": {
            "parity_distribution": distributions["parity_distribution"],
            "sum_metrics": distributions["sum_metrics"],
            "amplitude_metrics": distributions["amplitude_metrics"],
            "bands_distribution": distributions["bands_distribution"],
            "consecutives_distribution": distributions["consecutives_distribution"],
            "max_consecutive_run_distribution": distributions.get("max_consecutive_run_distribution", []),
            "endings_distribution": distributions["endings_distribution"],
            "groups_distribution": distributions["groups_distribution"],
        },
        "cooccurrences": {
            "top_pairs": cooccurrences["top_pairs"],
            "top_triples": cooccurrences["top_triples"],
            "triples_computed": cooccurrences["triples_computed"],
            "computation_notice": cooccurrences["computation_notice"],
        },
    }
