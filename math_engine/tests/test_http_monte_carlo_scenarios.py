"""Testes HTTP FastAPI para Motor Monte Carlo e Laboratório de Cenários (Etapa 5.3 — Fase 2)."""

from __future__ import annotations

import re
import pytest

DECIMAL_SEED_PATTERN = re.compile(r"^(0|[1-9][0-9]{0,18})$")
SHA256_HEX_PATTERN = re.compile(r"^[a-f0-9]{64}$")


def _get_test_client():
    import os

    fastapi_testclient = pytest.importorskip("fastapi.testclient")
    from app.main import app

    token = os.environ.get("MATH_ENGINE_INTERNAL_TOKEN", "lotus-pytest-service-token-0123456789abcdef")
    return fastapi_testclient.TestClient(app, headers={"X-Lotus-Service-Token": token})


def test_http_monte_carlo_simulate_mega_sena_and_lotofacil():
    client = _get_test_client()

    mega_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 250,
            "batch_size": 100,
            "seed": "12345",
            "chosen_count": 7,
            "confidence_level": 0.95,
            "observation_points": [50, 150, 250],
        },
    )
    assert mega_res.status_code == 200
    mega = mega_res.json()
    assert mega["execution_source"] == "python_fastapi_engine"
    assert mega["metadata"]["lottery_code"] == "mega-sena"
    assert mega["metadata"]["num_simulations"] == 250
    assert mega["metadata"]["seed"] == "12345"
    assert isinstance(mega["metadata"]["seed"], str)
    assert DECIMAL_SEED_PATTERN.fullmatch(mega["metadata"]["seed"])
    assert mega["metadata"]["config"]["seed"] == "12345"
    assert isinstance(mega["metadata"]["config"]["seed"], str)
    assert SHA256_HEX_PATTERN.fullmatch(mega["metadata"]["reproducibility_signature"])
    assert len(mega["number_frequencies"]) == 60
    assert sum(row["simulated_count"] for row in mega["number_frequencies"]) == 250 * 6
    assert sum(row["simulated_count"] for row in mega["hit_distribution"]) == 250
    assert mega["positional_frequencies"] is None

    loto_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "lotofacil",
            "num_simulations": 120,
            "seed": "0",
            "reference_bet": list(range(1, 17)),
        },
    )
    assert loto_res.status_code == 200
    loto = loto_res.json()
    assert loto["metadata"]["lottery_code"] == "lotofacil"
    assert loto["metadata"]["seed"] == "0"
    assert len(loto["number_frequencies"]) == 25
    assert sum(row["simulated_count"] for row in loto["number_frequencies"]) == 120 * 15


def test_http_monte_carlo_seed_max_boundary_and_reproducibility():
    client = _get_test_client()
    max_seed = "9223372036854775807"

    payload = {
        "lottery_code": "mega-sena",
        "num_simulations": 100,
        "seed": max_seed,
        "chosen_count": 6,
    }
    res1 = client.post("/v1/monte-carlo/simulate", json=payload)
    res2 = client.post("/v1/monte-carlo/simulate", json=payload)

    assert res1.status_code == 200
    assert res2.status_code == 200

    b1 = res1.json()
    b2 = res2.json()
    assert b1["metadata"]["seed"] == max_seed
    assert b1["metadata"]["config"]["seed"] == max_seed
    assert b1["metadata"]["reproducibility_signature"] == b2["metadata"]["reproducibility_signature"]
    assert b1["number_frequencies"] == b2["number_frequencies"]
    assert b1["hit_distribution"] == b2["hit_distribution"]


@pytest.mark.parametrize(
    "bad_seed",
    [
        123,
        True,
        "-1",
        "0123",
        "9223372036854775808",
        "12.5",
        "1e5",
        "",
    ],
)
def test_http_monte_carlo_rejects_invalid_seed_representations(bad_seed):
    client = _get_test_client()
    res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 50,
            "seed": bad_seed,
        },
    )
    assert res.status_code == 422


