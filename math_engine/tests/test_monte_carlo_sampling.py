"""Testes unitários de amostragem uniforme sem reposição (Etapa 5.1)."""

from __future__ import annotations

import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.monte_carlo.sampling import DrawSampler, numbers_to_bitmask  # noqa: E402


class TestMonteCarloSampling(unittest.TestCase):
    def test_mega_sena_draw_validity_no_repeats_and_universe(self) -> None:
        sampler = DrawSampler(universe_size=60, drawn_count=6, seed=12345, preserve_order=False)
        for _ in range(500):
            draw = sampler.sample_draw()
            self.assertEqual(len(draw), 6)
            self.assertEqual(len(set(draw)), 6)
            self.assertEqual(list(draw), sorted(draw))
            self.assertTrue(all(1 <= n <= 60 for n in draw))

    def test_lotofacil_draw_validity_no_repeats_and_universe(self) -> None:
        sampler = DrawSampler(universe_size=25, drawn_count=15, seed=98765, preserve_order=False)
        for _ in range(500):
            draw = sampler.sample_draw()
            self.assertEqual(len(draw), 15)
            self.assertEqual(len(set(draw)), 15)
            self.assertEqual(list(draw), sorted(draw))
            self.assertTrue(all(1 <= n <= 25 for n in draw))

    def test_seed_reproducibility_and_independence_across_seeds(self) -> None:
        s1 = DrawSampler(universe_size=60, drawn_count=6, seed=2026)
        s2 = DrawSampler(universe_size=60, drawn_count=6, seed=2026)
        s3 = DrawSampler(universe_size=60, drawn_count=6, seed=2027)

        seq1 = [s1.sample_draw() for _ in range(50)]
        seq2 = [s2.sample_draw() for _ in range(50)]
        seq3 = [s3.sample_draw() for _ in range(50)]

        self.assertEqual(seq1, seq2)
        self.assertNotEqual(seq1, seq3)

    def test_batch_iteration_respects_batch_size_and_total_count(self) -> None:
        s_small = DrawSampler(universe_size=60, drawn_count=6, seed=77)
        s_large = DrawSampler(universe_size=60, drawn_count=6, seed=77)

        batches_small = list(s_small.iter_batches(num_simulations=250, batch_size=60))
        self.assertEqual([len(b) for _, b in batches_small], [60, 60, 60, 60, 10])

        flat_small = [d for _, b in batches_small for d in b]
        flat_large = [d for _, b in s_large.iter_batches(num_simulations=250, batch_size=250) for d in b]
        self.assertEqual(len(flat_small), 250)
        self.assertEqual(flat_small, flat_large)

    def test_order_irrelevance_canonical_identity_and_bitmask(self) -> None:
        unordered = DrawSampler(universe_size=25, drawn_count=15, seed=555, preserve_order=False)
        ordered = DrawSampler(universe_size=25, drawn_count=15, seed=555, preserve_order=True)

        for _ in range(20):
            u_draw = unordered.sample_draw()
            o_draw = ordered.sample_draw()
            self.assertEqual(u_draw, tuple(sorted(o_draw)))
            self.assertEqual(numbers_to_bitmask(u_draw), numbers_to_bitmask(o_draw))


if __name__ == "__main__":
    unittest.main()
