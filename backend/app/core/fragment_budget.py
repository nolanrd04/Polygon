"""
Fragment economy, server side. Mirrors frontend/src/game/systems/FragmentBudget.ts
(prices, conversion, auto-convert order) plus the wave plan the client spawns from.
The server is the source of truth: it rolls each wave's plan and pays planned kills
from it. The reasoning behind the numbers lives in frontend/documentation/DIFFICULTY.md.
"""

import math
import random
from typing import Dict, List, Optional, TypedDict

from app.core.difficulty.base import Difficulty
from app.core.enemy_data import get_enemy_fragment_weight

Wallet = Dict[str, int]


class FragmentPrice(TypedDict):
    tier: str
    amount: int


class ConversionStep(TypedDict):
    from_tier: str
    amount: int
    cost: int


TIERS: tuple = ("common", "uncommon", "rare", "epic", "legendary")
WORTH: Dict[str, int] = {"common": 1, "uncommon": 5, "rare": 25, "epic": 100, "legendary": 400}
REROLL_PRICE: FragmentPrice = {"tier": "common", "amount": 50}

# Converting up costs 6/5 of a fragment's worth (a flat 20% penalty).
UP_PENALTY_NUMERATOR = 6
UP_PENALTY_DENOMINATOR = 5

BONUS_SHARE = 0.1
STARTING_FRAGMENT_VALUE = 3500
STARTING_TIERS = ("common", "uncommon", "rare")
ENEMY_WEIGHT_JITTER_MIN = 0.8
ENEMY_WEIGHT_JITTER_MAX = 1.2
COMMONS_PER_OLD_POINT = 50


def empty_wallet() -> Wallet:
    return {tier: 0 for tier in TIERS}


def normalize_wallet(counts: Optional[Dict[str, int]]) -> Wallet:
    """Every tier present, whole and non-negative."""
    counts = counts or {}
    return {tier: max(0, int(counts.get(tier, 0))) for tier in TIERS}


def add_wallets(a: Wallet, b: Wallet) -> Wallet:
    return {tier: a.get(tier, 0) + b.get(tier, 0) for tier in TIERS}


def wallet_value(wallet: Wallet) -> int:
    return sum(wallet.get(tier, 0) * WORTH[tier] for tier in TIERS)


def points_to_fragments(points: int) -> Wallet:
    """Old saves stored one currency: points."""
    return {**empty_wallet(), "common": max(0, int(points)) * COMMONS_PER_OLD_POINT}


def can_afford(wallet: Wallet, price: FragmentPrice) -> bool:
    return wallet[price["tier"]] >= price["amount"]


def spend(wallet: Wallet, price: FragmentPrice) -> Wallet:
    return {**wallet, price["tier"]: wallet[price["tier"]] - price["amount"]}


def _is_up(from_tier: str, to_tier: str) -> bool:
    return WORTH[to_tier] > WORTH[from_tier]


