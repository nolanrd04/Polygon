from typing import List, Dict, Any, Optional
from datetime import datetime
from pydantic import Field, BaseModel, field_validator
from app.models.base import BaseMongoModel, PyObjectId


class OfferedUpgrade(BaseModel):
    """Tracks an offered upgrade and whether it's been purchased"""
    id: str = Field(..., description="Upgrade ID")
    purchased: bool = Field(default=False, description="Whether player purchased this upgrade")
    discounted: bool = Field(default=False, description="Whether this offer rolled the discount")

    @classmethod
    def from_string(cls, upgrade_id: str) -> "OfferedUpgrade":
        """Create OfferedUpgrade from old string format"""
        return cls(id=upgrade_id, purchased=False)


class FragmentPriceRecord(BaseModel):
    """A price in one tier (see app.core.fragment_budget.FragmentPrice)."""
    tier: str
    amount: int = Field(..., ge=0)


class ConversionRecord(BaseModel):
    """One auto-convert step: `cost` of from_tier became `amount` of the price's tier."""
    from_tier: str
    amount: int = Field(..., ge=0)
    cost: int = Field(..., ge=0)


class UpgradeEntry(BaseModel):
    """Tracks an upgrade purchase with timestamp for ordering"""
    upgrade_id: str = Field(..., description="Upgrade ID")
    purchased_at: int = Field(..., description="Timestamp of purchase (ms)")
    wave_number: int = Field(..., description="Wave when purchased")
    # A plain int is a points price from before fragments.
    cost_paid: FragmentPriceRecord | int | None = Field(default=None, description="Price after any discount; None on free grants")
    conversions: List[ConversionRecord] = Field(default_factory=list, description="Auto-convert steps this purchase made")


class PlannedEnemy(BaseModel):
    type: str
    fragments: Dict[str, int]


class WavePlan(BaseModel):
    """
    A wave rolled up front by the server (app.core.fragment_budget.plan_wave).
    A planned enemy's index is its position in spawns + bosses.
    """
    wave: int = Field(..., ge=1)
    spawns: List[PlannedEnemy] = Field(default_factory=list)
    bosses: List[PlannedEnemy] = Field(default_factory=list)
    bonus: Dict[str, int] = Field(default_factory=dict)

    def entries(self) -> List[PlannedEnemy]:
        return self.spawns + self.bosses


class DeathFrozenState(BaseModel):
    """Frozen game state at moment of death - immutable once set"""
    frozen_at: int = Field(..., description="Timestamp of death (ms)")
    waves_completed: int = Field(..., description="Waves completed at death")
    enemies_killed: int = Field(..., description="Enemies killed at death")
    time_survived: int = Field(..., description="Seconds survived")
    points_at_death: int = Field(default=0, description="Legacy: points at death, before fragments")
    fragments_at_death: Optional[Dict[str, int]] = Field(default=None, description="Wallet at death")


