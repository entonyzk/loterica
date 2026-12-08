"""Sistema de amostragem aleatória uniforme sem reposição para o Motor Monte Carlo."""

from __future__ import annotations

import hashlib
import json
import platform
import random
from typing import Dict, Iterator, List, MutableSet, Optional, Sequence, Tuple

SEED_DERIVATION_DOMAIN = "LOTUS_AI_MONTE_CARLO_INDEPENDENT_STREAM_V1"
SEED_DERIVATION_METHOD = "sha256_domain_separated_63bit"


def get_rng_environment_info() -> Dict[str, str]:
    """Coleta informações reais do ambiente Python e do algoritmo RNG utilizado."""
    py_impl = platform.python_implementation()
    py_ver = platform.python_version()
    rng_cls = random.Random
    rng_qual = f"{rng_cls.__module__}.{rng_cls.__qualname__}"
    if py_impl == "CPython":
        rng_algo = "Mersenne Twister (MT19937)"
    else:
        rng_algo = f"{py_impl} stdlib {rng_qual}"
    return {
        "python_version": py_ver,
        "python_implementation": py_impl,
        "rng_algorithm": rng_algo,
        "rng_generator_id": f"{rng_qual}:isolated_instance",
    }


def derive_configuration_seed(
    *,
    base_seed: int,
    config_index: int,
    config_name: str,
    lottery_code: str,
    chosen_count: int,
    reference_bet: Optional[Sequence[int]],
    max_seed_value: int,
    used_seeds: Optional[MutableSet[int]] = None,
) -> int:
    """
    Deriva uma seed determinística e livre de overflow no intervalo [0, max_seed_value]
    via hash criptográfico SHA-256 com domínio separado por configuração.
    Se `used_seeds` for fornecido, garante ausência de colisões por incremento determinístico de tentativa.
    """
    if isinstance(base_seed, bool) or not isinstance(base_seed, int) or base_seed < 0 or base_seed > max_seed_value:
        raise ValueError(f"base_seed inválida para derivação: {base_seed}.")
    if isinstance(config_index, bool) or not isinstance(config_index, int) or config_index < 0:
        raise ValueError("config_index deve ser inteiro >= 0.")

    attempt = 0
    while True:
        payload = {
            "domain": SEED_DERIVATION_DOMAIN,
            "base_seed": base_seed,
            "config_index": config_index,
            "config_name": config_name,
            "lottery_code": lottery_code,
            "chosen_count": chosen_count,
            "reference_bet": list(reference_bet) if reference_bet is not None else None,
            "attempt": attempt,
        }
        encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        digest = hashlib.sha256(encoded).digest()
        candidate = int.from_bytes(digest[:8], "big") & max_seed_value
        if used_seeds is None or candidate not in used_seeds:
            if used_seeds is not None:
                used_seeds.add(candidate)
            return candidate
        attempt += 1


def numbers_to_bitmask(numbers: Sequence[int]) -> int:
    """Converte uma sequência de dezenas em máscara de bits para interseção O(1)."""
    mask = 0
    for num in numbers:
        mask |= 1 << num
    return mask


class DrawSampler:
    """Amostrador pseudoaleatório isolado por seed, sem reposição e com memória O(batch_size)."""

    def __init__(
        self,
        *,
        universe_size: int,
        drawn_count: int,
        seed: int,
        preserve_order: bool = False,
    ) -> None:
        if isinstance(universe_size, bool) or not isinstance(universe_size, int) or universe_size < 1:
            raise ValueError("universe_size deve ser inteiro >= 1.")
        if (
            isinstance(drawn_count, bool)
            or not isinstance(drawn_count, int)
            or drawn_count < 1
            or drawn_count > universe_size
        ):
            raise ValueError("drawn_count deve estar no intervalo [1, universe_size].")
        if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
            raise ValueError("seed deve ser inteiro não negativo.")

        self.universe_size = universe_size
        self.drawn_count = drawn_count
        self.seed = seed
        self.preserve_order = preserve_order
        self._population: Tuple[int, ...] = tuple(range(1, universe_size + 1))
        # Instância isolada de RNG: execuções diferentes ou concorrentes não compartilham estado global
        self._rng = random.Random(seed)
        env_info = get_rng_environment_info()
        self.rng_algorithm = env_info["rng_algorithm"]
        self.rng_generator_id = env_info["rng_generator_id"]

    def sample_draw(self) -> Tuple[int, ...]:
        """Gera um único sorteio uniforme sem reposição."""
        drawn = self._rng.sample(self._population, self.drawn_count)
        if not self.preserve_order:
            drawn.sort()
        return tuple(drawn)

    def iter_batches(
        self,
        *,
        num_simulations: int,
        batch_size: int,
    ) -> Iterator[Tuple[int, List[Tuple[int, ...]]]]:
        """Itera sobre sorteios em lotes limitados sem materializar todo o histórico na memória."""
        if num_simulations < 1:
            raise ValueError("num_simulations deve ser >= 1.")
        if batch_size < 1:
            raise ValueError("batch_size deve ser >= 1.")

        sample_fn = self._rng.sample
        population = self._population
        k = self.drawn_count
        preserve_order = self.preserve_order

        remaining = num_simulations
        batch_index = 0
        while remaining > 0:
            current_size = batch_size if remaining > batch_size else remaining
            if preserve_order:
                batch = [tuple(sample_fn(population, k)) for _ in range(current_size)]
            else:
                batch = [tuple(sorted(sample_fn(population, k))) for _ in range(current_size)]
            yield batch_index, batch
            remaining -= current_size
            batch_index += 1
