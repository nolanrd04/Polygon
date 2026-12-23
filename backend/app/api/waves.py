from typing import List, Dict, Any, Optional
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, status
from motor.motor_asyncio import AsyncIOMotorDatabase
from pydantic import BaseModel, Field, field_validator

from app.core.database import get_database
from app.core.security import get_current_user
from app.models.user import User
from app.models.game_save import WavePlan
from app.core.fragment_budget import REROLL_PRICE, apply_payment, can_afford, convert, plan_payment, spend
from app.services.wave_service import WaveService
from app.repositories.player_stats_repository import PlayerStatsRepository

router = APIRouter()


class WaveStartRequest(BaseModel):
    wave_number: int = Field(..., ge=1)
    seed: int = Field(...)
    # The attack type picked on the run's Attack Select page. Stored when the
    # wave-1 save is created; once a run exists its saved attack type wins
    # (attacks change only with a new run). The response echoes the effective
    # attack type so a reload that lost sessionStorage gets it back. Defaults
    # 'bullet' so older clients keep starting waves unchanged.
    attack_type: str = "bullet"


class WaveStartResponse(BaseModel):
    token: str
    expires_in: int  # seconds
    offered_upgrades: List[Dict[str, Any]]
    # The server-rolled wave the client spawns from (see fragment_budget.plan_wave).
    wave_plan: WavePlan
    # Authoritative wallet (a new run's starting fragments on wave 1).
    fragments: Dict[str, int]
    # Between-waves bundle buffs already saved, held until the wave starts.
    pending_buffs: List["BundleBuffRollOut"] = Field(default_factory=list)
    # The run's effective attack type (see WaveStartRequest.attack_type) -
    # gates which specificAttackType upgrades the server offers.
    attack_type: str = "bullet"


class FrameSample(BaseModel):
    frame: int
    timestamp: int  # milliseconds
    player: Dict[str, Any]  # {x, y, vx, vy, health}


class EnemyDeath(BaseModel):
    type: str
    x: float
    y: float
    frame: int


class HitCounts(BaseModel):
    primary: int = Field(default=0, ge=0)
    explosion: int = Field(default=0, ge=0)


class WaveCompleteRequest(BaseModel):
    token: str
    wave: int
    kills: int
    total_damage: int  # hits + DoT
    # Hit counts keyed by the projectile's buff signature (sorted, comma-joined
    # damage/DoT buff ids active at fire time; "" for none).
    hits: Dict[str, HitCounts] = Field(default_factory=dict, max_length=64)
    dot_damage: int = Field(default=0, ge=0)
    current_health: float
    damage_taken: int = Field(default=0, ge=0)
    frame_samples: List[FrameSample]
    enemy_deaths: List[EnemyDeath]
    upgrades_used: List[str]
    # Indices into the wave plan (spawns + bosses) of planned enemies that
    # paid out. The server pays them from its own plan.
    planned_kills: List[int] = Field(default_factory=list, max_length=2000)
    # The client's own total, only compared against the server's for debugging.
    fragments_earned: Optional[Dict[str, int]] = Field(default=None)
    shots_fired: List[float] = Field(default_factory=list)
    # Frame of each shots_fired entry (same order). Gaps are checked in ms,
    # since the fire cooldown runs on scene time; the frame only places the
    # shot on the buff timeline.
    shot_frames: List[int] = Field(default_factory=list)
    # Frame the wave actually started on (Start Wave pressed). Queued bundle
    # buffs start here. Bounded server-side, see BuffTimeline.from_grants.
    wave_start_frame: Optional[int] = Field(default=None, ge=0)
    is_death: bool = Field(default=False)

    @field_validator("hits", mode="before")
    @classmethod
    def _accept_unbucketed_hits(cls, value: Any) -> Any:
        # A tab loaded before buff buckets shipped still sends {primary, explosion}.
        if isinstance(value, dict) and value and all(isinstance(v, int) for v in value.values()):
            return {"": value}
        return value