def test_http_monte_carlo_consider_order_and_validation_errors():
    client = _get_test_client()

    order_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 80,
            "seed": "77",
            "consider_order": True,
        },
    )
    assert order_res.status_code == 200
    order_body = order_res.json()
    assert isinstance(order_body["positional_frequencies"], list)
    assert len(order_body["positional_frequencies"]) == 6

    # observation_points > 12 -> 422
    too_many_obs = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 100,
            "observation_points": list(range(1, 14)),
        },
    )
    assert too_many_obs.status_code == 422

    # observation_points > num_simulations -> 422
    out_of_range_obs = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 50,
            "observation_points": [10, 51],
        },
    )
    assert out_of_range_obs.status_code == 422

    # extra unexpected field -> 422
    extra_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 50,
            "unexpected_field": 1,
        },
    )
    assert extra_res.status_code == 422

    # num_simulations > 5_000_000 -> 422
    over_max_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "mega-sena",
            "num_simulations": 5_000_001,
        },
    )
    assert over_max_res.status_code == 422

    # unregistered lottery -> 404
    unknown_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "modalidade-inexistente",
            "num_simulations": 50,
        },
    )
    assert unknown_res.status_code == 404

    # catalogued but unimplemented lottery -> 501
    unimplemented_res = client.post(
        "/v1/monte-carlo/simulate",
        json={
            "lottery_code": "quina",
            "num_simulations": 50,
        },
    )
    assert unimplemented_res.status_code == 501


def test_http_monte_carlo_compare_shared_and_independent_streams():
    client = _get_test_client()

    shared_res = client.post(
        "/v1/monte-carlo/compare",
        json={
            "lottery_code": "mega-sena",
            "configurations": [
                {"name": "Aposta Simples", "chosen_count": 6},
                {"name": "Bolão 7", "reference_bet": [1, 2, 3, 4, 5, 6, 7]},
            ],
            "num_simulations": 150,
            "seed": "999",
            "independent_streams": False,
        },
    )
    assert shared_res.status_code == 200
    shared = shared_res.json()
    assert shared["execution_source"] == "python_fastapi_engine"
    assert shared["seed"] == "999"
    assert shared["same_draw_stream_for_comparison"] is True
    assert shared["derived_seeds"] == []
    assert all(cfg["seed_used"] == "999" for cfg in shared["configurations"])
    assert all(SHA256_HEX_PATTERN.fullmatch(cfg["reproducibility_signature"]) for cfg in shared["configurations"])

    indep_res = client.post(
        "/v1/monte-carlo/compare",
        json={
            "lottery_code": "mega-sena",
            "configurations": [
                {"name": "A", "chosen_count": 6},
                {"name": "B", "chosen_count": 7},
            ],
            "num_simulations": 150,
            "seed": "999",
            "independent_streams": True,
        },
    )
    assert indep_res.status_code == 200
    indep = indep_res.json()
    assert indep["same_draw_stream_for_comparison"] is False
    assert len(indep["derived_seeds"]) == 2
    derived_vals = [d["derived_seed"] for d in indep["derived_seeds"]]
    assert all(isinstance(v, str) and DECIMAL_SEED_PATTERN.fullmatch(v) for v in derived_vals)
    assert len(set(derived_vals)) == 2
    assert [c["seed_used"] for c in indep["configurations"]] == derived_vals

    # Duplicate configuration names (case-insensitive) -> 422
    dup_res = client.post(
        "/v1/monte-carlo/compare",
        json={
            "lottery_code": "mega-sena",
            "configurations": [
                {"name": "Estratégia A", "chosen_count": 6},
                {"name": "estratégia a", "chosen_count": 7},
            ],
            "num_simulations": 50,
        },
    )
    assert dup_res.status_code == 422