class GameSave(BaseMongoModel):
    """
    Game save model for storing current run progress - one save per user.
    This is temporary data that gets deleted when starting a new game.
    All permanent stats are stored in PlayerStats.

    MODULAR SAVE CATEGORIES:
    1. Game Stats (wave, kills, seed) - frozen on death
    2. Fragments - persists after death
    3. Upgrades - ordered purchase history, persists after death
    4. Death State - frozen at death, immutable
    5. Player State - health, speed, etc.
    """

    user_id: PyObjectId = Field(...)

    # ==========================================
    # GAME STATS (frozen on death)
    # ==========================================
    current_wave: int = Field(default=1, ge=1)
    current_kills: int = Field(default=0, ge=0)
    seed: int = Field(...)
    time_survived: int = Field(default=0, ge=0, description="Seconds since game start")
    difficulty_id: str = Field(default="normal", description="Active difficulty (see app.core.difficulty)")

    # ==========================================
    # FRAGMENTS (persists after death)
    # ==========================================
    # None on a save from before fragments; start_wave converts its points.
    fragments: Optional[Dict[str, int]] = Field(default=None)
    # Legacy currency, read only for that conversion.
    current_points: int = Field(default=0, ge=0)

    # The current wave's server-rolled plan, reused on a reload.
    wave_plan: Optional[WavePlan] = Field(default=None)

    @property
    def wallet(self) -> Dict[str, int]:
        from app.core.fragment_budget import normalize_wallet, points_to_fragments
        if self.fragments is None:
            return points_to_fragments(self.current_points)
        return normalize_wallet(self.fragments)

    # ==========================================
    # UPGRADES (ordered, persists after death)
    # ==========================================
    # New: Ordered upgrade history with timestamps
    upgrade_history: List[UpgradeEntry] = Field(default_factory=list)

    # Legacy: Keep for backward compatibility during migration
    current_upgrades: List[str] = Field(default_factory=list)

    # Upgrades currently offered (for preventing reroll exploit)
    offered_upgrades: List[OfferedUpgrade] = Field(default_factory=list)

    # Bundle-grant allowance the last completed wave left unspent (see
    # WaveService.collect_upgrade_bundle) - copied onto the next wave's token
    # so bundles left lying on the ground still have room to be granted.
    bundle_grant_carryover: int = Field(default=0, ge=0)

    # Bundle pickups made between waves are written here at pickup time, so a
    # reload keeps them. start_wave copies both onto the new token; the wave's
    # completion (or death) clears them. Buffs are the rolled
    # {buff, duration, stats}, held until the wave starts.
    intermission_bundles_granted: int = Field(default=0, ge=0)
    pending_bundle_buffs: List[Dict[str, Any]] = Field(default_factory=list)

    @field_validator('offered_upgrades', mode='before')
    @classmethod
    def convert_offered_upgrades(cls, v):
        """Convert old string format to new OfferedUpgrade objects"""
        if not v:
            return []

        if isinstance(v, list) and len(v) > 0:
            first_item = v[0]
            # Old format: list of strings
            if isinstance(first_item, str):
                return [OfferedUpgrade(id=upgrade_id, purchased=False) for upgrade_id in v]
            # New format: list of dicts or OfferedUpgrade objects
            elif isinstance(first_item, dict):
                return [OfferedUpgrade(**item) if isinstance(item, dict) else item for item in v]

        return v

    # ==========================================
    # PLAYER STATE (computed from upgrades)
    # ==========================================
    current_health: float = Field(default=100, ge=0)
    current_max_health: float = Field(default=100, ge=1)
    current_speed: int = Field(default=200, ge=0)
    current_polygon_sides: int = Field(default=3, ge=3, le=12)
    unlocked_attacks: List[str] = Field(default_factory=lambda: ["bullet"])
    current_attack_type: str = Field(default="bullet")

    # ==========================================
    # DEATH STATE (null if alive, immutable once set)
    # ==========================================
    death_state: Optional[DeathFrozenState] = Field(default=None)

    # Legacy: Keep for backward compatibility
    game_over: bool = Field(default=False)

    # ==========================================
    # META
    # ==========================================
    last_saved_at: Optional[datetime] = Field(default=None)

    @property
    def can_continue(self) -> bool:
        """Check if player can continue this save (not dead)"""
        return self.death_state is None and not self.game_over

    class Config(BaseMongoModel.Config):
        json_schema_extra = {
            "example": {
                "user_id": "507f1f77bcf86cd799439011",
                "current_wave": 5,
                "fragments": {"common": 900, "uncommon": 80, "rare": 6, "epic": 0, "legendary": 0},
                "seed": 12345,
                "current_health": 120,
                "current_max_health": 120,
                "current_speed": 220,
                "current_polygon_sides": 4,
                "current_kills": 50,
                "upgrade_history": [
                    {"upgrade_id": "health_1", "purchased_at": 1234567890000, "wave_number": 1},
                    {"upgrade_id": "speed_1", "purchased_at": 1234567900000, "wave_number": 2}
                ],
                "current_upgrades": ["health_1", "speed_1"],
                "unlocked_attacks": ["bullet"],
                "death_state": None,
                "game_over": False
            }
        }


# ==========================================
# RESPONSE MODELS
# ==========================================

class GameSaveResponse(BaseMongoModel):
    """Game save response model (legacy format)"""

    user_id: PyObjectId
    current_wave: int
    current_points: int
    seed: int
    current_health: float
    current_max_health: float
    current_speed: int
    current_polygon_sides: int
    current_kills: int
    current_upgrades: List[str]
    offered_upgrades: List[OfferedUpgrade]
    unlocked_attacks: List[str]
    game_over: bool = False


class GameStatsResponse(BaseModel):
    """Response for game stats only"""
    current_wave: int
    current_kills: int
    seed: int
    time_survived: int


class UpgradesResponse(BaseModel):
    """Response for upgrades only"""
    purchase_history: List[UpgradeEntry]


class PlayerStateResponse(BaseModel):
    """Response for player state"""
    current_health: float
    current_max_health: float
    current_speed: int
    current_polygon_sides: int
    unlocked_attacks: List[str]


class FullGameSaveResponse(BaseModel):
    """Full game save response (modular format)"""
    game_stats: GameStatsResponse
    fragments: Dict[str, int]
    upgrades: UpgradesResponse
    current_attack_type: str = "bullet"
    player_state: PlayerStateResponse
    death_state: Optional[DeathFrozenState]
    can_continue: bool
    last_saved_at: Optional[int]  # Timestamp in ms