class WaveCompleteResponse(BaseModel):
    success: bool
    message: str
    errors: List[str] = Field(default_factory=list)
    fragments: Optional[Dict[str, int]] = None


class UpgradeSelectRequest(BaseModel):
    upgrade_id: str
    wave: int
    # The shop's auto-convert toggle. Off: pay from the price's own tier only.
    auto_convert: bool = False


class ConvertFragmentsRequest(BaseModel):
    from_tier: str
    to_tier: str
    amount: int = Field(..., gt=0, le=10_000_000)


class RerollRequest(BaseModel):
    wave: int
    # The client's active wave-validation token - same reasoning as
    # BundlePickupRequest.token: the exact string identifies which of
    # possibly-several open tokens for this wave will actually be submitted
    # at /waves/complete, so the reroll counters (analytics for the wave's
    # GameRun snapshot) land on that one. Optional because the reroll itself
    # doesn't depend on it - an old client just doesn't get rerolls recorded.
    token: Optional[str] = Field(default=None)


class RerollResponse(BaseModel):
    success: bool
    offered_upgrades: List[Dict[str, Any]]
    fragments: Dict[str, int]


class BundlePickupRequest(BaseModel):
    wave: int = Field(..., ge=1)
    # The bundle's displayed tier (0=common .. 4=legendary), rolled
    # client-side at drop time so the pickup grants what the player actually
    # saw - clamped server-side against this wave's own bundle rarity
    # weights, so it can't be used to claim a rarity this wave can't
    # legitimately drop (see WaveService.collect_upgrade_bundle).
    bundle_tier: int = Field(..., ge=0, le=4)
    # Whether the wave-select offer is still buyable when this bundle is
    # picked up - true only between a wave completing and the player pressing
    # Start Wave. The server can't derive this: /waves/start fires a wave
    # early (at the previous wave's completion) and nothing is posted when the
    # wave actually starts, so a between-waves pickup and a mid-wave one are
    # otherwise identical requests. Gates the offer exclusion in
    # WaveService.collect_upgrade_bundle. Trusting the client is fine here -
    # claiming False only widens the bundle pool by the <=3 ids the player
    # could have simply bought from the shop. Defaults True so an older
    # client keeps the stricter behavior.
    offer_open: bool = True
    # The client's own active wave-validation token (same one /waves/complete
    # will eventually be called with). (user_id, wave) alone isn't unique
    # enough to find "the" token - a mid-wave reload can leave a second,
    # never-completed token for the same wave sitting unused (e.g. the
    # pre-loaded next-wave token from the previous wave's completion, plus a
    # fresh one from MainScene re-running startWave on reload). Matching the
    # exact token string this pickup is happening against guarantees the
    # grant lands on the token that will actually be submitted at
    # wave-complete, instead of an indeterminate one of possibly several.
    token: str = Field(...)
    # The client's wave-validation frame counter at pickup: logic ticks since
    # this token was issued, the clock buff timers run on. Starts the window
    # of any buff this bundle grants. Bounded server-side so it can't claim a
    # frame that hasn't happened yet. Defaults 0 for older clients.
    frame: int = Field(default=0, ge=0)


class BundleBuffRollOut(BaseModel):
    """Mirrors the frontend's BundleBuffRoll: applied as AddBuff(buff, duration, { stats })."""
    buff: str
    duration: int  # ms
    stats: Dict[str, float] = Field(default_factory=dict)


WaveStartResponse.model_rebuild()  # resolves its forward ref to BundleBuffRollOut


class BundlePickupResponse(BaseModel):
    success: bool
    upgrade_ids: List[str] = Field(default_factory=list)
    buffs: List[BundleBuffRollOut] = Field(default_factory=list)
    message: Optional[str] = None


