"""Contratos Pydantic estritos para o Motor Matemático LOTUS AI."""

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, model_validator


class TheoreticalProbabilityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    universe_size: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=0, le=1000)
    chosen_count: StrictInt = Field(..., ge=0, le=1000)

    @model_validator(mode="after")
    def validate_mathematical_bounds(self) -> "TheoreticalProbabilityRequest":
        cleaned_code = self.lottery_code.strip()
        if len(cleaned_code) < 2:
            raise ValueError("lottery_code deve conter ao menos 2 caracteres válidos.")
        self.lottery_code = cleaned_code
        if self.drawn_count > self.universe_size:
            raise ValueError("drawn_count deve ser <= universe_size.")
        if self.chosen_count > self.universe_size:
            raise ValueError("chosen_count deve ser <= universe_size.")
        return self


class PrizeTierInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hits: StrictInt = Field(..., ge=0, le=1000)
    tier_name: StrictStr = Field(..., min_length=1, max_length=80)
    tier_order: StrictInt = Field(..., ge=1, le=100)
    is_main_prize: StrictBool = False


class SpecializedProbabilityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    math_model_type: Literal[
        "hypergeometric_single_group",
        "multi_group_combinatorial",
        "positional_columns",
        "multi_extraction",
        "extra_field_combinatorial",
    ] = "hypergeometric_single_group"
    universe_size: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=0, le=1000)
    chosen_count: StrictInt = Field(..., ge=0, le=1000)
    min_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    max_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    prize_tiers: List[PrizeTierInput] = Field(default_factory=list)
    simple_bet_price_cents: Optional[StrictInt] = Field(default=None, ge=0, le=10_000_000)
    price_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    price_source: Optional[StrictStr] = Field(default=None, max_length=512)
    simple_games_count: Optional[StrictInt] = Field(default=None, ge=1, le=1_000_000)
    simple_bets: Optional[List[List[StrictInt]]] = Field(default=None, min_length=1, max_length=12)

    @model_validator(mode="after")
    def validate_bounds(self) -> "SpecializedProbabilityRequest":
        cleaned_code = self.lottery_code.strip()
        if len(cleaned_code) < 2:
            raise ValueError("lottery_code deve conter ao menos 2 caracteres válidos.")
        if cleaned_code == "generic-reference":
            raise ValueError("Modo genérico ('generic-reference') deve utilizar exclusivamente /v1/probabilities/theoretical.")
        self.lottery_code = cleaned_code

        if self.drawn_count > self.universe_size:
            raise ValueError("drawn_count deve ser <= universe_size.")
        if self.chosen_count > self.universe_size:
            raise ValueError("chosen_count deve ser <= universe_size.")

        eff_min = self.min_numbers_to_choose if self.min_numbers_to_choose is not None else self.chosen_count
        eff_max = self.max_numbers_to_choose if self.max_numbers_to_choose is not None else self.chosen_count

        if eff_max < eff_min:
            raise ValueError("max_numbers_to_choose deve ser >= min_numbers_to_choose.")
        if eff_max > self.universe_size:
            raise ValueError("max_numbers_to_choose deve ser <= universe_size.")
        if self.chosen_count < eff_min or self.chosen_count > eff_max:
            raise ValueError("chosen_count fora do intervalo [min_numbers_to_choose, max_numbers_to_choose].")

        seen_hits = set()
        seen_orders = set()
        seen_names = set()
        main_prize_count = 0
        for tier in self.prize_tiers:
            if tier.hits > self.drawn_count:
                raise ValueError(f"Faixa '{tier.tier_name}' possui hits={tier.hits} maior que drawn_count={self.drawn_count}.")
            if tier.hits in seen_hits:
                raise ValueError(f"Faixa de premiação duplicada para hits={tier.hits}.")
            seen_hits.add(tier.hits)

            if tier.tier_order in seen_orders:
                raise ValueError(f"Ordem de faixa duplicada: tier_order={tier.tier_order}.")
            seen_orders.add(tier.tier_order)

            norm_name = tier.tier_name.strip().lower()
            if not norm_name:
                raise ValueError("tier_name não pode ser vazio.")
            if norm_name in seen_names:
                raise ValueError(f"Nome de faixa de premiação duplicado: '{tier.tier_name}'.")
            seen_names.add(norm_name)

            if tier.is_main_prize:
                main_prize_count += 1

        if main_prize_count > 1:
            raise ValueError("Apenas uma faixa pode ser marcada como is_main_prize=True.")

        if self.simple_bets is not None:
            seen_bets = set()
            for idx, bet in enumerate(self.simple_bets):
                if len(bet) != self.drawn_count:
                    raise ValueError(
                        f"Aposta simples #{idx + 1} deve conter exatamente {self.drawn_count} dezenas (recebidas: {len(bet)})."
                    )
                for num in bet:
                    if num < 1 or num > self.universe_size:
                        raise ValueError(
                            f"Dezena {num} na aposta simples #{idx + 1} está fora do universo [1..{self.universe_size}]."
                        )
                if len(set(bet)) != len(bet):
                    raise ValueError(f"Aposta simples #{idx + 1} contém dezenas repetidas.")
                canonical = tuple(sorted(bet))
                if canonical in seen_bets:
                    raise ValueError(f"Aposta simples #{idx + 1} é duplicada; informe combinações distintas.")
                seen_bets.add(canonical)

            if self.simple_games_count is not None and self.simple_games_count != len(self.simple_bets):
                raise ValueError(
                    f"simple_games_count ({self.simple_games_count}) diverge da quantidade de combinações em simple_bets ({len(self.simple_bets)})."
                )

        return self


