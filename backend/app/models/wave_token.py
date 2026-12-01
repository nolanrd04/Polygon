from typing import List, Dict, Any, Optional
from datetime import datetime, timedelta
from pydantic import BaseModel, Field
from app.models.base import BaseMongoModel, PyObjectId
from app.models.game_save import FragmentPriceRecord, WavePlan


class RolledOffer(BaseModel):
    """One shop offer shown against a wave (the wave-start roll or a reroll)."""
    upgrades: List[str] = Field(default_factory=list)
    # Wallet when this roll appeared (after the reroll's cost). Spending only
    # lowers it during a shop phase, so it's the affordability baseline for
    # pick-rate analysis. None on offers recorded before fragments.
    wallet_at_roll: Optional[Dict[str, int]] = Field(default=None)
    # Each slot's price, discount included, same order as upgrades.
    prices: List[FragmentPriceRecord] = Field(default_factory=list)
    # Legacy: points held at the roll, before fragments.
    points_at_roll: Optional[int] = Field(default=None)


class BundleBuffGrant(BaseModel):
    """One server-rolled bundle buff (see WaveService.collect_upgrade_bundle)."""
    id: str
    # Ticks since this token was issued (the client's wave-validation frame
    # counter, bounded server-side). The buff's window is
    # [granted_frame, granted_frame + duration_ticks].
    granted_frame: int = Field(..., ge=0)
    duration_ticks: int = Field(..., ge=0)
    # Picked up between waves (offer_open). The client holds the buff until
    # the wave starts, so its window starts at the wave's start frame, not
    # granted_frame (which is then only a lower bound). Step 2 needs that
    # start frame from the completion payload to resolve it.
    queued: bool = False
    # Per-stat overrides the roll chose; empty means the def's own values.
    stats: Dict[str, float] = Field(default_factory=dict)