@router.post("/start", response_model=WaveStartResponse)
async def start_wave(
    request: WaveStartRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """
    Start a new wave - generates validation token and rolls upgrades.

    This endpoint:
    - Creates a long-lived validation token (matches the auth token's own
      session length - see WaveService.WAVE_TOKEN_LIFETIME_SECONDS)
    - Rolls 3 random upgrades based on rarity weights
    - Rolls the wave plan (enemies and the fragments each pays), reused on a reload
    - Returns token, offered upgrades, wave plan and wallet to client
    """
    wave_service = WaveService(db)

    try:
        token, offered_upgrades, wave_plan, wallet, pending_buffs, attack_type = await wave_service.start_wave(
            user_id=current_user.id,
            username=current_user.username,
            wave_number=request.wave_number,
            seed=request.seed,
            attack_type=request.attack_type
        )

        expires_in = int((token.expires_at - datetime.utcnow()).total_seconds())

        return WaveStartResponse(
            token=token.token,
            expires_in=expires_in,
            offered_upgrades=offered_upgrades,
            wave_plan=wave_plan,
            fragments=wallet,
            pending_buffs=[BundleBuffRollOut(**b) for b in pending_buffs],
            attack_type=attack_type
        )
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )


@router.post("/complete", response_model=WaveCompleteResponse)
async def complete_wave(
    request: WaveCompleteRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """
    Submit wave completion data for validation.

    This endpoint performs comprehensive anti-cheat validation:
    - Token validity (not expired, not reused)
    - Player movement (frame-by-frame, small noise tolerance)
    - Damage dealt vs enemy health requirements and per-buff-bucket hit ceilings
    - Kill counts vs expected spawns
    - Only allowed upgrades were used

    Suspicious activity is flagged for admin review.
    """
    wave_service = WaveService(db)

    # Convert Pydantic models to dicts
    wave_data = {
        "wave": request.wave,
        "kills": request.kills,
        "total_damage": request.total_damage,
        "hits": {sig: h.model_dump() for sig, h in request.hits.items()},
        "dot_damage": request.dot_damage,
        "current_health": request.current_health,
        "damage_taken": request.damage_taken,
        "frame_samples": [f.model_dump() for f in request.frame_samples],
        "enemy_deaths": [e.model_dump() for e in request.enemy_deaths],
        "upgrades_used": request.upgrades_used,
        "planned_kills": request.planned_kills,
        "fragments_earned": request.fragments_earned,
        "shots_fired": request.shots_fired,
        "shot_frames": request.shot_frames,
        "wave_start_frame": request.wave_start_frame
    }

    is_valid, errors, wallet = await wave_service.complete_wave(
        user_id=current_user.id,
        username=current_user.username,
        token_string=request.token,
        wave_data=wave_data,
        is_death=request.is_death
    )

    if is_valid:
        return WaveCompleteResponse(
            success=True,
            message="Wave completed successfully",
            fragments=wallet
        )
    else:
        return WaveCompleteResponse(
            success=False,
            message="Wave validation failed",
            errors=errors,
            fragments=wallet
        )


@router.post("/select-upgrade")
async def select_upgrade(
    request: UpgradeSelectRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """
    Apply a selected upgrade to the player.

    Validates that:
    - Upgrade was actually offered in the most recent wave token
    - Upgrade dependencies are met
    - Stack limits not exceeded
    """
    from app.repositories.game_save_repository import GameSaveRepository
    from app.core.upgrade_data import get_upgrade, can_apply_upgrade, get_roll_price
    from app.core.difficulty import get_difficulty

    game_save_repo = GameSaveRepository(db)

    # Get game save to check current upgrades
    game_save = await game_save_repo.find_by_user_id(current_user.id)
    if not game_save:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No active game found"
        )

    # Validate upgrade was offered in the current wave
    offered_upgrade_ids = [u.id for u in game_save.offered_upgrades]
    if request.upgrade_id not in offered_upgrade_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Upgrade was not offered this wave"
        )

    # Check if upgrade was already purchased (find first unpurchased instance)
    upgrade_index = next((i for i, u in enumerate(game_save.offered_upgrades) if u.id == request.upgrade_id and not u.purchased), None)
    if upgrade_index is None:
        # All instances of this upgrade have been purchased (or it wasn't offered)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Upgrade already purchased or not offered"
        )

    upgrade = get_upgrade(request.upgrade_id)
    if not upgrade:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid upgrade ID"
        )

    # Check if can apply (using current upgrades from game save)
    # attack_type must be passed explicitly: the signature's "bullet" default
    # would reject every non-bullet attackType upgrade.
    if not can_apply_upgrade(request.upgrade_id, game_save.current_upgrades, game_save.current_attack_type):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot apply this upgrade (dependencies not met or max stacks reached)"
        )

    # Mark upgrade as purchased in offered_upgrades (only mark the specific instance found above)
    updated_offered_upgrades = []
    for i, u in enumerate(game_save.offered_upgrades):
        if i == upgrade_index:
            from app.models.game_save import OfferedUpgrade
            updated_offered_upgrades.append(OfferedUpgrade(id=u.id, purchased=True, discounted=u.discounted))
        else:
            updated_offered_upgrades.append(u)

    # Add upgrade to current upgrades in game save
    updated_upgrades = game_save.current_upgrades + [request.upgrade_id]

    # The price and discount come from the saved offer, never from the client.
    # Auto-convert only runs when the player has the shop toggle on.
    price = get_roll_price(
        upgrade,
        game_save.offered_upgrades[upgrade_index].discounted,
        get_difficulty(game_save.difficulty_id)
    )
    wallet = game_save.wallet
    steps = plan_payment(wallet, price, request.auto_convert)
    new_wallet = apply_payment(wallet, price, steps) if steps is not None else None
    if new_wallet is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Not enough fragments"
        )

    # Server-timestamped append to the ordered purchase history, so it's
    # authoritative (this is what /api/saves/full's load path reconstructs
    # build state from) instead of trusting a client-submitted history.
    from datetime import datetime
    from app.models.game_save import UpgradeEntry, FragmentPriceRecord, ConversionRecord
    updated_history = game_save.upgrade_history + [UpgradeEntry(
        upgrade_id=request.upgrade_id,
        purchased_at=int(datetime.utcnow().timestamp() * 1000),
        wave_number=request.wave,
        cost_paid=FragmentPriceRecord(**price),
        conversions=[ConversionRecord(**step) for step in steps]
    )]

    # Convert, pay and grant in one write, only if nothing else spent from
    # this wallet, bought this offer slot, or saved a bundle pickup (which
    # this write's upgrade lists would erase) in the meantime.
    pickups = game_save.intermission_bundles_granted
    # A max-health upgrade raises current health by the same amount, as in-game.
    health_delta = WaveService(db).max_health_delta(game_save.current_upgrades, updated_upgrades)
    updated = await game_save_repo.update_if_wallet_unchanged(
        game_save.id,
        wallet,
        {
            "current_health": max(1, game_save.current_health + health_delta),
            "current_max_health": game_save.current_max_health + health_delta,
            "current_upgrades": updated_upgrades,
            "offered_upgrades": [u.model_dump() for u in updated_offered_upgrades],
            "fragments": new_wallet,
            "upgrade_history": [e.model_dump() for e in updated_history]
        },
        extra_filter={
            f"offered_upgrades.{upgrade_index}.purchased": False,
            # None matches saves from before the field existed.
            "intermission_bundles_granted": {"$in": [0, None]} if pickups == 0 else pickups,
        }
    )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Save changed during purchase, try again"
        )

    return {
        "success": True,
        "message": f"Upgrade {upgrade['name']} applied",
        "current_upgrades": updated_upgrades,
        "fragments": new_wallet
    }


