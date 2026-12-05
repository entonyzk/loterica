"""Sistema de amostragem aleatória uniforme sem reposição para o Motor Monte Carlo."""

from __future__ import annotations

import random
from typing import Iterator, List, Sequence, Tuple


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
