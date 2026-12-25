"""Testes unitários puros do Gerador Matemático da Mega da Virada (LOTUS AI).

Compatível com `python3 -m unittest` (apenas stdlib) e `pytest`.
"""

from itertools import combinations
from math import comb
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.combinations.mega_virada import (  # noqa: E402
    _validate_mega_virada_output,
    compute_exact_multi_bet_tier_probabilities,
    generate_mega_virada_bundle,
)


def _brute_force_union(universe_size: int, drawn_count: int, bets, tier_hits_list):
    bet_sets = [set(b) for b in bets]
    tier_set = set(tier_hits_list)
    at_least_one = {h: 0 for h in tier_hits_list}
    best_tier = {h: 0 for h in tier_hits_list}
    any_prize = 0
    no_prize = 0
    for draw in combinations(range(1, universe_size + 1), drawn_count):
        draw_set = set(draw)
        hits = [len(draw_set.intersection(bs)) for bs in bet_sets]
        for h in tier_hits_list:
            if h in hits:
                at_least_one[h] += 1
        best = max((h for h in hits if h in tier_set), default=None)
        if best is not None:
            best_tier[best] += 1
            any_prize += 1
        else:
            no_prize += 1
    return at_least_one, best_tier, any_prize, no_prize


class TestMegaViradaMathEngine(unittest.TestCase):
    def test_exact_venn_dp_matches_brute_force_overlapping_bets(self):
        universe = 10
        drawn = 4
        bets = [
            [1, 2, 3, 4],
            [1, 2, 5, 6],
            [2, 3, 5, 7],
            [1, 4, 7, 8],
        ]
        tiers = [4, 3, 2]
        dp_res = compute_exact_multi_bet_tier_probabilities(
            universe_size=universe,
            drawn_count=drawn,
            bets=bets,
            tier_hits_list=tiers,
        )
        bf_at_least, bf_best, bf_any, bf_none = _brute_force_union(
            universe, drawn, bets, tiers
        )

        self.assertEqual(int(dp_res["total_combinations"]), comb(universe, drawn))
        self.assertTrue(dp_res["best_tier_sum_equals_space"])
        for entry in dp_res["at_least_one_bet_by_tier"]:
            h = entry["tier_hits"]
            self.assertEqual(int(entry["raw_numerator"]), bf_at_least[h])
        for entry in dp_res["best_tier_exclusive"]:
            h = entry["tier_hits"]
            self.assertEqual(int(entry["raw_numerator"]), bf_best[h])
        self.assertEqual(int(dp_res["any_prize_union"]["raw_numerator"]), bf_any)
        self.assertEqual(int(dp_res["no_prize"]["raw_numerator"]), bf_none)

    def test_exact_venn_dp_matches_brute_force_disjoint_bets(self):
        universe = 12
        drawn = 4
        bets = [
            [1, 2, 3, 4],
            [5, 6, 7, 8],
            [9, 10, 11, 12],
        ]
        tiers = [4, 3, 2]
        dp_res = compute_exact_multi_bet_tier_probabilities(
            universe_size=universe,
            drawn_count=drawn,
            bets=bets,
            tier_hits_list=tiers,
        )
        bf_at_least, bf_best, bf_any, bf_none = _brute_force_union(
            universe, drawn, bets, tiers
        )
        for entry in dp_res["at_least_one_bet_by_tier"]:
            h = entry["tier_hits"]
            self.assertEqual(int(entry["raw_numerator"]), bf_at_least[h])
        for entry in dp_res["best_tier_exclusive"]:
            h = entry["tier_hits"]
            self.assertEqual(int(entry["raw_numerator"]), bf_best[h])
        self.assertEqual(int(dp_res["any_prize_union"]["raw_numerator"]), bf_any)
        self.assertEqual(int(dp_res["no_prize"]["raw_numerator"]), bf_none)

    def test_mega_virada_bundle_structure_and_exact_math(self):
        bundle = generate_mega_virada_bundle(seed=20261231)
        self.assertEqual(bundle["lottery_code"], "mega-sena")
        self.assertEqual(bundle["execution_source"], "python_fastapi_engine")

        cfg = bundle["configuration"]
        self.assertEqual(cfg["universe_size"], 60)
        self.assertEqual(cfg["drawn_count"], 6)
        self.assertEqual(cfg["chosen_count"], 6)
        self.assertEqual(cfg["games_count"], 5)
        self.assertEqual(cfg["total_positions"], 30)
        self.assertEqual(cfg["total_combinations"], "50063860")

        games = bundle["games"]
        self.assertEqual(len(games), 5)
        seen = set()
        for g in games:
            self.assertEqual(len(g), 6)
            self.assertEqual(g, sorted(set(g)))
            for n in g:
                self.assertGreaterEqual(n, 1)
                self.assertLessEqual(n, 60)
            seen.add(tuple(g))
        self.assertEqual(len(seen), 5)

        probs = bundle["probabilities"]
        self.assertTrue(probs["is_exact"])
        self.assertTrue(probs["best_tier_sum_equals_space"])
        sena = next(e for e in probs["at_least_one_bet_by_tier"] if e["tier_hits"] == 6)
        self.assertEqual(sena["raw_numerator"], "5")
        self.assertEqual(sena["raw_denominator"], "50063860")
        self.assertEqual(sena["exact_numerator"], "1")
        self.assertEqual(sena["exact_denominator"], "10012772")

        quina = next(e for e in probs["at_least_one_bet_by_tier"] if e["tier_hits"] == 5)
        quadra = next(e for e in probs["at_least_one_bet_by_tier"] if e["tier_hits"] == 4)
        self.assertEqual(int(quina["single_bet_raw_numerator"]), comb(6, 5) * comb(54, 1))
        self.assertEqual(int(quadra["single_bet_raw_numerator"]), comb(6, 4) * comb(54, 2))
        self.assertGreater(int(quina["raw_numerator"]), 0)
        self.assertLessEqual(int(quina["raw_numerator"]), int(quina["naive_sum_numerator"]))
        self.assertGreater(int(quadra["raw_numerator"]), 0)
        self.assertLessEqual(int(quadra["raw_numerator"]), int(quadra["naive_sum_numerator"]))

        # Soma exclusiva fecha exatamente 50.063.860
        best_sum = sum(int(e["raw_numerator"]) for e in probs["best_tier_exclusive"]) + int(
            probs["no_prize"]["raw_numerator"]
        )
        self.assertEqual(best_sum, 50_063_860)

        # Auditoria
        audit = bundle["audit"]
        self.assertEqual(audit["seed"], "20261231")
        self.assertFalse(audit["seed_auto_generated"])
        self.assertEqual(audit["duplicate_combinations_count"], 0)
        self.assertEqual(sum(x["count"] for x in audit["number_frequency"]), 30)
        self.assertEqual(audit["coverage"]["pairs"]["total_universe_pairs"], "1770")
        self.assertEqual(audit["coverage"]["triples"]["total_universe_triples"], "34220")
        self.assertEqual(audit["coverage"]["pairs"]["max_possible_for_5_bets"], "75")
        self.assertEqual(audit["coverage"]["triples"]["max_possible_for_5_bets"], "100")

        # Sem tarifa oficial fornecida, custo deve ser indisponível
        self.assertEqual(bundle["costs"]["tariff_status"], "unavailable")
        self.assertIsNone(bundle["costs"]["total_cost_cents"])
        self.assertIsNotNone(bundle["costs"]["tariff_notice"])

    def test_seed_reproducibility(self):
        a = generate_mega_virada_bundle(seed=123456)
        b = generate_mega_virada_bundle(seed=123456)
        c = generate_mega_virada_bundle(seed=654321)
        self.assertEqual(a["games"], b["games"])
        self.assertEqual(a["probabilities"]["any_prize_union"]["raw_numerator"], b["probabilities"]["any_prize_union"]["raw_numerator"])
        self.assertNotEqual(a["games"], c["games"])

    def test_verified_tariff_calculation(self):
        bundle = generate_mega_virada_bundle(
            seed=20261231,
            simple_bet_price_cents=600,
            price_updated_at="2025-07-09T00:00:00.000Z",
            price_source="Portaria Oficial Caixa (teste)",
        )
        self.assertEqual(bundle["costs"]["tariff_status"], "verified")
        self.assertEqual(bundle["costs"]["unit_bet_cost_cents"], "600")
        self.assertEqual(bundle["costs"]["total_cost_cents"], "3000")
        self.assertIsNone(bundle["costs"]["tariff_notice"])

    def test_overlapping_mega_sena_union_differs_from_naive_sum(self):
        # 5 apostas com sobreposição proposital de 4 dezenas para provar inclusão-exclusão real
        overlapping = [
            [1, 2, 3, 4, 5, 6],
            [1, 2, 3, 4, 7, 8],
            [1, 2, 3, 4, 9, 10],
            [1, 2, 3, 4, 11, 12],
            [1, 2, 3, 4, 13, 14],
        ]
        res = compute_exact_multi_bet_tier_probabilities(
            universe_size=60,
            drawn_count=6,
            bets=overlapping,
            tier_hits_list=(6, 5, 4),
        )
        quadra = next(e for e in res["at_least_one_bet_by_tier"] if e["tier_hits"] == 4)
        self.assertLess(int(quadra["raw_numerator"]), int(quadra["naive_sum_numerator"]))
        self.assertGreater(int(quadra["overlap_adjustment"]), 0)

    def test_validator_blocks_tampered_output(self):
        bundle = generate_mega_virada_bundle(seed=777)
        bundle["games"][1] = list(bundle["games"][0])
        with self.assertRaises(RuntimeError):
            _validate_mega_virada_output(bundle)

    def test_invalid_seed_rejected(self):
        with self.assertRaises(ValueError):
            generate_mega_virada_bundle(seed=-1)


if __name__ == "__main__":
    unittest.main()
