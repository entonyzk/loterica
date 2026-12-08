"""Resolução de tarifas oficiais verificadas e análise de custos para o Laboratório de Cenários (Etapa 5.2)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Sequence


def _require_strict_bool(value: Any, field_name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(
            f"{field_name} deve ser estritamente booleano (True ou False); recebido {type(value).__name__} ({value!r})."
        )
    return value


def _require_optional_non_negative_int(value: Any, field_name: str) -> Optional[int]:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{field_name} deve ser inteiro >= 0 ou None; recebido {value!r}.")
    return value


@dataclass(frozen=True)
class VerifiedTariffRecord:
    """Registro de versão tarifária alinhado ao esquema `lottery_tariff_versions`."""

    lottery_code: str
    version_number: int
    simple_bet_price_cents: Optional[int]
    valid_from: str
    valid_to: Optional[str]
    official_source: str
    source_url: Optional[str]
    is_verified: bool
    notes: str = ""

    def __post_init__(self) -> None:
        _validate_tariff_record_instance(self)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _validate_tariff_record_instance(record: VerifiedTariffRecord) -> VerifiedTariffRecord:
    if not isinstance(record.lottery_code, str) or not record.lottery_code.strip():
        raise ValueError("lottery_code no registro tarifário deve ser string não vazia.")
    if isinstance(record.version_number, bool) or not isinstance(record.version_number, int) or record.version_number < 1:
        raise ValueError("version_number no registro tarifário deve ser inteiro >= 1.")
    _require_optional_non_negative_int(record.simple_bet_price_cents, "simple_bet_price_cents")
    _require_strict_bool(record.is_verified, "is_verified")
    if not isinstance(record.valid_from, str) or not record.valid_from.strip():
        raise ValueError("valid_from no registro tarifário deve ser string ISO-8601 válida.")
    if record.valid_to is not None and not isinstance(record.valid_to, str):
        raise ValueError("valid_to no registro tarifário deve ser string ISO-8601 ou None.")
    if not isinstance(record.official_source, str):
        raise ValueError("official_source no registro tarifário deve ser string.")
    if record.source_url is not None and not isinstance(record.source_url, str):
        raise ValueError("source_url no registro tarifário deve ser string ou None.")
    if not isinstance(record.notes, str):
        raise ValueError("notes no registro tarifário deve ser string.")
    return record


# Espelho exclusivamente das tarifas oficiais verificadas cadastradas em `src/db/seed-catalog.ts`
REGISTERED_TARIFF_CATALOG: Dict[str, tuple[VerifiedTariffRecord, ...]] = {
    "mega-sena": (
        VerifiedTariffRecord(
            lottery_code="mega-sena",
            version_number=1,
            simple_bet_price_cents=None,
            valid_from="1996-03-11T00:00:00+00:00",
            valid_to="2019-11-10T00:00:00+00:00",
            official_source="Período pré-Portaria SECAP/ME nº 8.061/2019 — tarifas históricas não cadastradas",
            source_url=None,
            is_verified=False,
            notes="Tarifas históricas não documentadas não são inventadas.",
        ),
        VerifiedTariffRecord(
            lottery_code="mega-sena",
            version_number=2,
            simple_bet_price_cents=450,
            valid_from="2019-11-10T00:00:00+00:00",
            valid_to="2023-04-30T00:00:00+00:00",
            official_source="Portaria SECAP/ME nº 8.061/2019 — R$ 4,50",
            source_url="https://loterias.caixa.gov.br/Paginas/Mega-Sena.aspx",
            is_verified=True,
            notes="Tarifa oficial vigente de 10/11/2019 até 29/04/2023.",
        ),
        VerifiedTariffRecord(
            lottery_code="mega-sena",
            version_number=3,
            simple_bet_price_cents=500,
            valid_from="2023-04-30T00:00:00+00:00",
            valid_to="2025-07-10T00:00:00+00:00",
            official_source="Caixa Econômica Federal — R$ 5,00 (abr/2023 a jul/2025)",
            source_url="https://loterias.caixa.gov.br/Paginas/Mega-Sena.aspx",
            is_verified=True,
            notes="Tarifa oficial vigente de 30/04/2023 até 09/07/2025.",
        ),
        VerifiedTariffRecord(
            lottery_code="mega-sena",
            version_number=4,
            simple_bet_price_cents=600,
            valid_from="2025-07-10T00:00:00+00:00",
            valid_to=None,
            official_source="Caixa Econômica Federal — R$ 6,00 (Concurso 2887+)",
            source_url="https://loterias.caixa.gov.br/Paginas/Mega-Sena.aspx",
            is_verified=True,
            notes="Tarifa oficial vigente desde 10/07/2025.",
        ),
    ),
    "lotofacil": (
        VerifiedTariffRecord(
            lottery_code="lotofacil",
            version_number=1,
            simple_bet_price_cents=None,
            valid_from="2003-09-29T00:00:00+00:00",
            valid_to="2019-11-10T00:00:00+00:00",
            official_source="Período pré-Portaria SECAP/ME nº 8.061/2019 — tarifas históricas não cadastradas",
            source_url=None,
            is_verified=False,
            notes="Tarifas históricas não documentadas não são inventadas.",
        ),
        VerifiedTariffRecord(
            lottery_code="lotofacil",
            version_number=2,
            simple_bet_price_cents=250,
            valid_from="2019-11-10T00:00:00+00:00",
            valid_to="2023-04-30T00:00:00+00:00",
            official_source="Portaria SECAP/ME nº 8.061/2019 — R$ 2,50",
            source_url="https://loterias.caixa.gov.br/Paginas/Lotofacil.aspx",
            is_verified=True,
            notes="Tarifa oficial vigente de 10/11/2019 até 29/04/2023.",
        ),
        VerifiedTariffRecord(
            lottery_code="lotofacil",
            version_number=3,
            simple_bet_price_cents=300,
            valid_from="2023-04-30T00:00:00+00:00",
            valid_to="2025-07-09T00:00:00+00:00",
            official_source="Caixa Econômica Federal — R$ 3,00 (abr/2023 a jul/2025)",
            source_url="https://loterias.caixa.gov.br/Paginas/Lotofacil.aspx",
            is_verified=True,
            notes="Tarifa oficial vigente de 30/04/2023 até 08/07/2025.",
        ),
        VerifiedTariffRecord(
            lottery_code="lotofacil",
            version_number=4,
            simple_bet_price_cents=350,
            valid_from="2025-07-09T00:00:00+00:00",
            valid_to=None,
            official_source="Caixa Econômica Federal — R$ 3,50 (Concurso 3439+)",
            source_url="https://loterias.caixa.gov.br/Paginas/Lotofacil.aspx",
            is_verified=True,
            notes="Tarifa oficial vigente desde 09/07/2025.",
        ),
    ),
}


def parse_utc_datetime(value: datetime | str) -> datetime:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Data de referência tarifária inválida.")
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def format_brl_from_cents(cents: int) -> str:
    reais = Decimal(cents) / Decimal(100)
    formatted = f"{reais:,.2f}"
    # Padrão brasileiro: separador de milhar '.' e decimal ','
    formatted = formatted.replace(",", "_").replace(".", ",").replace("_", ".")
    return f"R$ {formatted}"


def _coerce_tariff_record(raw: VerifiedTariffRecord | Dict[str, Any]) -> VerifiedTariffRecord:
    if isinstance(raw, VerifiedTariffRecord):
        return _validate_tariff_record_instance(raw)
    if not isinstance(raw, dict):
        raise ValueError("Registro tarifário deve ser VerifiedTariffRecord ou dict.")

    if "is_verified" not in raw:
        raise ValueError("Campo obrigatório 'is_verified' ausente no registro tarifário.")
    is_verified = _require_strict_bool(raw["is_verified"], "is_verified")

    if "lottery_code" not in raw or not isinstance(raw["lottery_code"], str) or not raw["lottery_code"].strip():
        raise ValueError("Campo obrigatório 'lottery_code' inválido ou ausente no registro tarifário.")

    if "version_number" not in raw:
        raise ValueError("Campo obrigatório 'version_number' ausente no registro tarifário.")
    raw_version = raw["version_number"]
    if isinstance(raw_version, bool) or not isinstance(raw_version, int) or raw_version < 1:
        raise ValueError("version_number deve ser inteiro >= 1.")

    if "valid_from" not in raw or not isinstance(raw["valid_from"], str) or not raw["valid_from"].strip():
        raise ValueError("Campo obrigatório 'valid_from' inválido ou ausente no registro tarifário.")

    price = _require_optional_non_negative_int(raw.get("simple_bet_price_cents"), "simple_bet_price_cents")

    raw_valid_to = raw.get("valid_to")
    if raw_valid_to is not None and not isinstance(raw_valid_to, str):
        raise ValueError("valid_to deve ser string ISO-8601 ou None.")

    raw_source = raw.get("official_source", "")
    if not isinstance(raw_source, str):
        raise ValueError("official_source deve ser string.")

    raw_url = raw.get("source_url")
    if raw_url is not None and not isinstance(raw_url, str):
        raise ValueError("source_url deve ser string ou None.")

    raw_notes = raw.get("notes", "")
    if not isinstance(raw_notes, str):
        raise ValueError("notes deve ser string.")

    return VerifiedTariffRecord(
        lottery_code=raw["lottery_code"].strip().lower(),
        version_number=raw_version,
        simple_bet_price_cents=price,
        valid_from=raw["valid_from"],
        valid_to=raw_valid_to,
        official_source=raw_source,
        source_url=raw_url,
        is_verified=is_verified,
        notes=raw_notes,
    )


def resolve_active_verified_tariff(
    *,
    lottery_code: str,
    reference_date: Optional[datetime | str] = None,
    tariff_records: Optional[Sequence[VerifiedTariffRecord | Dict[str, Any]]] = None,
) -> Optional[VerifiedTariffRecord]:
    """
    Seleciona deterministicamente a tarifa verificada e vigente em `reference_date`
    usando intervalo semiaberto `[valid_from, valid_to)`.
    Valida estritamente cada registro; nunca converte strings/inteiros em booleano e nunca seleciona
    tarifas não verificadas, expiradas, futuras ou sem preço válido.
    """
    ref_dt = parse_utc_datetime(reference_date) if reference_date is not None else datetime.now(timezone.utc)
    normalized_code = lottery_code.strip().lower()

    if tariff_records is not None:
        candidates = [_coerce_tariff_record(r) for r in tariff_records]
    else:
        candidates = [_validate_tariff_record_instance(r) for r in REGISTERED_TARIFF_CATALOG.get(normalized_code, ())]

    effective: List[tuple[datetime, int, VerifiedTariffRecord]] = []
    for item in candidates:
        if item.lottery_code != normalized_code:
            continue
        if item.is_verified is not True or item.simple_bet_price_cents is None or item.simple_bet_price_cents <= 0:
            continue
        from_dt = parse_utc_datetime(item.valid_from)
        if from_dt > ref_dt:
            continue
        if item.valid_to is not None:
            to_dt = parse_utc_datetime(item.valid_to)
            if to_dt <= ref_dt:
                continue
        effective.append((from_dt, item.version_number, item))

    if not effective:
        return None

    effective.sort(key=lambda tup: (tup[0], tup[1]), reverse=True)
    return effective[0][2]


def build_configuration_cost_analysis(
    *,
    name: str,
    lottery_code: str,
    equivalent_simple_combinations: int,
    active_tariff: Optional[VerifiedTariffRecord],
    explicit_bet_cost_cents: Optional[int] = None,
) -> Dict[str, Any]:
    """Calcula o custo exato de uma configuração sem nunca inventar preços na ausência de tarifa verificada."""
    if active_tariff is not None:
        _validate_tariff_record_instance(active_tariff)

    if (
        active_tariff is not None
        and active_tariff.is_verified is True
        and active_tariff.simple_bet_price_cents is not None
        and active_tariff.simple_bet_price_cents > 0
    ):
        unit_simple_cents = active_tariff.simple_bet_price_cents
        total_cents = equivalent_simple_combinations * unit_simple_cents
        cost_per_simple = total_cents / equivalent_simple_combinations if equivalent_simple_combinations > 0 else None

        inconsistency_note: Optional[str] = None
        if explicit_bet_cost_cents is not None and explicit_bet_cost_cents != total_cents:
            inconsistency_note = (
                f"Custo informado ({explicit_bet_cost_cents} centavos) diverge do cálculo oficial "
                f"({equivalent_simple_combinations} × {unit_simple_cents} = {total_cents} centavos); "
                "prevalece a tarifa oficial vigente."
            )

        return {
            "name": name,
            "lottery_code": lottery_code,
            "cost_available": True,
            "cost_unavailable_reason": None,
            "equivalent_simple_combinations": equivalent_simple_combinations,
            "simple_bet_price_cents": unit_simple_cents,
            "simple_bet_price_brl": unit_simple_cents / 100.0,
            "simple_bet_price_formatted": format_brl_from_cents(unit_simple_cents),
            "total_cost_cents": total_cents,
            "total_cost_brl": total_cents / 100.0,
            "total_cost_formatted": format_brl_from_cents(total_cents),
            "cost_per_equivalent_simple_combination_cents": cost_per_simple,
            "tariff_version_number": active_tariff.version_number,
            "tariff_valid_from": active_tariff.valid_from,
            "tariff_valid_to": active_tariff.valid_to,
            "tariff_is_verified": True,
            "tariff_official_source": active_tariff.official_source,
            "tariff_source_url": active_tariff.source_url,
            "cost_validation_note": inconsistency_note,
        }

    return {
        "name": name,
        "lottery_code": lottery_code,
        "cost_available": False,
        "cost_unavailable_reason": (
            f"Não há tarifa oficial verificada e vigente cadastrada para '{lottery_code}' na data de referência. "
            "O custo não foi estimado nem inventado."
        ),
        "equivalent_simple_combinations": equivalent_simple_combinations,
        "simple_bet_price_cents": None,
        "simple_bet_price_brl": None,
        "simple_bet_price_formatted": None,
        "total_cost_cents": None,
        "total_cost_brl": None,
        "total_cost_formatted": None,
        "cost_per_equivalent_simple_combination_cents": None,
        "tariff_version_number": None,
        "tariff_valid_from": None,
        "tariff_valid_to": None,
        "tariff_is_verified": False,
        "tariff_official_source": None,
        "tariff_source_url": None,
        "cost_validation_note": (
            "Custo explícito fornecido foi ignorado por ausência de tarifa verificada vigente."
            if explicit_bet_cost_cents is not None
            else None
        ),
    }


def build_comparative_cost_summary(
    *,
    lottery_code: str,
    reference_datetime_utc: str,
    active_tariff: Optional[VerifiedTariffRecord],
    per_config_costs: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Consolida comparação de custos entre estratégias e custo agregado do cenário."""
    available_rows = [row for row in per_config_costs if row.get("cost_available")]
    if not available_rows or active_tariff is None:
        return {
            "lottery_code": lottery_code,
            "reference_datetime_utc": reference_datetime_utc,
            "cost_available": False,
            "cost_unavailable_reason": (
                f"Cálculo financeiro indisponível: nenhuma tarifa oficial verificada e vigente encontrada para "
                f"'{lottery_code}' em {reference_datetime_utc}."
            ),
            "tariff_applied": None,
            "total_all_configurations_cost_cents": None,
            "total_all_configurations_cost_formatted": None,
            "baseline_configuration": per_config_costs[0]["name"] if per_config_costs else None,
            "strategy_comparisons": list(per_config_costs),
        }

    baseline = available_rows[0]
    base_cost = int(baseline["total_cost_cents"])
    total_all_cents = sum(int(row["total_cost_cents"]) for row in available_rows)

    comparisons: List[Dict[str, Any]] = []
    for row in per_config_costs:
        row_copy = dict(row)
        if row_copy.get("cost_available") and base_cost > 0:
            c_val = int(row_copy["total_cost_cents"])
            row_copy["cost_delta_vs_baseline_cents"] = c_val - base_cost
            row_copy["cost_ratio_vs_baseline"] = c_val / base_cost
        else:
            row_copy["cost_delta_vs_baseline_cents"] = None
            row_copy["cost_ratio_vs_baseline"] = None
        comparisons.append(row_copy)

    return {
        "lottery_code": lottery_code,
        "reference_datetime_utc": reference_datetime_utc,
        "cost_available": True,
        "cost_unavailable_reason": None,
        "tariff_applied": active_tariff.to_dict(),
        "total_all_configurations_cost_cents": total_all_cents,
        "total_all_configurations_cost_brl": total_all_cents / 100.0,
        "total_all_configurations_cost_formatted": format_brl_from_cents(total_all_cents),
        "baseline_configuration": baseline["name"],
        "strategy_comparisons": comparisons,
    }