class WaveValidationToken(BaseMongoModel):
    """Token for validating wave completion submissions"""

    user_id: PyObjectId = Field(...)
    wave_number: int = Field(..., ge=1)
    token: str = Field(...)  # JWT-style token
    expires_at: datetime = Field(...)

    # Expected game state
    expected_player_stats: Dict[str, Any] = Field(...)
    allowed_upgrades: List[str] = Field(default_factory=list)  # upgrade IDs
    offered_upgrades: List[str] = Field(default_factory=list)  # Upgrades offered this wave
    seed: int = Field(...)

    # Validation tracking
    used: bool = Field(default=False)
    used_at: datetime | None = Field(default=None)

    # Mid-wave upgrade-bundle pickups granted against this wave (see
    # WaveService.collect_upgrade_bundle) - capped independently of `used`
    # since bundles are collected before the wave completes.
    bundles_granted: int = Field(default=0)

    # Unspent bundle-grant allowance carried in from the previous completed
    # wave (GameSave.bundle_grant_carryover at start_wave time), added on top
    # of this wave's own cap. Bundles lie on the ground for minutes, so ones
    # dropped in an earlier wave (e.g. a boss's pile) can still be picked up
    # against this token.
    bundle_grant_carryover: int = Field(default=0, ge=0)

    # Upgrade ids granted via mid-wave bundle pickups on THIS wave's token.
    # Deliberately NOT written to the game save at grant time - only
    # authorized for this wave's own complete_wave() upgrade check (see
    # valid_upgrades there). They only become permanent when complete_wave
    # actually persists them via _save_game_state, exactly like every other
    # upgrade source - so quitting mid-wave without completing it (or dying,
    # which does complete it) drops them, the same as it drops in-progress
    # kills/damage.
    bundle_upgrades: List[str] = Field(default_factory=list)

    # Buffs granted via bundle pickups on this token. Buffs never persist past
    # the wave; between-waves (queued) ones are also kept on the save until the
    # wave ends, so a reload's token starts with them. Read by buff-aware validation.
    bundle_buffs: List[BundleBuffGrant] = Field(default_factory=list)

    # Reroll usage against this wave's offer (see WaveService.reroll_upgrades)
    # - incremented via $inc on the exact token string, same pattern as
    # bundles_granted above. Pure analytics for the wave's GameRun snapshot;
    # nothing here gates or validates the reroll itself (the cost is
    # already enforced in the reroll route against the save's own wallet).
    rerolls_used: int = Field(default=0)
    reroll_commons_spent: int = Field(default=0)
    reroll_points_spent: int = Field(default=0)  # legacy, before fragments

    # Copy of the save's wave plan when this token was issued. complete_wave
    # pays planned kills from it, so a later plan can't change this wave's pay.
    wave_plan: Optional[WavePlan] = Field(default=None)

    # Every shop offer shown against this wave, in roll order: the offer the
    # token was created with (first entry, set in create_for_wave), plus one
    # entry $push-ed per reroll. This is the pick-rate denominator - a
    # rerolled-away offer is a "seen and not picked" event that
    # offered_upgrades alone (final offer only) can't represent. Bundle and
    # milestone grants are deliberately absent: those are forced random
    # grants, not choices, so they don't belong in a pick rate.
    offers_rolled: List[RolledOffer] = Field(default_factory=list)

    class Config(BaseMongoModel.Config):
        json_schema_extra = {
            "example": {
                "user_id": "507f1f77bcf86cd799439011",
                "wave_number": 5,
                "token": "eyJhbGc...",
                "expires_at": "2024-01-01T00:00:30",
                "expected_player_stats": {
                    "health": 100,
                    "max_health": 100,
                    "speed": 200,
                    "damage": 10
                },
                "allowed_upgrades": ["health_1", "speed_1"],
                "offered_upgrades": ["damage_1", "fire_rate_1", "pierce_1"],
                "seed": 12345,
                "used": False
            }
        }

    @staticmethod
    def create_token_string(user_id: str, wave_number: int) -> str:
        """Create a unique token string"""
        import hashlib
        import secrets

        nonce = secrets.token_hex(16)
        data = f"{user_id}:{wave_number}:{nonce}:{datetime.utcnow().isoformat()}"
        return hashlib.sha256(data.encode()).hexdigest()

    @classmethod
    def create_for_wave(
        cls,
        user_id: PyObjectId,
        wave_number: int,
        player_stats: Dict[str, Any],
        current_upgrades: List[str],
        offered_upgrades: List[str],
        seed: int,
        expiry_seconds: int = 30,
        wallet_at_roll: Optional[Dict[str, int]] = None,
        offer_prices: Optional[List[Dict[str, Any]]] = None,
        bundle_grant_carryover: int = 0,
        wave_plan: Optional[WavePlan] = None,
        bundles_granted: int = 0,
        bundle_buffs: Optional[List[BundleBuffGrant]] = None
    ) -> "WaveValidationToken":
        """Create a new wave validation token"""
        token_string = cls.create_token_string(str(user_id), wave_number)
        expires_at = datetime.utcnow() + timedelta(seconds=expiry_seconds)

        return cls(
            user_id=user_id,
            wave_number=wave_number,
            token=token_string,
            expires_at=expires_at,
            expected_player_stats=player_stats,
            allowed_upgrades=current_upgrades,
            offered_upgrades=offered_upgrades,
            seed=seed,
            bundle_grant_carryover=bundle_grant_carryover,
            wave_plan=wave_plan,
            # Between-waves pickups already saved (see GameSave.pending_bundle_buffs).
            bundles_granted=bundles_granted,
            bundle_buffs=bundle_buffs or [],
            # The offer this wave opens with (rolled fresh or reused on a
            # reload) - rerolls append their new offers after it.
            offers_rolled=(
                [RolledOffer(
                    upgrades=list(offered_upgrades),
                    wallet_at_roll=wallet_at_roll,
                    prices=offer_prices or []
                )]
                if offered_upgrades else []
            )
        )

    def is_valid(self) -> bool:
        """Check if token is still valid (not used, not expired)"""
        return not self.used and datetime.utcnow() < self.expires_at

    def mark_used(self):
        """Mark token as used"""
        self.used = True
        self.used_at = datetime.utcnow()