def conversion_cost(from_tier: str, to_tier: str, amount: int) -> int:
    """Down is free of penalty, up costs 20% more. Rounded up once on the total."""
    numerator = amount * WORTH[to_tier] * (UP_PENALTY_NUMERATOR if _is_up(from_tier, to_tier) else UP_PENALTY_DENOMINATOR)
    denominator = WORTH[from_tier] * UP_PENALTY_DENOMINATOR
    return -(-numerator // denominator)


def conversion_step(from_tier: str, to_tier: str) -> int:
    """Smallest amount of to_tier one conversion makes: down yields whole batches."""
    return 1 if _is_up(from_tier, to_tier) else WORTH[from_tier] // WORTH[to_tier]


def max_conversion(wallet: Wallet, from_tier: str, to_tier: str) -> int:
    if _is_up(from_tier, to_tier):
        numerator = wallet[from_tier] * WORTH[from_tier] * UP_PENALTY_DENOMINATOR
        return numerator // (WORTH[to_tier] * UP_PENALTY_NUMERATOR)
    return wallet[from_tier] * conversion_step(from_tier, to_tier)


def convert(wallet: Wallet, from_tier: str, to_tier: str, amount: int) -> Optional[Wallet]:
    """The wallet after converting, or None if the conversion isn't valid or affordable."""
    if from_tier not in WORTH or to_tier not in WORTH or from_tier == to_tier:
        return None
    if not isinstance(amount, int) or isinstance(amount, bool) or amount <= 0:
        return None
    if amount % conversion_step(from_tier, to_tier) != 0:
        return None
    cost = conversion_cost(from_tier, to_tier, amount)
    if cost > wallet[from_tier]:
        return None
    return {**wallet, from_tier: wallet[from_tier] - cost, to_tier: wallet[to_tier] + amount}


def auto_conversion_sources(tier: str) -> List[str]:
    """Higher tiers first, closest above the price first; then lower tiers, rarest first."""
    index = TIERS.index(tier)
    return list(TIERS[index + 1:]) + list(reversed(TIERS[:index]))


def plan_auto_conversion(wallet: Wallet, price: FragmentPrice) -> Optional[List[ConversionStep]]:
    """Conversions that cover the price. Empty when the wallet already does, None when nothing can."""
    tier = price["tier"]
    missing = price["amount"] - wallet[tier]
    if missing <= 0:
        return []

    steps: List[ConversionStep] = []
    for from_tier in auto_conversion_sources(tier):
        if missing <= 0:
            break
        step = conversion_step(from_tier, tier)
        amount = min(max_conversion(wallet, from_tier, tier), -(-missing // step) * step)
        if amount == 0:
            continue
        steps.append({"from_tier": from_tier, "amount": amount, "cost": conversion_cost(from_tier, tier, amount)})
        missing -= amount
    return None if missing > 0 else steps


def plan_payment(wallet: Wallet, price: FragmentPrice, auto_convert: bool) -> Optional[List[ConversionStep]]:
    """Auto-convert only when the player has it on, else the price's own tier only."""
    if auto_convert:
        return plan_auto_conversion(wallet, price)
    return [] if can_afford(wallet, price) else None


def apply_payment(wallet: Wallet, price: FragmentPrice, steps: List[ConversionStep]) -> Optional[Wallet]:
    current = wallet
    for step in steps:
        current = convert(current, step["from_tier"], price["tier"], step["amount"])
        if current is None:
            return None
    return spend(current, price) if can_afford(current, price) else None


def _round_by_chance(value: float) -> int:
    """2.04 becomes 2, or 3 on a 4% roll. Plain rounding would mean rare tiers never appear."""
    whole = math.floor(value)
    return whole + (1 if random.random() < value - whole else 0)


def roll_wave_budget(difficulty: Difficulty, wave: int) -> tuple[Wallet, Wallet]:
    """(enemies, bonus) for one wave."""
    value = difficulty.get_fragment_value(wave)
    split = difficulty.get_fragment_value_split(wave)
    enemies, bonus = empty_wallet(), empty_wallet()
    for tier in TIERS:
        total = _round_by_chance(value * split.get(tier, 0) / WORTH[tier])
        bonus[tier] = _round_by_chance(total * BONUS_SHARE)
        enemies[tier] = total - bonus[tier]
    return enemies, bonus


def _select_weighted_spawn(weights: List[Dict]) -> str:
    """Mirrors WaveManager.selectWeightedRandom."""
    roll = random.random() * sum(w["weight"] for w in weights)
    for entry in weights:
        roll -= entry["weight"]
        if roll <= 0:
            return entry["type"]
    return weights[0]["type"]


def distribute_fragments(counts: Wallet, type_ids: List[str]) -> List[Wallet]:
    """Every fragment goes to one planned enemy, by class weight x a 0.8-1.2 per-enemy multiplier."""
    drops = [empty_wallet() for _ in type_ids]
    if not type_ids:
        return drops

    jitter = ENEMY_WEIGHT_JITTER_MAX - ENEMY_WEIGHT_JITTER_MIN
    weights = [get_enemy_fragment_weight(t) * (ENEMY_WEIGHT_JITTER_MIN + random.random() * jitter) for t in type_ids]
    total_weight = sum(weights)
    for tier in TIERS:
        for _ in range(counts[tier]):
            roll = random.random() * total_weight
            index = 0
            while index < len(weights) - 1 and roll >= weights[index]:
                roll -= weights[index]
                index += 1
            drops[index][tier] += 1
    return drops


def plan_wave(difficulty: Difficulty, wave: int) -> Dict:
    """
    The whole wave up front: regular spawns, scheduled bosses and the bonus.
    A planned enemy's index is its position in spawns + bosses.
    """
    boss_types = difficulty.get_scheduled_boss_spawns(wave) or []
    enemy_count = difficulty.get_enemy_count(wave)
    # Boss waves halve the regular pool; the boss spawns in addition.
    regular_count = enemy_count // 2 if boss_types else enemy_count
    weights = difficulty.get_spawn_weights(wave)
    regular_types = [_select_weighted_spawn(weights) for _ in range(regular_count)]

    enemies, bonus = roll_wave_budget(difficulty, wave)
    drops = distribute_fragments(enemies, regular_types + list(boss_types))
    return {
        "wave": wave,
        "spawns": [{"type": t, "fragments": drops[i]} for i, t in enumerate(regular_types)],
        "bosses": [{"type": t, "fragments": drops[regular_count + i]} for i, t in enumerate(boss_types)],
        "bonus": bonus,
    }


def roll_starting_fragments(difficulty: Difficulty) -> Wallet:
    """Commons/uncommons/rares using wave 1's mix, until exactly STARTING_FRAGMENT_VALUE."""
    split = difficulty.get_fragment_value_split(1)
    wallet = empty_wallet()
    remaining = STARTING_FRAGMENT_VALUE
    while remaining > 0:
        # Tiers that would overshoot drop out, so the roll falls to a cheaper one.
        tiers = [t for t in STARTING_TIERS if WORTH[t] <= remaining]
        chances = [split.get(t, 0) / WORTH[t] for t in tiers]
        roll = random.random() * sum(chances)
        index = 0
        while index < len(tiers) - 1 and roll >= chances[index]:
            roll -= chances[index]
            index += 1
        wallet[tiers[index]] += 1
        remaining -= WORTH[tiers[index]]
    return wallet