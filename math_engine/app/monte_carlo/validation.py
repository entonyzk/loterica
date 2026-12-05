"""Validação estrita de entrada e consulta à fonte única de regras das modalidades."""

from __future__ import annotations

import secrets
from typing import Iterable, List, Optional, Sequence, Tuple

from ..models.registry import (
    REGISTERED_LOTTERY_SPECS,
    RegisteredLotterySpec,
    UnregisteredLotteryError,
)
from .schemas import GameConfigurationSpec, MonteCarloSimulationConfig

# Limites operacionais de segurança contra abuso de CPU/memória
MIN_SIMULATIONS = 1
MAX_SIMULATIONS = 5_000_000
DEFAULT_BATCH_SIZE = 25_000
MAX_BATCH_SIZE = 250_000
MAX_SEED_VALUE = (1 << 63) - 1
DEFAULT_CONFIDENCE_LEVEL = 0.95
ALLOWED_CONFIDENCE_LEVELS = (0.90, 0.95, 0.99)
DEFAULT_OBSERVATION_MILESTONES = (1_000, 5_000, 10_000, 50_000, 100_000, 500_000, 1_000_000, 5_000_000)


def _require_strict_int(value: object, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{field_name} deve ser um número inteiro válido.")
    return value


def get_supported_monte_carlo_spec(lottery_code: str) -> RegisteredLotterySpec:
    """Obtém a especificação oficial da modalidade diretamente do registro central."""
    if not isinstance(lottery_code, str) or not lottery_code.strip():
        raise ValueError("lottery_code deve ser uma string não vazia.")

    normalized_code = lottery_code.strip().lower()
    spec = REGISTERED_LOTTERY_SPECS.get(normalized_code)
    if spec is None:
        raise UnregisteredLotteryError(
            f"Modalidade '{lottery_code}' não está cadastrada no registro oficial do LOTUS AI."
        )

    if not spec.implemented:
        raise NotImplementedError(
            f"Modalidade '{normalized_code}' ainda não possui regras oficiais verificadas habilitadas para Monte Carlo."
        )

    if spec.universe_size is None or spec.drawn_count is None:
        raise ValueError(f"Especificação oficial incompleta para '{normalized_code}'.")

    return spec


def validate_reference_bet(
    reference_bet: Sequence[int],
    *,
    spec: RegisteredLotterySpec,
    expected_chosen_count: Optional[int] = None,
) -> Tuple[int, ...]:
    """Valida uma aposta de referência contra o universo e limites oficiais da modalidade."""
    if isinstance(reference_bet, (str, bytes)) or not isinstance(reference_bet, Sequence):
        raise ValueError("reference_bet deve ser uma sequência de inteiros.")

    if len(reference_bet) == 0:
        raise ValueError("reference_bet não pode ser vazia.")

    min_choose = spec.min_numbers_to_choose or spec.drawn_count or 1
    max_choose = spec.max_numbers_to_choose or spec.universe_size or 1
    universe_size = spec.universe_size or 1

    validated: List[int] = []
    seen = set()
    for item in reference_bet:
        num = _require_strict_int(item, "dezena em reference_bet")
        if num < 1 or num > universe_size:
            raise ValueError(
                f"Dezena {num} em reference_bet está fora do universo oficial [1..{universe_size}] de '{spec.code}'."
            )
        if num in seen:
            raise ValueError(f"reference_bet contém dezena repetida: {num}.")
        seen.add(num)
        validated.append(num)

    if len(validated) < min_choose or len(validated) > max_choose:
        raise ValueError(
            f"Quantidade de dezenas ({len(validated)}) em reference_bet fora dos limites oficiais "
            f"[{min_choose}..{max_choose}] de '{spec.code}'."
        )

    if expected_chosen_count is not None and len(validated) != expected_chosen_count:
        raise ValueError(
            f"chosen_count={expected_chosen_count} diverge do tamanho de reference_bet ({len(validated)})."
        )

    validated.sort()
    return tuple(validated)


def build_observation_points(
    num_simulations: int,
    custom_points: Optional[Iterable[int]] = None,
) -> Tuple[int, ...]:
    """Ajusta os pontos de observação de convergência ao total solicitado."""
    if custom_points is not None:
        cleaned = set()
        for raw in custom_points:
            pt = _require_strict_int(raw, "observation_point")
            if pt < 1 or pt > num_simulations:
                raise ValueError(
                    f"Ponto de observação {pt} deve estar entre 1 e num_simulations ({num_simulations})."
                )
            cleaned.add(pt)
        cleaned.add(num_simulations)
        return tuple(sorted(cleaned))

    points = [m for m in DEFAULT_OBSERVATION_MILESTONES if m <= num_simulations]
    if not points and num_simulations >= 10:
        # Escala proporcional para simulações pequenas (< 1.000)
        candidates = {
            max(1, num_simulations // 10),
            max(1, num_simulations // 4),
            max(1, num_simulations // 2),
            max(1, (3 * num_simulations) // 4),
            num_simulations,
        }
        points = sorted(candidates)
    elif num_simulations not in points:
        points.append(num_simulations)

    return tuple(sorted(set(points)))


def validate_simulation_config(
    *,
    lottery_code: str,
    num_simulations: int,
    batch_size: Optional[int] = None,
    seed: Optional[int] = None,
    drawn_count: Optional[int] = None,
    chosen_count: Optional[int] = None,
    reference_bet: Optional[Sequence[int]] = None,
    consider_order: bool = False,
    confidence_level: float = DEFAULT_CONFIDENCE_LEVEL,
    observation_points: Optional[Iterable[int]] = None,
) -> MonteCarloSimulationConfig:
    """Valida todos os parâmetros de entrada do motor Monte Carlo."""
    spec = get_supported_monte_carlo_spec(lottery_code)
    universe_size = int(spec.universe_size)  # type: ignore[arg-type]
    official_drawn = int(spec.drawn_count)  # type: ignore[arg-type]

    if drawn_count is not None:
        checked_drawn = _require_strict_int(drawn_count, "drawn_count")
        if checked_drawn != official_drawn:
            raise ValueError(
                f"drawn_count={checked_drawn} diverge da regra oficial de '{spec.code}' ({official_drawn})."
            )
    effective_drawn = official_drawn

    n_sims = _require_strict_int(num_simulations, "num_simulations")
    if n_sims < MIN_SIMULATIONS or n_sims > MAX_SIMULATIONS:
        raise ValueError(
            f"num_simulations={n_sims} fora do intervalo permitido [{MIN_SIMULATIONS}..{MAX_SIMULATIONS}]."
        )

    if batch_size is None:
        effective_batch = min(n_sims, DEFAULT_BATCH_SIZE)
    else:
        effective_batch = _require_strict_int(batch_size, "batch_size")
        if effective_batch < 1 or effective_batch > MAX_BATCH_SIZE:
            raise ValueError(
                f"batch_size={effective_batch} deve estar entre 1 e {MAX_BATCH_SIZE}."
            )
        effective_batch = min(effective_batch, n_sims)

    if seed is None:
        effective_seed = secrets.randbits(63)
        seed_auto = True
    else:
        effective_seed = _require_strict_int(seed, "seed")
        if effective_seed < 0 or effective_seed > MAX_SEED_VALUE:
            raise ValueError(f"seed deve estar entre 0 e {MAX_SEED_VALUE}.")
        seed_auto = False

    if not isinstance(consider_order, bool):
        raise ValueError("consider_order deve ser booleano.")

    if isinstance(confidence_level, bool) or not isinstance(confidence_level, (int, float)):
        raise ValueError("confidence_level deve ser numérico.")
    conf = float(confidence_level)
    if not any(abs(conf - allowed) < 1e-9 for allowed in ALLOWED_CONFIDENCE_LEVELS):
        raise ValueError(
            f"confidence_level={conf} não suportado. Valores permitidos: {ALLOWED_CONFIDENCE_LEVELS}."
        )

    effective_chosen: Optional[int] = None
    effective_bet: Optional[Tuple[int, ...]] = None
    bet_mode = "none"

    if chosen_count is not None:
        effective_chosen = _require_strict_int(chosen_count, "chosen_count")
        min_c = spec.min_numbers_to_choose or effective_drawn
        max_c = spec.max_numbers_to_choose or universe_size
        if effective_chosen < min_c or effective_chosen > max_c:
            raise ValueError(
                f"chosen_count={effective_chosen} fora dos limites oficiais [{min_c}..{max_c}] de '{spec.code}'."
            )

    if reference_bet is not None:
        effective_bet = validate_reference_bet(
            reference_bet,
            spec=spec,
            expected_chosen_count=effective_chosen,
        )
        effective_chosen = len(effective_bet)
        bet_mode = "explicit_reference_bet"
    elif effective_chosen is not None:
        # Por simetria combinatória de sorteios uniformes, qualquer subconjunto fixo de tamanho k
        # possui exatamente a mesma distribuição hipergeométrica de acertos P(X=r).
        effective_bet = tuple(range(1, effective_chosen + 1))
        bet_mode = "canonical_subset_by_symmetry"

    resolved_obs = build_observation_points(n_sims, observation_points)

    return MonteCarloSimulationConfig(
        lottery_code=spec.code,
        universe_size=universe_size,
        drawn_count=effective_drawn,
        num_simulations=n_sims,
        batch_size=effective_batch,
        seed=effective_seed,
        seed_auto_generated=seed_auto,
        chosen_count=effective_chosen,
        reference_bet=effective_bet,
        reference_bet_mode=bet_mode,
        consider_order=consider_order,
        confidence_level=conf,
        observation_points=resolved_obs,
    )


def validate_game_configurations(
    *,
    lottery_code: str,
    configurations: Sequence[Dict[str, object]],
) -> List[GameConfigurationSpec]:
    """Valida múltiplas configurações de jogo para comparação justa na mesma modalidade."""
    spec = get_supported_monte_carlo_spec(lottery_code)
    if isinstance(configurations, (str, bytes)) or not isinstance(configurations, Sequence):
        raise ValueError("configurations deve ser uma lista não vazia de configurações.")
    if len(configurations) < 1 or len(configurations) > 10:
        raise ValueError("configurations deve conter entre 1 e 10 configurações para comparação.")

    min_c = spec.min_numbers_to_choose or int(spec.drawn_count or 1)
    max_c = spec.max_numbers_to_choose or int(spec.universe_size or 1)
    result: List[GameConfigurationSpec] = []
    seen_names = set()

    for idx, raw in enumerate(configurations):
        if not isinstance(raw, dict):
            raise ValueError(f"Configuração #{idx + 1} deve ser um dicionário.")
        name = str(raw.get("name", f"Configuração {idx + 1}")).strip()
        if not name:
            raise ValueError(f"Nome da configuração #{idx + 1} não pode ser vazio.")
        if name.lower() in seen_names:
            raise ValueError(f"Nome de configuração duplicado: '{name}'.")
        seen_names.add(name.lower())

        raw_bet = raw.get("reference_bet")
        raw_chosen = raw.get("chosen_count")

        if raw_bet is not None:
            checked_chosen = _require_strict_int(raw_chosen, "chosen_count") if raw_chosen is not None else None
            bet_tuple = validate_reference_bet(
                raw_bet,  # type: ignore[arg-type]
                spec=spec,
                expected_chosen_count=checked_chosen,
            )
            result.append(
                GameConfigurationSpec(
                    name=name,
                    chosen_count=len(bet_tuple),
                    reference_bet=bet_tuple,
                    reference_bet_mode="explicit_reference_bet",
                )
            )
        elif raw_chosen is not None:
            k = _require_strict_int(raw_chosen, "chosen_count")
            if k < min_c or k > max_c:
                raise ValueError(
                    f"chosen_count={k} na configuração '{name}' fora dos limites [{min_c}..{max_c}]."
                )
            result.append(
                GameConfigurationSpec(
                    name=name,
                    chosen_count=k,
                    reference_bet=tuple(range(1, k + 1)),
                    reference_bet_mode="canonical_subset_by_symmetry",
                )
            )
        else:
            raise ValueError(
                f"Configuração '{name}' deve informar 'reference_bet' ou 'chosen_count'."
            )

    return result