class HitProbabilityDetail(BaseModel):
    hits: int
    probability: float
    raw_numerator: str
    raw_denominator: str
    exact_numerator: str
    exact_denominator: str
    scientific_notation: str
    is_impossible: bool
    precision_classification: Literal["exact", "exact_rational_with_float_approximation"]


class TheoreticalProbabilityResponse(BaseModel):
    lottery_code: str
    universe_size: int
    drawn_count: int
    chosen_count: int
    total_combinations: str
    distribution_by_hits: Dict[str, HitProbabilityDetail]
    distribution_sum: float
    distribution_sum_tolerance: float
    axiom_notice: str
    execution_source: Literal["python_fastapi_engine"]
    engine_status: Literal["verified_combinatorics"]


class PlannedTaskContract(BaseModel):
    module: Literal["statistics", "simulations", "backtesting", "closing", "generator"]
    stage_target: str
    implemented: bool = False
    description: str
    required_libraries: list[str]
    input_schema: Dict[str, Any]
    output_schema: Optional[Dict[str, Any]] = None


# --- Contratos da Etapa 3: Laboratório Avançado de Combinações ---


class CombinationsAnalyzeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    math_model_type: Literal[
        "hypergeometric_single_group",
        "multi_group_combinatorial",
        "positional_columns",
        "multi_extraction",
        "extra_field_combinatorial",
    ] = "hypergeometric_single_group"
    universe_size: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=1, le=1000)
    chosen_count: StrictInt = Field(..., ge=1, le=1000)
    min_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    max_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    prize_tiers: List[PrizeTierInput] = Field(default_factory=list)
    simple_bet_price_cents: Optional[StrictInt] = Field(default=None, ge=0, le=10_000_000)
    price_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    price_source: Optional[StrictStr] = Field(default=None, max_length=512)
    fixed_numbers: List[StrictInt] = Field(default_factory=list)
    excluded_numbers: List[StrictInt] = Field(default_factory=list)
    variable_numbers: Optional[List[StrictInt]] = None
    desired_games_count: StrictInt = Field(default=1, ge=1, le=1_000_000)
    max_budget_cents: Optional[StrictInt] = Field(default=None, ge=0, le=1_000_000_000)
    bets: Optional[List[List[StrictInt]]] = Field(default=None, min_length=1, max_length=500)


class CombinationsCoverageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    math_model_type: Literal[
        "hypergeometric_single_group",
        "multi_group_combinatorial",
        "positional_columns",
        "multi_extraction",
        "extra_field_combinatorial",
    ] = "hypergeometric_single_group"
    universe_size: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=1, le=1000)
    chosen_count: StrictInt = Field(..., ge=1, le=1000)
    min_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    max_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    prize_tiers: List[PrizeTierInput] = Field(default_factory=list)
    bets: List[List[StrictInt]] = Field(..., min_length=1, max_length=500)
    target_subset_size: StrictInt = Field(..., ge=1, le=100)
    pool_numbers: Optional[List[StrictInt]] = None
    fixed_numbers: List[StrictInt] = Field(default_factory=list)
    excluded_numbers: List[StrictInt] = Field(default_factory=list)


class CombinationsGenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    math_model_type: Literal[
        "hypergeometric_single_group",
        "multi_group_combinatorial",
        "positional_columns",
        "multi_extraction",
        "extra_field_combinatorial",
    ] = "hypergeometric_single_group"
    universe_size: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=1, le=1000)
    chosen_count: StrictInt = Field(..., ge=1, le=1000)
    min_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    max_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    prize_tiers: List[PrizeTierInput] = Field(default_factory=list)
    simple_bet_price_cents: Optional[StrictInt] = Field(default=None, ge=0, le=10_000_000)
    price_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    price_source: Optional[StrictStr] = Field(default=None, max_length=512)
    fixed_numbers: List[StrictInt] = Field(default_factory=list)
    excluded_numbers: List[StrictInt] = Field(default_factory=list)
    variable_numbers: Optional[List[StrictInt]] = None
    desired_games_count: StrictInt = Field(default=10, ge=1, le=300)
    method: Literal[
        "exhaustive",
        "uniform_sampling",
        "coverage_heuristic",
        "combinatorial_search",
    ] = "uniform_sampling"
    coverage_target_t: Optional[StrictInt] = Field(default=None, ge=1, le=100)
    seed: Optional[StrictInt] = Field(default=None, ge=0, le=2_147_483_647)
    max_budget_cents: Optional[StrictInt] = Field(default=None, ge=0, le=1_000_000_000)
    min_even: Optional[StrictInt] = Field(default=None, ge=0, le=1000)
    max_even: Optional[StrictInt] = Field(default=None, ge=0, le=1000)
    min_sum: Optional[StrictInt] = Field(default=None, ge=0, le=100_000)
    max_sum: Optional[StrictInt] = Field(default=None, ge=0, le=100_000)
    max_consecutive: Optional[StrictInt] = Field(default=None, ge=1, le=1000)


class StrategySpecInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StrictStr = Field(..., min_length=1, max_length=80)
    chosen_count: StrictInt = Field(..., ge=1, le=1000)
    fixed_numbers: List[StrictInt] = Field(default_factory=list)
    excluded_numbers: List[StrictInt] = Field(default_factory=list)
    desired_games_count: StrictInt = Field(default=5, ge=1, le=300)
    method: Literal[
        "exhaustive",
        "uniform_sampling",
        "coverage_heuristic",
        "combinatorial_search",
    ] = "coverage_heuristic"
    coverage_target_t: Optional[StrictInt] = Field(default=None, ge=1, le=100)
    seed: Optional[StrictInt] = Field(default=None, ge=0, le=2_147_483_647)
    max_budget_cents: Optional[StrictInt] = Field(default=None, ge=0, le=1_000_000_000)
    bets: Optional[List[List[StrictInt]]] = Field(default=None, min_length=1, max_length=300)


class CombinationsCompareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    math_model_type: Literal[
        "hypergeometric_single_group",
        "multi_group_combinatorial",
        "positional_columns",
        "multi_extraction",
        "extra_field_combinatorial",
    ] = "hypergeometric_single_group"
    universe_size: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=1, le=1000)
    min_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    max_numbers_to_choose: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    prize_tiers: List[PrizeTierInput] = Field(default_factory=list)
    simple_bet_price_cents: Optional[StrictInt] = Field(default=None, ge=0, le=10_000_000)
    price_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    price_source: Optional[StrictStr] = Field(default=None, max_length=512)
    strategies: List[StrategySpecInput] = Field(..., min_length=1, max_length=5)


class MegaViradaGenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: Literal["mega-sena"] = "mega-sena"
    universe_size: Literal[60] = 60
    drawn_count: Literal[6] = 6
    chosen_count: Literal[6] = 6
    games_count: Literal[5] = 5
    seed: Optional[StrictInt] = Field(default=None, ge=0, le=2_147_483_647)
    simple_bet_price_cents: Optional[StrictInt] = Field(default=None, ge=0, le=10_000_000)
    price_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    price_source: Optional[StrictStr] = Field(default=None, max_length=512)


# --- Contratos da Etapa 4: Estatística Descritiva Histórica ---


class StatisticsContestItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    contest_number: StrictInt = Field(..., ge=1)
    draw_date: Optional[StrictStr] = Field(default=None, max_length=64)
    numbers: List[StrictInt] = Field(..., min_length=1, max_length=50)
    validation_status: StrictStr = Field(default="valid", max_length=32)
    source_name: Optional[StrictStr] = Field(default=None, max_length=160)


class StatisticsBaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    universe_min: StrictInt = Field(default=1, ge=0, le=1000)
    universe_max: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=1, le=100)
    period_label: StrictStr = Field(default="Histórico completo", min_length=1, max_length=120)
    total_available_contests: Optional[StrictInt] = Field(default=None, ge=0)
    missing_contests_count: StrictInt = Field(default=0, ge=0)
    dataset_version: Optional[StrictStr] = Field(default=None, max_length=128)
    last_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    source_summary: Optional[Dict[str, Any]] = None
    contests: List[StatisticsContestItem] = Field(default_factory=list, max_length=25_000)

    @model_validator(mode="after")
    def validate_universe_bounds(self) -> "StatisticsBaseRequest":
        if self.universe_max < self.universe_min:
            raise ValueError("universe_max deve ser >= universe_min.")
        universe_size = self.universe_max - self.universe_min + 1
        if self.drawn_count > universe_size:
            raise ValueError("drawn_count não pode exceder o tamanho do universo.")
        return self


