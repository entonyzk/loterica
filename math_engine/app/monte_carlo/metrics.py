"""Métricas estatísticas, comparação teórica exata e intervalos de confiança binomiais."""

from __future__ import annotations

from decimal import Decimal
from fractions import Fraction
import math
from typing import Any, Dict, List, Optional, Sequence

from ..core.axioms import hypergeometric_hit_detail
from ..models.registry import REGISTERED_LOTTERY_SPECS
from .schemas import BinomialConfidenceInterval


def _erfc_approx_inv_seed(p: float) -> float:
    """Aproximação racional de Acklam para Φ^{-1}(p) com 0 < p < 1."""
    if not (0.0 < p < 1.0):
        raise ValueError("p deve estar estritamente no intervalo (0, 1).")

    a = (
        -3.969683028665376e01,
        2.209460984245205e02,
        -2.759285104469687e02,
        1.383577518672690e02,
        -3.066479806614716e01,
        2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01,
        1.615858368580409e02,
        -1.556989798598866e02,
        6.680131188771972e01,
        -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e00,
        -2.549732539343734e00,
        4.374664141464968e00,
        2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e00,
        3.754408661907416e00,
    )

    p_low = 0.02425
    p_high = 1.0 - p_low

    if p < p_low:
        q = math.sqrt(-2.0 * math.log(p))
        num = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
        den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
        return num / den
    if p <= p_high:
        q = p - 0.5
        r = q * q
        num = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
        den = (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
        return num / den

    q = math.sqrt(-2.0 * math.log(1.0 - p))
    num = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
    den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
    return num / den


def normal_quantile(p: float) -> float:
    """Calcula Φ^{-1}(p) com refinamento de Newton até precisão de máquina."""
    x = _erfc_approx_inv_seed(p)
    inv_sqrt_2pi = 1.0 / math.sqrt(2.0 * math.pi)
    sqrt_2 = math.sqrt(2.0)
    for _ in range(3):
        cdf = 0.5 * math.erfc(-x / sqrt_2)
        pdf = inv_sqrt_2pi * math.exp(-0.5 * x * x)
        if pdf > 0.0:
            x -= (cdf - p) / pdf
    return x


def _betacf(a: float, b: float, x: float) -> float:
    """Fração contínua de Lentz modificada para função beta incompleta regularizada."""
    max_iter = 250
    eps = 3.0e-14
    fpmin = 1.0e-300

    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d

    for m in range(1, max_iter + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c

        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break

    return h


def regularized_incomplete_beta(x: float, a: float, b: float) -> float:
    """Calcula I_x(a, b) = B(x; a, b) / B(a, b) para 0 <= x <= 1 e a, b > 0."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    if a <= 0.0 or b <= 0.0:
        raise ValueError("Parâmetros a e b da função beta devem ser positivos.")

    log_bt = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log(1.0 - x)
    )
    bt = math.exp(log_bt)

    if x < (a + 1.0) / (a + b + 2.0):
        return max(0.0, min(1.0, bt * _betacf(a, b, x) / a))
    return max(0.0, min(1.0, 1.0 - bt * _betacf(b, a, 1.0 - x) / b))


def _beta_quantile(prob: float, a: float, b: float) -> float:
    """Inverte I_x(a, b) = prob via bissecção garantidamente convergente em [0, 1]."""
    if prob <= 0.0:
        return 0.0
    if prob >= 1.0:
        return 1.0
    lo = 0.0
    hi = 1.0
    for _ in range(70):
        mid = 0.5 * (lo + hi)
        if mid == lo or mid == hi:
            break
        val = regularized_incomplete_beta(mid, a, b)
        if val < prob:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def wilson_score_interval(
    successes: int,
    trials: int,
    confidence_level: float = 0.95,
) -> tuple[float, float]:
    """Intervalo de Wilson para proporção binomial (não gera limites negativos ou > 1)."""
    if trials < 1:
        raise ValueError("trials deve ser >= 1.")
    if successes < 0 or successes > trials:
        raise ValueError("successes deve estar em [0, trials].")

    alpha = 1.0 - confidence_level
    z = normal_quantile(1.0 - alpha / 2.0)
    z2 = z * z
    p_hat = successes / trials
    denom = 1.0 + z2 / trials
    center = (p_hat + z2 / (2.0 * trials)) / denom
    half_width = (z * math.sqrt((p_hat * (1.0 - p_hat) / trials) + (z2 / (4.0 * trials * trials)))) / denom
    return max(0.0, center - half_width), min(1.0, center + half_width)


def clopper_pearson_interval(
    successes: int,
    trials: int,
    confidence_level: float = 0.95,
) -> tuple[float, float]:
    """Intervalo binomial exato de Clopper-Pearson (ideal para eventos raros ou x pequeno)."""
    if trials < 1:
        raise ValueError("trials deve ser >= 1.")
    if successes < 0 or successes > trials:
        raise ValueError("successes deve estar em [0, trials].")

    alpha = 1.0 - confidence_level
    half_alpha = alpha / 2.0

    if successes == 0:
        lower = 0.0
    elif successes == trials:
        lower = half_alpha ** (1.0 / trials)
    else:
        lower = _beta_quantile(half_alpha, float(successes), float(trials - successes + 1))

    if successes == trials:
        upper = 1.0
    elif successes == 0:
        upper = 1.0 - half_alpha ** (1.0 / trials)
    else:
        upper = _beta_quantile(1.0 - half_alpha, float(successes + 1), float(trials - successes))

    return max(0.0, lower), min(1.0, upper)


def compute_binomial_ci(
    *,
    successes: int,
    trials: int,
    theoretical_probability: Optional[float],
    confidence_level: float = 0.95,
) -> BinomialConfidenceInterval:
    """Calcula Wilson e Clopper-Pearson, verificando validade da aproximação normal."""
    w_lo, w_hi = wilson_score_interval(successes, trials, confidence_level)
    cp_lo, cp_hi = clopper_pearson_interval(successes, trials, confidence_level)

    empirical_valid = successes >= 5 and (trials - successes) >= 5
    if theoretical_probability is not None:
        theo_valid = (trials * theoretical_probability >= 5.0) and (
            trials * (1.0 - theoretical_probability) >= 5.0
        )
        normal_valid = empirical_valid and theo_valid
    else:
        normal_valid = empirical_valid

    if normal_valid:
        recommended_method = "wilson"
        rec_lo, rec_hi = w_lo, w_hi
        rule_msg = "Condições np >= 5 e n(1-p) >= 5 (e x >= 5, n-x >= 5) satisfeitas; intervalo de Wilson recomendado."
    else:
        recommended_method = "clopper_pearson"
        rec_lo, rec_hi = cp_lo, cp_hi
        rule_msg = (
            "Evento raro ou baixa contagem esperada (np < 5 ou x < 5): aproximação normal inadequada; "
            "utilizando intervalo binomial exato de Clopper-Pearson."
        )

    return BinomialConfidenceInterval(
        confidence_level=confidence_level,
        recommended_method=recommended_method,
        normal_approximation_valid=normal_valid,
        normal_approximation_rule=rule_msg,
        wilson_lower=w_lo,
        wilson_upper=w_hi,
        clopper_pearson_lower=cp_lo,
        clopper_pearson_upper=cp_hi,
        recommended_lower=rec_lo,
        recommended_upper=rec_hi,
    )


def _quantile_from_histogram(counts_by_value: Sequence[int], total_count: int, q: float) -> float:
    """Calcula quantil linear exato (tipo 7) a partir de um histograma inteiro compacto."""
    if total_count <= 0:
        raise ValueError("total_count deve ser > 0.")
    pos = (total_count - 1) * q
    lo_idx = int(math.floor(pos))
    hi_idx = int(math.ceil(pos))
    frac = pos - lo_idx

    lo_val = None
    hi_val = None
    cumulative = 0
    for val, cnt in enumerate(counts_by_value):
        if cnt <= 0:
            continue
        next_cum = cumulative + cnt
        if lo_val is None and lo_idx < next_cum:
            lo_val = val
        if hi_val is None and hi_idx < next_cum:
            hi_val = val
            break
        cumulative = next_cum

    if lo_val is None or hi_val is None:
        raise RuntimeError("Falha ao localizar quantil no histograma.")
    if lo_val == hi_val:
        return float(lo_val)
    return float(lo_val * (1.0 - frac) + hi_val * frac)


def summarize_integer_histogram(
    counts_by_value: Sequence[int],
    total_count: int,
    *,
    theoretical_mean: Optional[float] = None,
    theoretical_std_dev: Optional[float] = None,
) -> Dict[str, Any]:
    """Calcula média, mediana, desvio padrão, min, max e percentis exatos sem guardar amostras."""
    if total_count < 1:
        raise ValueError("total_count deve ser >= 1.")

    total_sum = 0
    total_sq = 0
    min_val: Optional[int] = None
    max_val: Optional[int] = None

    for val, cnt in enumerate(counts_by_value):
        if cnt <= 0:
            continue
        if min_val is None:
            min_val = val
        max_val = val
        total_sum += val * cnt
        total_sq += (val * val) * cnt

    mean = total_sum / total_count
    pop_var = max(0.0, (total_sq / total_count) - (mean * mean))
    pop_std = math.sqrt(pop_var)
    if total_count > 1:
        sample_var = max(0.0, (total_sq - (total_sum * total_sum) / total_count) / (total_count - 1))
        sample_std = math.sqrt(sample_var)
    else:
        sample_std = 0.0

    p5 = _quantile_from_histogram(counts_by_value, total_count, 0.05)
    p25 = _quantile_from_histogram(counts_by_value, total_count, 0.25)
    median = _quantile_from_histogram(counts_by_value, total_count, 0.50)
    p75 = _quantile_from_histogram(counts_by_value, total_count, 0.75)
    p95 = _quantile_from_histogram(counts_by_value, total_count, 0.95)

    out: Dict[str, Any] = {
        "count": total_count,
        "mean": mean,
        "median": median,
        "std_dev": sample_std,
        "population_std_dev": pop_std,
        "standard_error_of_mean": sample_std / math.sqrt(total_count),
        "min": min_val,
        "max": max_val,
        "percentiles": {
            "p5": p5,
            "p25": p25,
            "p50": median,
            "p75": p75,
            "p95": p95,
        },
    }
    if theoretical_mean is not None:
        out["theoretical_mean"] = theoretical_mean
        out["mean_absolute_difference"] = mean - theoretical_mean
    if theoretical_std_dev is not None:
        out["theoretical_std_dev"] = theoretical_std_dev
    return out


def compute_theoretical_sum_moments(universe_size: int, drawn_count: int) -> tuple[float, float]:
    """Média e desvio padrão teóricos exatos da soma de s dezenas distintas em [1..N]."""
    mean = drawn_count * (universe_size + 1) / 2.0
    if universe_size <= 1:
        return mean, 0.0
    variance = drawn_count * ((universe_size * universe_size - 1) / 12.0) * (
        (universe_size - drawn_count) / (universe_size - 1)
    )
    return mean, math.sqrt(max(0.0, variance))


def compute_theoretical_hit_moments(
    universe_size: int,
    drawn_count: int,
    chosen_count: int,
) -> tuple[float, float]:
    """Média e desvio padrão teóricos exatos de X ~ Hipergeométrica(N, s, k)."""
    p = drawn_count / universe_size
    mean = chosen_count * p
    if universe_size <= 1:
        return mean, 0.0
    variance = chosen_count * p * (1.0 - p) * ((universe_size - chosen_count) / (universe_size - 1))
    return mean, math.sqrt(max(0.0, variance))


def build_number_frequencies(
    *,
    number_counts: Sequence[int],
    universe_size: int,
    drawn_count: int,
    num_simulations: int,
    confidence_level: float,
) -> List[Dict[str, Any]]:
    """Constrói estatísticas de frequência observada vs probabilidade marginal teórica s/N."""
    theo_frac = Fraction(drawn_count, universe_size)
    theo_prob = float(Decimal(theo_frac.numerator) / Decimal(theo_frac.denominator))
    theo_se = math.sqrt(theo_prob * (1.0 - theo_prob) / num_simulations)

    items: List[Dict[str, Any]] = []
    for num in range(1, universe_size + 1):
        cnt = int(number_counts[num])
        sim_freq = cnt / num_simulations
        abs_diff = sim_freq - theo_prob
        rel_diff_pct = ((abs_diff / theo_prob) * 100.0) if theo_prob > 0.0 else None
        ci = compute_binomial_ci(
            successes=cnt,
            trials=num_simulations,
            theoretical_probability=theo_prob,
            confidence_level=confidence_level,
        )
        items.append(
            {
                "number": num,
                "simulated_count": cnt,
                "simulated_frequency": sim_freq,
                "simulated_percentage": sim_freq * 100.0,
                "expected_count": num_simulations * theo_prob,
                "theoretical_probability": theo_prob,
                "theoretical_percentage": theo_prob * 100.0,
                "absolute_difference": abs_diff,
                "relative_difference_pct": rel_diff_pct,
                "theoretical_standard_error": theo_se,
                "empirical_standard_error": math.sqrt(sim_freq * (1.0 - sim_freq) / num_simulations),
                "confidence_interval": ci.to_dict(),
            }
        )
    return items


def build_positional_frequencies(
    *,
    positional_counts: Sequence[Sequence[int]],
    universe_size: int,
    drawn_count: int,
    num_simulations: int,
) -> List[Dict[str, Any]]:
    """Constrói distribuição por posição (apenas quando consider_order=True)."""
    theo_prob = 1.0 / universe_size
    theo_se = math.sqrt(theo_prob * (1.0 - theo_prob) / num_simulations)
    positions_out: List[Dict[str, Any]] = []
    for pos_idx in range(drawn_count):
        counts = positional_counts[pos_idx]
        entries = []
        for num in range(1, universe_size + 1):
            cnt = int(counts[num])
            sim_freq = cnt / num_simulations
            entries.append(
                {
                    "number": num,
                    "simulated_count": cnt,
                    "simulated_frequency": sim_freq,
                    "theoretical_probability": theo_prob,
                    "absolute_difference": sim_freq - theo_prob,
                    "theoretical_standard_error": theo_se,
                }
            )
        positions_out.append(
            {
                "position": pos_idx + 1,
                "entries": entries,
            }
        )
    return positions_out


def build_parity_distribution(
    *,
    even_counts: Sequence[int],
    universe_size: int,
    drawn_count: int,
    num_simulations: int,
    confidence_level: float,
) -> List[Dict[str, Any]]:
    """Compara quantidade simulada de pares/ímpares com a distribuição hipergeométrica exata."""
    n_even = universe_size // 2
    n_odd = universe_size - n_even
    total_space = math.comb(universe_size, drawn_count)

    rows: List[Dict[str, Any]] = []
    for e in range(0, drawn_count + 1):
        o = drawn_count - e
        cnt = int(even_counts[e])
        sim_freq = cnt / num_simulations
        if e <= n_even and o <= n_odd:
            fav = math.comb(n_even, e) * math.comb(n_odd, o)
            theo_frac = Fraction(fav, total_space)
            theo_prob = float(Decimal(theo_frac.numerator) / Decimal(theo_frac.denominator))
            is_impossible = False
        else:
            theo_prob = 0.0
            is_impossible = True

        abs_diff = sim_freq - theo_prob
        rel_diff_pct = ((abs_diff / theo_prob) * 100.0) if theo_prob > 0.0 else None
        ci = compute_binomial_ci(
            successes=cnt,
            trials=num_simulations,
            theoretical_probability=theo_prob if not is_impossible else None,
            confidence_level=confidence_level,
        )
        rows.append(
            {
                "even_count": e,
                "odd_count": o,
                "is_impossible": is_impossible,
                "simulated_count": cnt,
                "simulated_frequency": sim_freq,
                "simulated_percentage": sim_freq * 100.0,
                "theoretical_probability": theo_prob,
                "theoretical_percentage": theo_prob * 100.0,
                "absolute_difference": abs_diff,
                "relative_difference_pct": rel_diff_pct,
                "theoretical_standard_error": math.sqrt(theo_prob * (1.0 - theo_prob) / num_simulations),
                "empirical_standard_error": math.sqrt(sim_freq * (1.0 - sim_freq) / num_simulations),
                "confidence_interval": ci.to_dict(),
            }
        )
    return rows


def build_hit_distribution_and_comparison(
    *,
    lottery_code: str,
    universe_size: int,
    drawn_count: int,
    chosen_count: int,
    hit_counts: Sequence[int],
    num_simulations: int,
    confidence_level: float,
) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Compara a distribuição simulada de acertos com P(X=r) exata de axioms.py."""
    spec = REGISTERED_LOTTERY_SPECS.get(lottery_code)
    official_prize_hits = spec.official_prize_hits if spec else None
    is_simple_bet = chosen_count == drawn_count

    max_hits = min(drawn_count, chosen_count)
    rows: List[Dict[str, Any]] = []
    l1_error = 0.0
    max_abs_diff = 0.0
    chi_square_stat = 0.0
    valid_chi_bins = 0
    cochran_ok = True

    for r in range(0, max_hits + 1):
        detail = hypergeometric_hit_detail(universe_size, drawn_count, chosen_count, r)
        theo_prob = float(detail["probability"])
        is_impossible = bool(detail["is_impossible"])
        cnt = int(hit_counts[r])
        sim_freq = cnt / num_simulations
        abs_diff = sim_freq - theo_prob
        rel_diff_pct = ((abs_diff / theo_prob) * 100.0) if theo_prob > 0.0 else None
        theo_se = math.sqrt(theo_prob * (1.0 - theo_prob) / num_simulations)
        emp_se = math.sqrt(sim_freq * (1.0 - sim_freq) / num_simulations)

        l1_error += abs(abs_diff)
        if abs(abs_diff) > max_abs_diff:
            max_abs_diff = abs(abs_diff)

        expected_count = num_simulations * theo_prob
        if not is_impossible and theo_prob > 0.0:
            valid_chi_bins += 1
            if expected_count < 5.0:
                cochran_ok = False
            if expected_count > 0.0:
                chi_square_stat += ((cnt - expected_count) ** 2) / expected_count

        ci = compute_binomial_ci(
            successes=cnt,
            trials=num_simulations,
            theoretical_probability=theo_prob if not is_impossible else None,
            confidence_level=confidence_level,
        )

        is_prize_hit_count = bool(official_prize_hits is not None and r in official_prize_hits)
        rows.append(
            {
                "hits": r,
                "is_impossible": is_impossible,
                "simulated_count": cnt,
                "simulated_frequency": sim_freq,
                "simulated_percentage": sim_freq * 100.0,
                "expected_count": expected_count,
                "theoretical_probability": theo_prob,
                "theoretical_percentage": theo_prob * 100.0,
                "theoretical_exact_fraction": f"{detail['exact_numerator']} / {detail['exact_denominator']}",
                "theoretical_scientific_notation": detail["scientific_notation"],
                "absolute_difference": abs_diff,
                "relative_difference_pct": rel_diff_pct,
                "theoretical_standard_error": theo_se,
                "empirical_standard_error": emp_se,
                "confidence_interval": ci.to_dict(),
                "is_official_prize_hit_count_for_simple_bet": is_prize_hit_count if is_simple_bet else None,
            }
        )

    hit_dist_clarification = (
        "Os valores acima medem exatamente quantas dezenas do sorteio coincidiram com a aposta analisada (X = r acertos). "
        + (
            "Para aposta simples, r corresponde diretamente às faixas de acerto da modalidade."
            if is_simple_bet
            else "Para aposta múltipla (k > s), r representa acertos no volante como um todo, "
                 "o que gera múltiplas apostas simples embutidas e não deve ser confundido com 1:1 de prêmio."
        )
    )

    comparison_summary = {
        "chosen_count": chosen_count,
        "drawn_count": drawn_count,
        "universe_size": universe_size,
        "total_variation_distance": 0.5 * l1_error,
        "l1_error": l1_error,
        "max_absolute_difference": max_abs_diff,
        "chi_square_goodness_of_fit": chi_square_stat if valid_chi_bins > 1 else None,
        "chi_square_degrees_of_freedom": max(0, valid_chi_bins - 1) if valid_chi_bins > 1 else None,
        "cochran_rule_satisfied": cochran_ok if valid_chi_bins > 1 else False,
        "hit_vs_prize_clarification": hit_dist_clarification,
    }
    return rows, comparison_summary