@router.post("/convert-fragments")
async def convert_fragments(
    request: ConvertFragmentsRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """
    Convert fragments between tiers. The server works out the cost and
    rejects anything invalid or unaffordable.
    """
    from app.repositories.game_save_repository import GameSaveRepository

    game_save_repo = GameSaveRepository(db)
    game_save = await game_save_repo.find_by_user_id(current_user.id)
    if not game_save or not game_save.can_continue:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No active game found"
        )

    wallet = game_save.wallet
    new_wallet = convert(wallet, request.from_tier, request.to_tier, request.amount)
    if new_wallet is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or unaffordable conversion"
        )

    updated = await game_save_repo.update_if_wallet_unchanged(game_save.id, wallet, {"fragments": new_wallet})
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Save changed during conversion, try again"
        )

    return {"success": True, "fragments": new_wallet}


@router.post("/bundle-pickup", response_model=BundlePickupResponse)
async def bundle_pickup(
    request: BundlePickupRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """
    Grant a mid-wave upgrade-bundle pickup.

    Free (no cost, same as a dev-tool grant) - but rolled and recorded
    server-side (see WaveService.collect_upgrade_bundle) instead of trusting
    whatever upgrade ids the client claims it rolled, and capped per-wave so
    the endpoint can't be farmed for unlimited free upgrades.

    The grant applies for the rest of this run immediately, but is only
    recorded against the current wave's validation token - it isn't written
    to the permanent save until this wave is actually completed (win or
    death) via /api/waves/complete. Quitting mid-wave without completing it
    drops the grant, same as it drops in-progress kills/damage.
    """
    wave_service = WaveService(db)
    success, upgrade_ids, buffs, error = await wave_service.collect_upgrade_bundle(
        user_id=current_user.id,
        wave_number=request.wave,
        client_bundle_tier=request.bundle_tier,
        token_string=request.token,
        offer_open=request.offer_open,
        client_frame=request.frame
    )
    if not success:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=error or "Could not grant bundle"
        )

    return BundlePickupResponse(
        success=True,
        upgrade_ids=upgrade_ids,
        buffs=[BundleBuffRollOut(**b) for b in buffs]
    )