class StatisticsFrequenciesRequest(StatisticsBaseRequest):
    sort_by: Literal["number_asc", "freq_desc", "freq_asc"] = "number_asc"


class StatisticsCooccurrencesRequest(StatisticsBaseRequest):
    focus_number: Optional[StrictInt] = Field(default=None, ge=0, le=1000)
    top_limit: StrictInt = Field(default=30, ge=1, le=100)
    include_triples: StrictBool = True


class StatisticsPeriodSliceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: StrictStr = Field(..., min_length=1, max_length=120)
    contests: List[StatisticsContestItem] = Field(default_factory=list, max_length=25_000)


class StatisticsComparePeriodsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    universe_min: StrictInt = Field(default=1, ge=0, le=1000)
    universe_max: StrictInt = Field(..., ge=1, le=1000)
    drawn_count: StrictInt = Field(..., ge=1, le=100)
    dataset_version: Optional[StrictStr] = Field(default=None, max_length=128)
    last_updated_at: Optional[StrictStr] = Field(default=None, max_length=64)
    periods: List[StatisticsPeriodSliceInput] = Field(..., min_length=2, max_length=4)

    @model_validator(mode="after")
    def validate_bounds(self) -> "StatisticsComparePeriodsRequest":
        if self.universe_max < self.universe_min:
            raise ValueError("universe_max deve ser >= universe_min.")
        universe_size = self.universe_max - self.universe_min + 1
        if self.drawn_count > universe_size:
            raise ValueError("drawn_count não pode exceder o tamanho do universo.")
        return self


# --- Contratos da Etapa 5.3: Monte Carlo e Laboratório de Cenários ---

from datetime import datetime, timezone  # noqa: E402
import re  # noqa: E402
from typing import Union  # noqa: E402
from pydantic import StrictFloat, field_validator  # noqa: E402

from ..monte_carlo.validation import (  # noqa: E402
    ALLOWED_CONFIDENCE_LEVELS,
    MAX_BATCH_SIZE,
    MAX_SEED_VALUE,
    MAX_SIMULATIONS,
    MIN_SIMULATIONS,
)
from ..scenario_lab.engine import MAX_SCENARIO_CONFIGURATIONS  # noqa: E402
from ..scenario_lab.tariffs import parse_utc_datetime  # noqa: E402

MAX_HTTP_OBSERVATION_POINTS = 12
DECIMAL_SEED_REGEX = re.compile(r"^(0|[1-9][0-9]{0,18})$")
SHA256_HEX_REGEX = re.compile(r"^[a-f0-9]{64}$")
ISO_8601_DATE_OR_DATETIME_REGEX = re.compile(
    r"^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})?)?$"
)


def parse_decimal_seed_to_int(value: Optional[str]) -> Optional[int]:
    """Valida string decimal não negativa de seed HTTP e converte para inteiro Python (0..2^63-1)."""
    if value is None:
        return None
    if not isinstance(value, str) or not DECIMAL_SEED_REGEX.fullmatch(value):
        raise ValueError(
            "seed deve ser uma string decimal inteira não negativa sem zeros à esquerda."
        )
    parsed = int(value)
    if parsed < 0 or parsed > MAX_SEED_VALUE:
        raise ValueError(f"seed deve estar entre 0 e {MAX_SEED_VALUE}.")
    return parsed


def _normalize_iso8601_utc(value: str, field_name: str) -> str:
    if not ISO_8601_DATE_OR_DATETIME_REGEX.fullmatch(value):
        raise ValueError(f"{field_name} deve estar em formato ISO 8601 válido.")

    try:
        dt: datetime = parse_utc_datetime(value)
    except ValueError as exc:
        raise ValueError(
            f"{field_name} contém data/hora ISO 8601 inválida: {exc}"
        ) from exc

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)

    return dt.isoformat()


def _validate_unique_configuration_names(
    configurations: List[Any],
) -> None:
    seen = set()
    for cfg in configurations:
        norm = cfg.name.strip().lower()
        if norm in seen:
            raise ValueError(f"Nome de configuração duplicado: '{cfg.name}'.")
        seen.add(norm)