def test_http_scenarios_compare_with_postgresql_tariffs_and_no_fallback_when_empty():
    client = _get_test_client()

    tariffs = [
        {
            "lottery_code": "mega-sena",
            "version_number": 4,
            "simple_bet_price_cents": 600,
            "valid_from": "2025-07-10T00:00:00.000Z",
            "valid_to": None,
            "official_source": "Caixa Econômica Federal — R$ 6,00",
            "source_url": "https://loterias.caixa.gov.br/Paginas/Mega-Sena.aspx",
            "is_verified": True,
            "notes": "Tarifa oficial vigente",
        }
    ]

    ok_res = client.post(
        "/v1/scenarios/compare",
        json={
            "lottery_code": "mega-sena",
            "configurations": [
                {"name": "S6", "reference_bet": [4, 11, 22, 33, 44, 55]},
                {"name": "S7", "reference_bet": [4, 11, 22, 33, 44, 55, 59]},
            ],
            "num_simulations": 200,
            "seed": "20250710",
            "reference_date": "2025-08-01T15:00:00-03:00",
            "tariff_records": tariffs,
        },
    )
    assert ok_res.status_code == 200
    body = ok_res.json()
    assert body["execution_source"] == "python_fastapi_engine"
    assert body["base_seed"] == "20250710"
    assert isinstance(body["base_seed"], str)
    assert SHA256_HEX_PATTERN.fullmatch(body["reproducibility_signature"])
    assert body["cost_analysis"]["cost_available"] is True
    assert body["cost_analysis"]["total_all_configurations_cost_cents"] == 600 + 7 * 600
    assert body["cost_analysis"]["reference_datetime_utc"] == "2025-08-01T18:00:00+00:00"

    # When tariff_records is [], Python MUST NOT fall back to REGISTERED_TARIFF_CATALOG
    empty_tariff_res = client.post(
        "/v1/scenarios/compare",
        json={
            "lottery_code": "mega-sena",
            "configurations": [
                {"name": "S6", "chosen_count": 6},
                {"name": "S7", "chosen_count": 7},
            ],
            "num_simulations": 100,
            "seed": "42",
            "reference_date": "2025-08-01",
            "tariff_records": [],
        },
    )
    assert empty_tariff_res.status_code == 200
    empty_body = empty_tariff_res.json()
    assert empty_body["cost_analysis"]["cost_available"] is False
    assert empty_body["cost_analysis"]["tariff_applied"] is None
    assert empty_body["cost_analysis"]["reference_datetime_utc"] == "2025-08-01T00:00:00+00:00"


@pytest.mark.parametrize(
    "bad_payload",
    [
        # missing tariff_records
        {
            "lottery_code": "mega-sena",
            "configurations": [{"name": "A", "chosen_count": 6}],
            "num_simulations": 50,
        },
        # bet_cost_cents forbidden in HTTP contract
        {
            "lottery_code": "mega-sena",
            "configurations": [{"name": "A", "chosen_count": 6, "bet_cost_cents": 600}],
            "num_simulations": 50,
            "tariff_records": [],
        },
        # string "false" for is_verified
        {
            "lottery_code": "mega-sena",
            "configurations": [{"name": "A", "chosen_count": 6}],
            "num_simulations": 50,
            "tariff_records": [
                {
                    "lottery_code": "mega-sena",
                    "version_number": 1,
                    "simple_bet_price_cents": 600,
                    "valid_from": "2025-01-01T00:00:00Z",
                    "valid_to": None,
                    "official_source": "Caixa",
                    "is_verified": "false",
                }
            ],
        },
        # valid_to <= valid_from
        {
            "lottery_code": "mega-sena",
            "configurations": [{"name": "A", "chosen_count": 6}],
            "num_simulations": 50,
            "tariff_records": [
                {
                    "lottery_code": "mega-sena",
                    "version_number": 1,
                    "simple_bet_price_cents": 600,
                    "valid_from": "2025-07-10T00:00:00Z",
                    "valid_to": "2025-07-10T00:00:00Z",
                    "official_source": "Caixa",
                    "is_verified": True,
                }
            ],
        },
        # invalid calendar date
        {
            "lottery_code": "mega-sena",
            "configurations": [{"name": "A", "chosen_count": 6}],
            "num_simulations": 50,
            "reference_date": "2025-02-30",
            "tariff_records": [],
        },
        # invalid valid_from
        {
            "lottery_code": "mega-sena",
            "configurations": [{"name": "A", "chosen_count": 6}],
            "num_simulations": 50,
            "tariff_records": [
                {
                    "lottery_code": "mega-sena",
                    "version_number": 1,
                    "simple_bet_price_cents": 600,
                    "valid_from": "2025-13-01",
                    "valid_to": None,
                    "official_source": "Caixa",
                    "is_verified": True,
                }
            ],
        },
    ],
)
def test_http_scenarios_compare_rejects_invalid_tariffs_dates_and_cost_overrides(bad_payload):
    client = _get_test_client()
    res = client.post("/v1/scenarios/compare", json=bad_payload)
    assert res.status_code == 422