@router.post("/reroll", response_model=RerollResponse)
async def reroll_upgrades(
    request: RerollRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """
    Reroll the offered upgrades for the current wave.

    Validates that:
    - User has enough commons for the reroll (never auto-converts)
    - Game save exists
    - Deducts the server-set reroll price
    - Rolls new upgrades
    """
    from app.repositories.game_save_repository import GameSaveRepository

    game_save_repo = GameSaveRepository(db)
    wave_service = WaveService(db)

    # Get game save
    game_save = await game_save_repo.find_by_user_id(current_user.id)
    if not game_save:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No active game found"
        )

    wallet = game_save.wallet
    if not can_afford(wallet, REROLL_PRICE):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Not enough fragments to reroll"
        )
    new_wallet = spend(wallet, REROLL_PRICE)

    # Roll new upgrades
    new_upgrades = await wave_service.reroll_upgrades(
        user_id=current_user.id,
        current_upgrades=game_save.current_upgrades,
        attack_type=game_save.current_attack_type,
        wave_number=game_save.current_wave,
        difficulty_id=game_save.difficulty_id,
        token_string=request.token,
        wallet_after_reroll=new_wallet
    )

    # Pay and swap the offer in one write, guarded so two concurrent rerolls
    # can't share one payment.
    paid = await game_save_repo.update_if_wallet_unchanged(
        game_save.id,
        wallet,
        {"fragments": new_wallet, "offered_upgrades": new_upgrades["offered_upgrade_objs"]}
    )
    if not paid:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Save changed during reroll, try again"
        )

    return RerollResponse(
        success=True,
        offered_upgrades=new_upgrades["offered_upgrades"],
        fragments=new_wallet
    )