def _validate_observation_points_list(
    points: Optional[List[int]],
    num_simulations: int,
) -> None:
    if points is None:
        return
    if len(points) > MAX_HTTP_OBSERVATION_POINTS:
        raise ValueError(
            f"observation_points aceita no máximo {MAX_HTTP_OBSERVATION_POINTS} pontos."
        )
    for pt in points:
        if pt < 1 or pt > num_simulations:
            raise ValueError(
                f"Ponto de observação {pt} deve estar entre 1 e num_simulations ({num_simulations})."
            )


class HttpErrorDetail(BaseModel):
    detail: StrictStr


class MonteCarloGameConfigurationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StrictStr = Field(..., min_length=1, max_length=100)
    chosen_count: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    reference_bet: Optional[List[StrictInt]] = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_fields(self) -> "MonteCarloGameConfigurationInput":
        cleaned_name = self.name.strip()
        if not cleaned_name:
            raise ValueError("name não pode ser vazio.")
        self.name = cleaned_name
        if self.chosen_count is None and self.reference_bet is None:
            raise ValueError("Informe chosen_count e/ou reference_bet na configuração.")
        if (
            self.chosen_count is not None
            and self.reference_bet is not None
            and self.chosen_count != len(self.reference_bet)
        ):
            raise ValueError(
                f"chosen_count ({self.chosen_count}) diverge do tamanho de reference_bet ({len(self.reference_bet)})."
            )
        return self


class ScenarioConfigurationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StrictStr = Field(..., min_length=1, max_length=100)
    chosen_count: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    reference_bet: Optional[List[StrictInt]] = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_fields(self) -> "ScenarioConfigurationInput":
        cleaned_name = self.name.strip()
        if not cleaned_name:
            raise ValueError("name não pode ser vazio.")
        self.name = cleaned_name
        if self.chosen_count is None and self.reference_bet is None:
            raise ValueError("Informe chosen_count e/ou reference_bet na configuração.")
        if (
            self.chosen_count is not None
            and self.reference_bet is not None
            and self.chosen_count != len(self.reference_bet)
        ):
            raise ValueError(
                f"chosen_count ({self.chosen_count}) diverge do tamanho de reference_bet ({len(self.reference_bet)})."
            )
        return self


class VerifiedTariffRecordInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    version_number: StrictInt = Field(..., ge=1)
    simple_bet_price_cents: Optional[StrictInt] = Field(default=None, ge=0)
    valid_from: StrictStr = Field(..., min_length=10, max_length=64)
    valid_to: Optional[StrictStr] = Field(default=None, min_length=10, max_length=64)
    official_source: StrictStr = Field(..., min_length=1, max_length=500)
    source_url: Optional[StrictStr] = Field(default=None, max_length=1000)
    is_verified: StrictBool
    notes: StrictStr = Field(default="", max_length=1000)

    @field_validator("lottery_code")
    @classmethod
    def validate_lottery_code(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if len(cleaned) < 2:
            raise ValueError("lottery_code no registro tarifário deve conter ao menos 2 caracteres.")
        return cleaned

    @field_validator("valid_from")
    @classmethod
    def validate_valid_from(cls, v: str) -> str:
        return _normalize_iso8601_utc(v, "valid_from")

    @field_validator("valid_to")
    @classmethod
    def validate_valid_to(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _normalize_iso8601_utc(v, "valid_to")

    @model_validator(mode="after")
    def validate_validity_window(self) -> "VerifiedTariffRecordInput":
        if self.valid_to is not None:
            from_dt = parse_utc_datetime(self.valid_from)
            to_dt = parse_utc_datetime(self.valid_to)
            if to_dt <= from_dt:
                raise ValueError("valid_to deve ser estritamente posterior a valid_from.")
        return self


class MonteCarloSimulateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    num_simulations: StrictInt = Field(..., ge=MIN_SIMULATIONS, le=MAX_SIMULATIONS)
    batch_size: Optional[StrictInt] = Field(default=None, ge=1, le=MAX_BATCH_SIZE)
    seed: Optional[StrictStr] = Field(default=None, min_length=1, max_length=19)
    chosen_count: Optional[StrictInt] = Field(default=None, ge=1, le=1000)
    reference_bet: Optional[List[StrictInt]] = Field(default=None, min_length=1, max_length=100)
    consider_order: StrictBool = False
    confidence_level: Union[StrictFloat, StrictInt] = 0.95
    observation_points: Optional[List[StrictInt]] = Field(
        default=None, min_length=1, max_length=MAX_HTTP_OBSERVATION_POINTS
    )
    track_memory: StrictBool = False

    @field_validator("lottery_code")
    @classmethod
    def validate_lottery_code(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if len(cleaned) < 2:
            raise ValueError("lottery_code deve conter ao menos 2 caracteres válidos.")
        return cleaned

    @field_validator("seed")
    @classmethod
    def validate_seed(cls, v: Optional[str]) -> Optional[str]:
        parse_decimal_seed_to_int(v)
        return v

    @field_validator("confidence_level")
    @classmethod
    def validate_confidence(cls, v: Union[float, int]) -> float:
        val = float(v)
        if not any(abs(val - allowed) < 1e-9 for allowed in ALLOWED_CONFIDENCE_LEVELS):
            raise ValueError(f"confidence_level deve ser um de {ALLOWED_CONFIDENCE_LEVELS}.")
        return val

    @model_validator(mode="after")
    def validate_cross_fields(self) -> "MonteCarloSimulateRequest":
        _validate_observation_points_list(self.observation_points, self.num_simulations)
        if (
            self.chosen_count is not None
            and self.reference_bet is not None
            and self.chosen_count != len(self.reference_bet)
        ):
            raise ValueError(
                f"chosen_count ({self.chosen_count}) diverge do tamanho de reference_bet ({len(self.reference_bet)})."
            )
        return self


class MonteCarloCompareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    configurations: List[MonteCarloGameConfigurationInput] = Field(
        ..., min_length=1, max_length=MAX_SCENARIO_CONFIGURATIONS
    )
    num_simulations: StrictInt = Field(..., ge=MIN_SIMULATIONS, le=MAX_SIMULATIONS)
    batch_size: Optional[StrictInt] = Field(default=None, ge=1, le=MAX_BATCH_SIZE)
    seed: Optional[StrictStr] = Field(default=None, min_length=1, max_length=19)
    confidence_level: Union[StrictFloat, StrictInt] = 0.95
    observation_points: Optional[List[StrictInt]] = Field(
        default=None, min_length=1, max_length=MAX_HTTP_OBSERVATION_POINTS
    )
    independent_streams: StrictBool = False
    track_memory: StrictBool = False

    @field_validator("lottery_code")
    @classmethod
    def validate_lottery_code(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if len(cleaned) < 2:
            raise ValueError("lottery_code deve conter ao menos 2 caracteres válidos.")
        return cleaned

    @field_validator("seed")
    @classmethod
    def validate_seed(cls, v: Optional[str]) -> Optional[str]:
        parse_decimal_seed_to_int(v)
        return v

    @field_validator("confidence_level")
    @classmethod
    def validate_confidence(cls, v: Union[float, int]) -> float:
        val = float(v)
        if not any(abs(val - allowed) < 1e-9 for allowed in ALLOWED_CONFIDENCE_LEVELS):
            raise ValueError(f"confidence_level deve ser um de {ALLOWED_CONFIDENCE_LEVELS}.")
        return val

    @model_validator(mode="after")
    def validate_cross_fields(self) -> "MonteCarloCompareRequest":
        _validate_unique_configuration_names(self.configurations)
        _validate_observation_points_list(self.observation_points, self.num_simulations)
        return self


class ScenarioCompareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lottery_code: StrictStr = Field(..., min_length=2, max_length=64)
    configurations: List[ScenarioConfigurationInput] = Field(
        ..., min_length=1, max_length=MAX_SCENARIO_CONFIGURATIONS
    )
    num_simulations: StrictInt = Field(..., ge=MIN_SIMULATIONS, le=MAX_SIMULATIONS)
    batch_size: Optional[StrictInt] = Field(default=None, ge=1, le=MAX_BATCH_SIZE)
    seed: Optional[StrictStr] = Field(default=None, min_length=1, max_length=19)
    confidence_level: Union[StrictFloat, StrictInt] = 0.95
    observation_points: Optional[List[StrictInt]] = Field(
        default=None, min_length=1, max_length=MAX_HTTP_OBSERVATION_POINTS
    )
    independent_streams: StrictBool = False
    reference_date: Optional[StrictStr] = Field(default=None, min_length=10, max_length=64)
    tariff_records: List[VerifiedTariffRecordInput] = Field(..., max_length=100)
    track_memory: StrictBool = False

    @field_validator("lottery_code")
    @classmethod
    def validate_lottery_code(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if len(cleaned) < 2:
            raise ValueError("lottery_code deve conter ao menos 2 caracteres válidos.")
        return cleaned

    @field_validator("seed")
    @classmethod
    def validate_seed(cls, v: Optional[str]) -> Optional[str]:
        parse_decimal_seed_to_int(v)
        return v

    @field_validator("reference_date")
    @classmethod
    def validate_reference_date(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _normalize_iso8601_utc(v, "reference_date")

    @field_validator("confidence_level")
    @classmethod
    def validate_confidence(cls, v: Union[float, int]) -> float:
        val = float(v)
        if not any(abs(val - allowed) < 1e-9 for allowed in ALLOWED_CONFIDENCE_LEVELS):
            raise ValueError(f"confidence_level deve ser um de {ALLOWED_CONFIDENCE_LEVELS}.")
        return val

    @model_validator(mode="after")
    def validate_cross_fields(self) -> "ScenarioCompareRequest":
        _validate_unique_configuration_names(self.configurations)
        _validate_observation_points_list(self.observation_points, self.num_simulations)
        return self


def _serialize_decimal_seed(value: Any, field_name: str) -> str:
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise ValueError(f"{field_name} inválido na serialização HTTP.")
    text = str(value)
    parse_decimal_seed_to_int(text)
    return text


def _assert_sha256_hex(value: Any, field_name: str) -> str:
    if not isinstance(value, str) or not SHA256_HEX_REGEX.fullmatch(value):
        raise ValueError(f"{field_name} deve ser hash SHA-256 hexadecimal de 64 caracteres.")
    return value


class MonteCarloSimulateMetadataResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    execution_id: StrictStr
    lottery_code: StrictStr
    num_simulations: StrictInt
    batch_size: StrictInt
    batches_executed: StrictInt
    seed: StrictStr
    seed_auto_generated: StrictBool
    executed_at_utc: StrictStr
    engine_version: StrictStr
    python_version: StrictStr
    python_implementation: StrictStr
    rng_algorithm: StrictStr
    rng_generator_id: StrictStr
    config: Dict[str, Any]
    mathematical_parameters: Dict[str, Any]
    reproducibility_signature: StrictStr

    @field_validator("seed")
    @classmethod
    def validate_seed_text(cls, v: str) -> str:
        return _serialize_decimal_seed(v, "metadata.seed")

    @field_validator("reproducibility_signature")
    @classmethod
    def validate_sig(cls, v: str) -> str:
        return _assert_sha256_hex(v, "metadata.reproducibility_signature")


class MonteCarloSimulateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    execution_source: Literal["python_fastapi_engine"] = "python_fastapi_engine"
    metadata: MonteCarloSimulateMetadataResponse
    number_frequencies: List[Dict[str, Any]]
    positional_frequencies: Optional[List[Dict[str, Any]]] = None
    parity_distribution: List[Dict[str, Any]]
    sum_statistics: Dict[str, Any]
    even_count_statistics: Dict[str, Any]
    hit_distribution: Optional[List[Dict[str, Any]]] = None
    hit_statistics: Optional[Dict[str, Any]] = None
    theoretical_comparison: Optional[Dict[str, Any]] = None
    convergence_report: Dict[str, Any]


class MonteCarloDerivedSeedResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    config_index: StrictInt
    name: StrictStr
    derived_seed: StrictStr
    derivation_method: StrictStr
    domain: StrictStr

    @field_validator("derived_seed")
    @classmethod
    def validate_derived_seed(cls, v: str) -> str:
        return _serialize_decimal_seed(v, "derived_seeds.derived_seed")


class MonteCarloCompareEntryResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    configuration: Dict[str, Any]
    execution_id: StrictStr
    seed_used: StrictStr
    seed_derivation_method: StrictStr
    reproducibility_signature: StrictStr
    hit_statistics: Dict[str, Any]
    hit_distribution: List[Dict[str, Any]]
    theoretical_comparison: Dict[str, Any]

    @field_validator("seed_used")
    @classmethod
    def validate_seed_used(cls, v: str) -> str:
        return _serialize_decimal_seed(v, "configurations.seed_used")

    @field_validator("reproducibility_signature")
    @classmethod
    def validate_sig(cls, v: str) -> str:
        return _assert_sha256_hex(v, "configurations.reproducibility_signature")


class MonteCarloCompareResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    execution_source: Literal["python_fastapi_engine"] = "python_fastapi_engine"
    comparison_id: StrictStr
    lottery_code: StrictStr
    num_simulations: StrictInt
    batch_size: StrictInt
    seed: StrictStr
    same_draw_stream_for_comparison: StrictBool
    comparison_methodology: StrictStr
    seed_derivation_method: StrictStr
    derived_seeds: List[MonteCarloDerivedSeedResponse]
    executed_at_utc: StrictStr
    engine_version: StrictStr
    python_version: StrictStr
    python_implementation: StrictStr
    rng_algorithm: StrictStr
    rng_generator_id: StrictStr
    configurations: List[MonteCarloCompareEntryResponse]

    @field_validator("seed")
    @classmethod
    def validate_seed_text(cls, v: str) -> str:
        return _serialize_decimal_seed(v, "seed")


class ScenarioIndividualResultResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    name: StrictStr
    lottery_code: StrictStr
    chosen_count: StrictInt
    execution_id: StrictStr
    seed_used: StrictStr
    seed_derivation_method: StrictStr
    reproducibility_signature: StrictStr
    hit_statistics: Dict[str, Any]
    hit_distribution: List[Dict[str, Any]]
    theoretical_comparison: Dict[str, Any]
    combinatorial_coverage: Dict[str, Any]
    cost_analysis: Dict[str, Any]

    @field_validator("seed_used")
    @classmethod
    def validate_seed_used(cls, v: str) -> str:
        return _serialize_decimal_seed(v, "individual_results.seed_used")

    @field_validator("reproducibility_signature")
    @classmethod
    def validate_sig(cls, v: str) -> str:
        return _assert_sha256_hex(v, "individual_results.reproducibility_signature")


class ScenarioCompareResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    execution_source: Literal["python_fastapi_engine"] = "python_fastapi_engine"
    comparison_id: StrictStr
    lottery_code: StrictStr
    num_simulations: StrictInt
    batch_size: StrictInt
    base_seed: StrictStr
    seed_auto_generated: StrictBool
    derived_seeds: List[MonteCarloDerivedSeedResponse]
    comparison_methodology: StrictStr
    same_draw_stream_for_comparison: StrictBool
    seed_derivation_method: StrictStr
    engine_version: StrictStr
    scenario_lab_version: StrictStr
    python_version: StrictStr
    python_implementation: StrictStr
    rng_algorithm: StrictStr
    rng_generator_id: StrictStr
    executed_at_utc: StrictStr
    reproducibility_signature: StrictStr
    individual_results: List[ScenarioIndividualResultResponse]
    coverage_analysis: Dict[str, Any]
    overlap_analysis: Dict[str, Any]
    cost_analysis: Dict[str, Any]
    theoretical_and_simulated_comparison: List[Dict[str, Any]]
    methodological_notices: Dict[str, StrictStr]

    @field_validator("base_seed")
    @classmethod
    def validate_base_seed(cls, v: str) -> str:
        return _serialize_decimal_seed(v, "base_seed")

    @field_validator("reproducibility_signature")
    @classmethod
    def validate_sig(cls, v: str) -> str:
        return _assert_sha256_hex(v, "reproducibility_signature")


def serialize_monte_carlo_simulate_response(raw: Dict[str, Any]) -> MonteCarloSimulateResponse:
    payload = dict(raw)
    meta = dict(payload.get("metadata", {}))
    meta["seed"] = _serialize_decimal_seed(meta.get("seed"), "metadata.seed")
    cfg = dict(meta.get("config", {}))
    if "seed" in cfg and cfg["seed"] is not None:
        cfg["seed"] = _serialize_decimal_seed(cfg["seed"], "metadata.config.seed")
    meta["config"] = cfg
    payload["metadata"] = meta
    payload["execution_source"] = "python_fastapi_engine"
    return MonteCarloSimulateResponse(**payload)


def serialize_monte_carlo_compare_response(raw: Dict[str, Any]) -> MonteCarloCompareResponse:
    payload = dict(raw)
    payload["seed"] = _serialize_decimal_seed(payload.get("seed"), "seed")
    payload["derived_seeds"] = [
        {
            **item,
            "derived_seed": _serialize_decimal_seed(item.get("derived_seed"), "derived_seed"),
        }
        for item in payload.get("derived_seeds", [])
    ]
    payload["configurations"] = [
        {
            **item,
            "seed_used": _serialize_decimal_seed(item.get("seed_used"), "seed_used"),
        }
        for item in payload.get("configurations", [])
    ]
    payload["execution_source"] = "python_fastapi_engine"
    return MonteCarloCompareResponse(**payload)


def serialize_scenario_compare_response(raw: Dict[str, Any]) -> ScenarioCompareResponse:
    payload = dict(raw)
    payload["base_seed"] = _serialize_decimal_seed(payload.get("base_seed"), "base_seed")
    payload["derived_seeds"] = [
        {
            **item,
            "derived_seed": _serialize_decimal_seed(item.get("derived_seed"), "derived_seed"),
        }
        for item in payload.get("derived_seeds", [])
    ]
    payload["individual_results"] = [
        {
            **item,
            "seed_used": _serialize_decimal_seed(item.get("seed_used"), "seed_used"),
        }
        for item in payload.get("individual_results", [])
    ]
    payload["execution_source"] = "python_fastapi_engine"
    return ScenarioCompareResponse(**payload)

