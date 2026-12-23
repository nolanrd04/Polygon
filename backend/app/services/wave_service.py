"""
Wave validation and anti-cheat service.
Handles wave start, completion validation, and suspicious activity flagging.
"""

from typing import List, Dict, Any, Tuple, Optional
from datetime import datetime
import math
import random
from motor.motor_asyncio import AsyncIOMotorDatabase
from bson import ObjectId

from app.models.wave_token import WaveValidationToken, BundleBuffGrant
from app.models.player_stats import PlayerStats
from app.models.flagged_wave import FlaggedWave, FlagReason
from app.models.game_save import GameSave, DeathFrozenState, FragmentPriceRecord, WavePlan
from app.models.game_run import GameRun, WaveSnapshot, OfferRoll, GAME_VERSION
from app.repositories.player_stats_repository import PlayerStatsRepository
from app.repositories.game_save_repository import GameSaveRepository
from app.repositories.game_run_repository import GameRunRepository
from app.core.upgrade_data import UPGRADES, STARTING_UPGRADES, can_apply_upgrade, get_upgrade, get_roll_price, roll_offer_discounts
from app.core.fragment_budget import (
    REROLL_PRICE,
    Wallet,
    add_wallets,
    empty_wallet,
    normalize_wallet,
    plan_auto_conversion,
    plan_wave,
    roll_starting_fragments,
    wallet_value,
)
from app.core.buff_data import BUNDLE_BUFF_DROPS, DROP_DEFAULTS, LOGIC_HZ, get_buff, ms_to_ticks
from app.core.buff_rolls import BuffRoll, BuffRollContext, roll_drop
from app.services.buff_timeline import BuffTimeline
from app.core.enemy_data import calculate_minimum_damage_required, calculate_expected_health_spawned, validate_enemy_spawn, get_split_children, get_enemy_bundle_drop_chance, get_enemy_bundle_drop_max, calculate_family_spawn_counts
from app.core.projectile_data import (
    resolve_active_projectile,
    get_fire_cooldown_ms,
    get_base_damage,
    get_pellet_damage_fraction,
    get_base_pierce,
    get_pellet_range,
    get_explosion_defaults,
)
from app.core.difficulty import get_difficulty
from app.core.difficulty.base import Difficulty


# Variant pity: on the wave-start offer for VARIANT_PITY_WAVE, a player who
# owns none of their attack type's variants gets an offer made entirely of
# them, so nobody walks into the boss without the option of an attack variant.
# The pool is curated rather than derived from UPGRADES so a future variant can
# ship without automatically becoming a pity pick. Rerolls deliberately roll
# normally (see _roll_upgrades' allow_variant_pity) - a player who doesn't want
# a variant can always buy their way back to an ordinary offer.
# Mirrored offline in frontend/src/game/services/WaveValidation.ts.
VARIANT_PITY_WAVE = 10
VARIANT_PITY_POOL: Dict[str, List[str]] = {
    "bullet": ["homing_bullets", "explosive_bullets", "buckshot_bullets"],
}


class WaveService:
    """Service for wave-related operations and validation"""

    def __init__(self, database: AsyncIOMotorDatabase):
        self.db = database
        self.wave_tokens_collection = database["wave_validation_tokens"]
        self.flagged_waves_collection = database["flagged_waves"]
        self.player_stats_repo = PlayerStatsRepository(database)
        self.game_save_repo = GameSaveRepository(database)
        self.game_run_repo = GameRunRepository(database)

    async def start_wave(
        self,
        user_id: ObjectId,
        username: str,
        wave_number: int,
        seed: int,
        attack_type: str = "bullet"
    ) -> Tuple[WaveValidationToken, List[Dict[str, Any]], WavePlan, Wallet, List[Dict[str, Any]], str]:
        """
        Start a new wave - generate token, roll upgrades and the wave plan.

        Returns:
            (validation_token, offered_upgrades, wave_plan, wallet, pending_buffs, attack_type)
            pending_buffs: saved between-waves bundle buffs, for the client to re-queue.
            attack_type: the run's effective attack type - the request's when this
            call creates the save, the save's afterwards (attacks change only
            with a new run).
        """
        # Get player stats (create if doesn't exist)
        player_stats = await self.player_stats_repo.find_by_user_id(user_id)
        if not player_stats:
            # Auto-create player stats if missing (e.g., after database clear)
            from app.models.player_stats import PlayerStats
            player_stats = PlayerStats(user_id=user_id)
            player_stats = await self.player_stats_repo.create(player_stats)
            print(f"Auto-created player stats for user {user_id}")

        # Get current game save to check current upgrades
        game_save = await self.game_save_repo.find_by_user_id(user_id)
        # A live save owns its attack type; the request's value only matters for
        # the save this call is about to create (wave 1). Offer rolls and the
        # response both use this effective value.
        effective_attack_type = game_save.current_attack_type if game_save else attack_type
        # A live save only starts its own current wave. Rejected before any
        # write, so a wrong wave number can't replace the saved offer or plan.
        if game_save and game_save.can_continue and wave_number != game_save.current_wave:
            raise ValueError(
                f"Wave {wave_number} doesn't match the save's current wave ({game_save.current_wave})"
            )
        # No save yet means wave 1 before the save below exists — the run still
        # owns its starting abilities, and the offer roll and token snapshot
        # both need to see them (heal_cooldown_* etc. depend on heal_ability).
        current_upgrades = game_save.current_upgrades if game_save else list(STARTING_UPGRADES)
        difficulty = get_difficulty(game_save.difficulty_id if game_save else "normal")

        # Check if upgrades have already been offered for this wave (prevent reroll exploit)
        if game_save and game_save.current_wave == wave_number and game_save.offered_upgrades:
            # Use existing offered upgrades (player is resuming/reloading)
            print(f"Using existing offered upgrades for wave {wave_number}: {[u.id for u in game_save.offered_upgrades]}")
            from app.core.upgrade_data import get_upgrade
            from app.models.game_save import OfferedUpgrade
            # Return full upgrade data WITH purchased status
            offered_upgrades = [
                {**get_upgrade(u.id), "purchased": u.purchased, "discounted": u.discounted}
                for u in game_save.offered_upgrades
            ]
            # Store the OfferedUpgrade objects for later use
            offered_upgrade_objs = game_save.offered_upgrades
        else:
            # Roll new upgrades (first time starting this wave)
            offered_upgrades = roll_offer_discounts(self._roll_upgrades(
                current_upgrades=current_upgrades,
                attack_type=effective_attack_type,
                wave_number=wave_number,
                difficulty=difficulty,
                allow_variant_pity=True
            ), difficulty)
            print(f"Rolled new upgrades for wave {wave_number}: {[u['id'] for u in offered_upgrades]}")

            # Create OfferedUpgrade objects with purchased=False
            from app.models.game_save import OfferedUpgrade
            offered_upgrade_objs = [
                OfferedUpgrade(id=u["id"], purchased=False, discounted=u["discounted"])
                for u in offered_upgrades
            ]

        # The wave plan is reused on a reload like the offer, so reloading
        # can't reroll which enemies spawn or what they pay.
        if game_save and game_save.wave_plan and game_save.wave_plan.wave == wave_number:
            wave_plan = game_save.wave_plan
        else:
            wave_plan = WavePlan(**plan_wave(difficulty, wave_number))

        if game_save:
            save_updates: Dict[str, Any] = {
                "offered_upgrades": [u.model_dump() for u in offered_upgrade_objs],
                "wave_plan": wave_plan.model_dump(),
            }
            # A save from before fragments converts its points once.
            if game_save.fragments is None:
                save_updates["fragments"] = game_save.wallet
                save_updates["current_points"] = 0
            await self.game_save_repo.update_by_id(game_save.id, save_updates)
            wallet = game_save.wallet
        else:
            # Wave 1: saved with the new game save below.
            wallet = roll_starting_fragments(difficulty)

        # Create validation token with actual player stats based on upgrades
        player_stats_dict = self._calculate_player_stats_from_upgrades(current_upgrades)

        token = WaveValidationToken.create_for_wave(
            user_id=user_id,
            wave_number=wave_number,
            player_stats=player_stats_dict,
            current_upgrades=current_upgrades,
            offered_upgrades=[u["id"] for u in offered_upgrades],
            seed=seed,
            # No point outliving the user's own login session - a request
            # after this would already be rejected by get_current_user first.
            # Real anti-cheat protection against "hold the token open to
            # inflate my apparent play time" lives in the capped elapsed-time
            # fed to the fire-rate ceiling in complete_wave(), not here.
            expiry_seconds=self.WAVE_TOKEN_LIFETIME_SECONDS,
            # Affordability baseline for this wave's opening offer.
            wallet_at_roll=wallet,
            offer_prices=[get_roll_price(u, u.get("discounted", False), difficulty) for u in offered_upgrades],
            wave_plan=wave_plan,
            # Bundle-grant allowance the last completed wave left unspent
            # (see _unspent_bundle_grants) - read fresh from the save, so a
            # mid-wave reload's replacement token gets the same carryover.
            bundle_grant_carryover=game_save.bundle_grant_carryover if game_save else 0,
            # Between-waves pickups already on the save: they keep counting
            # against the cap, and their buffs stay queued for this wave.
            bundles_granted=game_save.intermission_bundles_granted if game_save else 0,
            bundle_buffs=self._pending_buff_grants(game_save.pending_bundle_buffs) if game_save else []
        )

        # Save token to database
        token_dict = token.to_dict(exclude_none=True)
        await self.wave_tokens_collection.insert_one(token_dict)

        # Create game save if it doesn't exist (for wave 1)
        if wave_number == 1 and not game_save:
            new_save = GameSave(
                user_id=user_id,
                current_wave=1,
                fragments=wallet,
                wave_plan=wave_plan,
                seed=seed,
                current_health=100,
                current_max_health=100,
                current_speed=200,
                current_polygon_sides=3,
                current_kills=0,
                current_upgrades=list(STARTING_UPGRADES),
                offered_upgrades=offered_upgrade_objs,
                unlocked_attacks=["bullet"],
                current_attack_type=attack_type
            )
            await self.game_save_repo.create(new_save)
            print(f"Created new game save for user {user_id} at wave 1 with offered upgrades")

            # A new run is beginning: retire any run left "active" by a save
            # that was deleted mid-run (it never got a death submission, so
            # nothing else will ever close it - and a stale active run would
            # steal the new run's snapshot pushes), then open this run's
            # permanent analytics document. Unlike GameSave, GameRun is
            # append-only and never deleted - it's the balancing dataset.
            await self.game_run_repo.abandon_active_runs(user_id)
            await self.game_run_repo.create(GameRun(
                user_id=user_id,
                seed=seed,
                difficulty_id=new_save.difficulty_id
            ))
            print(f"Created new game run for user {user_id}")

        return token, offered_upgrades, wave_plan, wallet, (game_save.pending_bundle_buffs if game_save else []), effective_attack_type

    async def complete_wave(
        self,
        user_id: ObjectId,
        username: str,
        token_string: str,
        wave_data: Dict[str, Any],
        is_death: bool = False
    ) -> Tuple[bool, List[str], Optional[Wallet]]:
        """
        Validate and complete a wave submission.

        Args:
            user_id: User ID
            username: Username for flagging
            token_string: Wave validation token
            wave_data: Submitted wave data (kills, damage, frames, etc.)

        Returns:
            (is_valid, error_messages, wallet)
            wallet is the authoritative post-credit wallet, None when nothing
            was credited.
        """
        print(f"=== WAVE COMPLETION START ===", flush=True)
        print(f"Wave data received: kills={wave_data.get('kills')}, damage={wave_data.get('total_damage')}, wave={wave_data.get('wave')}", flush=True)

        # Atomically find-and-mark-used so two concurrent /complete calls with
        # the same token can't both pass validation before either is marked
        # used (the old find_one + separate update_one had a TOCTOU race).
        # The filter also enforces expiry here, since expires_at was
        # previously stored but never actually checked.
        now = datetime.utcnow()
        token_doc = await self.wave_tokens_collection.find_one_and_update(
            {"token": token_string, "used": False, "expires_at": {"$gt": now}},
            {"$set": {"used": True, "used_at": now}}
        )
        if not token_doc:
            existing = await self.wave_tokens_collection.find_one({"token": token_string})
            if not existing:
                print("ERROR: Token not found", flush=True)
                return False, ["Invalid or missing wave token"], None
            print(f"Token invalid: expired={existing.get('expires_at')}, used={existing.get('used')}", flush=True)
            return False, ["Token expired or already used"], None

        token = WaveValidationToken.from_mongo(token_doc)
        print(f"Token found for wave {token.wave_number}", flush=True)

        if str(token.user_id) != str(user_id):
            print(f"User ID mismatch: token={token.user_id}, user={user_id}", flush=True)
            return False, ["Token user mismatch"], None

        print(f"Starting validations...", flush=True)

        # Wall clock since token issue, which is the previous wave's completion,
        # so it includes the intermission. Lifetime playtime counts it; the
        # snapshot's wave duration (below) doesn't.
        token_elapsed_seconds = (now - token.created_at).total_seconds()

        # Perform validations
        flags: List[FlagReason] = []

        # 1. Validate upgrades used
        upgrades_used = wave_data.get("upgrades_used", [])
        # Valid upgrades = the server's own record of what this user has
        # legitimately purchased (app/api/waves.py:select_upgrade already
        # validates every purchase against the offered set + can_apply_upgrade
        # at buy time). token.allowed_upgrades/offered_upgrades are only a
        # snapshot from /waves/start — stale the moment a player rerolls and
        # buys from a later offer, which flagged perfectly legitimate
        # purchases as "unauthorized". Fall back to the token snapshot only
        # if no game save exists yet (e.g. the very first wave).
        game_save = await self.game_save_repo.find_by_user_id(user_id)
        if game_save:
            # Union in this wave's own bundle grants (see
            # collect_upgrade_bundle) - they're intentionally never written
            # to the save until this very completion persists them below,
            # so they wouldn't otherwise show up in current_upgrades yet.
            valid_upgrades = set(game_save.current_upgrades) | set(token.bundle_upgrades)
        else:
            valid_upgrades = set(token.allowed_upgrades + token.offered_upgrades) | set(token.bundle_upgrades)
        # Starting upgrades are authorized by definition — the client grants
        # them at run start without ever going through /select_upgrade. Unioned
        # here rather than relying on the save so that runs already in progress
        # when a starting ability ships don't get flagged for owning it.
        valid_upgrades |= set(STARTING_UPGRADES)
        difficulty = get_difficulty(game_save.difficulty_id if game_save else "normal")
        print(f"Validating upgrades: {upgrades_used} vs valid: {valid_upgrades}")
        print(f"DEBUG - Token allowed_upgrades: {token.allowed_upgrades}")
        print(f"DEBUG - Token offered_upgrades: {token.offered_upgrades}")
        for upgrade_id in upgrades_used:
            if upgrade_id not in valid_upgrades:
                print(f"DEBUG - Unauthorized upgrade '{upgrade_id}' - exists in UPGRADES: {upgrade_id in UPGRADES}")
                flags.append(FlagReason(
                    category="upgrades",
                    severity="high",
                    description=f"Unauthorized upgrade used: {upgrade_id}",
                    expected=list(valid_upgrades),
                    actual=upgrades_used
                ))

        # Drop unauthorized upgrades before they influence anything downstream
        # (movement/damage capability calculations, and the save itself) —
        # the wave's legitimate progress shouldn't be lost over one bad entry,
        # but the unauthorized upgrade itself must never be credited.
        authorized_upgrades_used = [u for u in upgrades_used if u in valid_upgrades]
        wave_data["upgrades_used"] = authorized_upgrades_used

        # Buffs this token granted, placed on the wave's frame clock. The
        # validators below read their stat bonuses from it.
        frame_samples = wave_data.get("frame_samples", [])
        last_frame = max((s.get("frame", 0) for s in frame_samples), default=0)
        buff_timeline, wave_start_frame, buff_flags = BuffTimeline.from_grants(
            [g.model_dump() for g in token.bundle_buffs],
            wave_data.get("wave_start_frame"),
            last_frame,
        )
        wave_data["wave_start_frame"] = wave_start_frame
        flags.extend(buff_flags)

        # Active wave time on the frame clock (Start Wave → last sample),
        # capped by the wall clock so a client can't stretch it.
        wave_duration_seconds = min(
            token_elapsed_seconds,
            max(0, last_frame - wave_start_frame) / LOGIC_HZ,
        )

        # 2. Validate fire rate - each shots_fired entry must be spaced by at
        # least the weapon's cooldown. This gates the hit-count ceiling below
        # (shot_count is only trustworthy once this passes) and is itself
        # independent of elapsed real time, so it can't be gamed by simply
        # holding a token open.
        shots_fired = wave_data.get("shots_fired", [])
        attack_type = game_save.current_attack_type if game_save else "bullet"
        active_projectile = resolve_active_projectile(attack_type, authorized_upgrades_used)
        fire_rate_flags = self._validate_fire_rate(
            shots_fired, wave_data.get("shot_frames", []), active_projectile,
            attack_type, authorized_upgrades_used, buff_timeline
        )
        print(f"Fire rate validation flags: {len(fire_rate_flags)}")
        flags.extend(fire_rate_flags)

        # 3. Validate damage
        damage_flags = self._validate_damage(
            wave_data.get("total_damage", 0),
            wave_data.get("kills", 0),
            wave_data.get("enemy_deaths", []),
            token.wave_number,
            difficulty,
            wave_data.get("hits", {}),
            wave_data.get("dot_damage", 0),
            authorized_upgrades_used,
            attack_type,
            len(shots_fired),
            wave_data.get("shot_frames", []),
            buff_timeline
        )
        print(f"Damage validation flags: {len(damage_flags)}")
        flags.extend(damage_flags)

        # 4. Validate movement (frame-by-frame)
        # Recalculate player speed based on upgrades used (not token's initial speed)
        actual_player_stats = self._calculate_player_stats_from_upgrades(authorized_upgrades_used)
        dash_stats = self._calculate_dash_stats_from_upgrades(authorized_upgrades_used)
        print(f"DEBUG - Validating movement with speed: {actual_player_stats.get('speed', 200)} (from {len(authorized_upgrades_used)} upgrades), dash={dash_stats}")
        movement_flags = self._validate_movement(
            frame_samples,
            actual_player_stats.get("speed", 200),
            dash_stats,
            buff_timeline
        )
        print(f"Movement validation flags: {len(movement_flags)}")
        flags.extend(movement_flags)

        # 5. Validate kill counts
        kill_flags = self._validate_kills(
            wave_data.get("kills", 0),
            token.wave_number,
            difficulty,
            wave_data.get("enemy_deaths", [])
        )
        print(f"Kill validation flags: {len(kill_flags)}")
        flags.extend(kill_flags)

        # 6. Validate that every reported enemy type could actually spawn on
        # this wave (min_wave / boss-only gating) — closes the gap where an
        # arbitrary/impossible enemy type in enemy_deaths passed silently.
        enemy_type_flags = self._validate_enemy_types(
            wave_data.get("enemy_deaths", []),
            token.wave_number
        )
        print(f"Enemy type validation flags: {len(enemy_type_flags)}")
        flags.extend(enemy_type_flags)

        # 7. Pay fragments from the server's own plan for each reported
        # planned kill. The client's own total is only compared, never trusted.
        fragment_flags, credited_fragments = self._credit_planned_kills(
            token.wave_plan,
            wave_data.get("planned_kills", []),
            wave_data.get("enemy_deaths", [])
        )
        reported_fragments = wave_data.get("fragments_earned")
        if reported_fragments is not None and normalize_wallet(reported_fragments) != credited_fragments:
            print(f"Fragment mismatch: client={normalize_wallet(reported_fragments)}, server={credited_fragments}")
        print(f"Fragment flags: {len(fragment_flags)}, credited: {credited_fragments}")
        flags.extend(fragment_flags)

        print(f"Total flags: {len(flags)}, High severity: {len([f for f in flags if f.severity in ['high', 'critical']])}")

        # Token was already atomically marked used above.

        # If flags detected, save to flagged_waves
        if flags:
            await self._flag_wave(user_id, username, token.wave_number, flags, wave_data, token.to_dict())

        # Determine if wave is valid (allow minor flags)
        high_severity_flags = [f for f in flags if f.severity in ["high", "critical"]]
        critical_flags = [f for f in flags if f.severity == "critical"]

        # Update player stats even if there are some flags (unless critical)
        # This prevents legitimate players from losing progress due to minor validation issues
        new_wallet = None
        if not critical_flags:
            kills = wave_data.get("kills", 0)
            damage = wave_data.get("total_damage", 0)
            damage_taken = wave_data.get("damage_taken", 0)
            print(f"Updating stats - Kills: {kills}, Damage: {damage}, Wave: {token.wave_number}, Duration: {wave_duration_seconds:.1f}s (token {token_elapsed_seconds:.1f}s), Damage Taken: {damage_taken}")

            await self._update_player_stats_after_wave(
                user_id,
                kills,
                damage,
                token.wave_number,
                int(token_elapsed_seconds),
                damage_taken
            )

            # The plan's bonus is paid on completion only: a died-in wave was
            # never completed.
            wave_bonus = empty_wallet() if is_death or not token.wave_plan else normalize_wallet(token.wave_plan.bonus)

            # Evolution milestone (WaveManager.ts: every 6th completed wave
            # grants +1 polygon side for free, no purchase). It's a pure
            # function of wave_number so it's computed server-side rather
            # than trusted from the client - same reasoning as wave_bonus
            # above, and skipped on death for the same reason. The client
            # applies it locally *after* submitting the wave it fires on, so
            # it's never in that wave's own upgrades_used - it only needs to
            # be authorized starting the NEXT wave, which is exactly when
            # _save_game_state below folds it into current_upgrades.
            milestone_upgrade = (
                "polygon_upgrade" if not is_death and token.wave_number % 6 == 0 else None
            )

            # Create/update game save after wave completion
            new_wallet = await self._save_game_state(
                user_id, wave_data, token.wave_number, credited_fragments, wave_bonus, is_death,
                token.bundle_upgrades, milestone_upgrade,
                wave_duration_seconds=wave_duration_seconds,
                token=token,
                flags=flags
            )
        else:
            print(f"CRITICAL FLAGS DETECTED - Stats not updated: {critical_flags}")

        # Return validation result
        if high_severity_flags:
            print(f"Wave validation FAILED: {[f.description for f in high_severity_flags]}")
            return False, [f.description for f in high_severity_flags], new_wallet

        print(f"=== WAVE COMPLETION SUCCESS ===")
        return True, [], new_wallet

    async def reroll_upgrades(
        self,
        user_id: ObjectId,
        current_upgrades: List[str],
        attack_type: str,
        wave_number: int,
        difficulty_id: str = "normal",
        token_string: Optional[str] = None,
        wallet_after_reroll: Optional[Wallet] = None
    ) -> Dict[str, Any]:
        """
        Reroll upgrades for the current wave.
        Returns both the upgrade dicts and the OfferedUpgrade objects.
        """
        difficulty = get_difficulty(difficulty_id)

        # Roll new upgrades
        offered_upgrades = roll_offer_discounts(self._roll_upgrades(
            current_upgrades=current_upgrades,
            attack_type=attack_type,
            wave_number=wave_number,
            difficulty=difficulty
        ), difficulty)
        print(f"Rerolled upgrades for user {user_id}: {[u['id'] for u in offered_upgrades]}")

        # Record the reroll on the wave's own (still-open) validation token,
        # matched by exact token string for the same reason as
        # collect_upgrade_bundle: a mid-wave reload can leave two open tokens
        # for one wave, and the exact match guarantees the counters land on
        # the token that will actually be submitted at /waves/complete, where
        # they're read into the wave's GameRun snapshot. The new offer is
        # appended to offers_rolled too - a rerolled-away offer is a "seen
        # and not picked" event the pick-rate denominator needs. Best-effort:
        # this is analytics, not validation, so a stale/missing token logs and
        # moves on rather than blocking a reroll the save already paid for.
        if token_string:
            result = await self.wave_tokens_collection.update_one(
                {"token": token_string, "user_id": user_id, "used": False},
                {
                    "$inc": {"rerolls_used": 1, "reroll_commons_spent": REROLL_PRICE["amount"]},
                    "$push": {"offers_rolled": {
                        "upgrades": [u["id"] for u in offered_upgrades],
                        # What the player has left while looking at this new
                        # offer (reroll cost already deducted) - the
                        # affordability baseline for these three slots.
                        "wallet_at_roll": wallet_after_reroll,
                        "prices": [get_roll_price(u, u["discounted"], difficulty) for u in offered_upgrades],
                    }}
                }
            )
            if result.matched_count == 0:
                print(f"Reroll token not matched for user {user_id} - reroll not recorded on any wave token")

        # Create OfferedUpgrade objects with purchased=False
        from app.models.game_save import OfferedUpgrade
        offered_upgrade_objs = [
            OfferedUpgrade(id=u["id"], purchased=False, discounted=u["discounted"])
            for u in offered_upgrades
        ]

        return {
            "offered_upgrades": offered_upgrades,
            "offered_upgrade_objs": [u.model_dump() for u in offered_upgrade_objs]
        }

    def _roll_upgrades(
        self,
        current_upgrades: List[str],
        attack_type: str,
        wave_number: int,
        difficulty: Difficulty,
        count: int = 3,
        allow_variant_pity: bool = False
    ) -> List[Dict[str, Any]]:
        """
        Roll random upgrades based on per-wave rarity weights.

        allow_variant_pity is set by the wave-start roll only. Rerolls leave it
        False so a player who doesn't want the guaranteed variant can reroll
        into an ordinary offer.
        """
        # Curses and visual effects are never part of the wave-start offer:
        # curses only surface through the client-side mid-wave bundle pickup,
        # and the frontend's offer-screen lookup table excludes both (see
        # UpgradeModal.loadBackendUpgrades / WaveValidation's offline roll) —
        # rolling them here made the backend hand out ids the frontend
        # couldn't resolve, silently shrinking the offer below `count`.
        available_upgrades = [
            upgrade for upgrade in UPGRADES.values()
            if not upgrade.get("curse")
            and upgrade.get("type") != "visual_effect"
            # Starting upgrades are granted at run start, never sold. They're
            # already in current_upgrades, so can_apply_upgrade would reject
            # the non-stackable ones anyway — but a stackable one would slip
            # through, and offering something the player already has is a
            # wasted slot either way.
            and not upgrade.get("starting")
            and can_apply_upgrade(upgrade["id"], current_upgrades, attack_type)
        ]

        if not available_upgrades:
            return []

        # Variant pity (wave-start offer only). Drawn from available_upgrades
        # rather than UPGRADES so the forced picks still clear
        # can_apply_upgrade - owning none of the pool already implies that
        # today, but it stops being true the moment a variant gains a
        # dependentOn. An attack type with no pool, or one whose picks all
        # filtered out, falls through to the ordinary roll below.
        if allow_variant_pity and wave_number == VARIANT_PITY_WAVE:
            pity_pool = VARIANT_PITY_POOL.get(attack_type, [])
            if pity_pool and not any(v in current_upgrades for v in pity_pool):
                forced = [u for u in available_upgrades if u["id"] in pity_pool]
                if forced:
                    return random.sample(forced, min(count, len(forced)))

        selected = []
        attempts = 0
        max_attempts = 100

        while len(selected) < count and attempts < max_attempts:
            # Pick rarity
            rarity = self._pick_rarity(wave_number, difficulty)

            # Filter by rarity
            rarity_upgrades = [u for u in available_upgrades if u["rarity"] == rarity]

            if rarity_upgrades:
                upgrade = random.choice(rarity_upgrades)

                # Avoid duplicates (unless stackable)
                if upgrade not in selected or upgrade.get("stackable"):
                    selected.append(upgrade)

            attempts += 1

        return selected[:count]

    def _pick_rarity(self, wave_number: int, difficulty: Difficulty) -> str:
        """Pick a rarity based on the per-wave rarity weights"""
        return self._weighted_rarity_choice(difficulty.get_rarity_weights(wave_number))

    def _weighted_rarity_choice(self, weights: Dict[str, float]) -> str:
        """Pick a rarity from an arbitrary weights dict (rarity -> probability)"""
        rand = random.random()
        cumulative = 0.0

        for rarity, weight in weights.items():
            cumulative += weight
            if rand < cumulative:
                return rarity

        return "common"

    def _sum_stat_modifiers(
        self,
        current_upgrades: List[str],
        target: str,
        stat: str
    ) -> Tuple[float, float]:
        """
        Sum flat and percent stat_modifier upgrades for a given (target, stat)
        pair. Mirrors UpgradeModifierSystem.addModifier's linear-sum semantics
        for ordinary multiplicative stats ("5%+5%=10%, not 10.25%") — this is
        the accumulation rule every stat_modifier upgrade follows UNLESS its
        class overrides onApply() with a custom hook. The one confirmed
        exception (explosion_damage_percent_* compounding per stack instead)
        is deliberately NOT routed through this helper — see
        _calculate_max_damage_per_hit.

        Returns (flat_total, percent_total). Caller combines as
        (base + flat_total) * (1 + percent_total).
        """
        flat_total = 0.0
        percent_total = 0.0

        for upgrade_id in current_upgrades:
            upgrade = UPGRADES.get(upgrade_id)
            if not upgrade or upgrade.get("type") != "stat_modifier":
                continue
            if upgrade.get("target") != target or upgrade.get("stat") != stat:
                continue

            value = upgrade.get("value", 0)
            if upgrade.get("isMultiplier", False):
                percent_total += value
            else:
                flat_total += value

        return flat_total, percent_total

    # Player stats this method derives, and the upgrade `stat` name each maps
    # to (see _sum_stat_modifiers).
    PLAYER_STAT_MAPPING = {
        "speed": "speed",
        "maxHealth": "max_health",
        "health": "health",
        "polygonSides": "polygon_sides"
    }

    def max_health_delta(self, old_upgrades: List[str], new_upgrades: List[str]) -> float:
        """Max health gained (or lost) by going from one upgrade list to another.

        The client adds the same amount to current health, so the server
        saved health moves by this much too.
        """
        old_max = self._calculate_player_stats_from_upgrades(old_upgrades)["max_health"]
        new_max = self._calculate_player_stats_from_upgrades(new_upgrades)["max_health"]
        return new_max - old_max

    def _calculate_player_stats_from_upgrades(self, current_upgrades: List[str]) -> Dict[str, float]:
        """Calculate player stats based on applied upgrades"""
        stats = {
            "health": 100,
            "max_health": 100,
            "speed": 200,
            "damage": 10,
            "polygon_sides": 3
        }

        for player_stat, stat_key in self.PLAYER_STAT_MAPPING.items():
            flat, percent = self._sum_stat_modifiers(current_upgrades, "player", player_stat)
            stats[stat_key] = (stats[stat_key] + flat) * (1 + percent)

        print(f"Calculated player stats from {len(current_upgrades)} upgrades: speed={stats['speed']}, max_health={stats['max_health']}")
        return stats

    # Dash mechanics mirror the frontend exactly. Speed and duration are the
    # burst itself, which lives on Player (dashSpeed/dashDuration in
    # frontend/src/game/entities/Player.ts); the cooldown is the charge queue's,
    # and it now sits in dash_ability's `activation` block — the same value is
    # mirrored into app/core/data/upgrades.json, alongside the
    # dash_speed_*/dash_cooldown_*/double_dash/triple_dash values applied below.
    DASH_BASE_SPEED = 500.0
    DASH_BASE_COOLDOWN_MS = 1500.0
    DASH_DURATION_MS = 200.0

    def _calculate_dash_stats_from_upgrades(self, current_upgrades: List[str]) -> Dict[str, float]:
        """
        Calculate the player's max legitimate dash burst speed, cooldown, and
        charge count from owned upgrades. Dash is entirely gated on owning
        dash_ability — AbilitySystem.activate() refuses to dispatch onActivate
        for an upgrade that isn't in the ledger, so without it max_dash_charges
        is 0 and dash contributes nothing.
        """
        if "dash_ability" not in current_upgrades:
            return {
                "max_dash_speed": 0.0,
                "dash_cooldown_ms": self.DASH_BASE_COOLDOWN_MS,
                "dash_duration_ms": 0.0,
                "max_dash_charges": 0,
            }

        _, speed_percent = self._sum_stat_modifiers(current_upgrades, "player", "dashSpeed")
        _, cooldown_percent = self._sum_stat_modifiers(current_upgrades, "player", "dashCooldown")

        max_dash_charges = 1
        if "triple_dash" in current_upgrades:
            max_dash_charges = 3
        elif "double_dash" in current_upgrades:
            max_dash_charges = 2

        return {
            "max_dash_speed": self.DASH_BASE_SPEED * (1 + speed_percent),
            "dash_cooldown_ms": self.DASH_BASE_COOLDOWN_MS * (1 + cooldown_percent),
            "dash_duration_ms": self.DASH_DURATION_MS,
            "max_dash_charges": max_dash_charges,
        }

    def _try_consume_dash_bursts(
        self,
        count: int,
        window_start_ms: float,
        window_end_ms: float,
        slot_ready_times: List[float],
        queue_tail_ms: float,
        cooldown_ms: float
    ) -> Tuple[bool, List[float], float]:
        """
        Attempt to consume `count` dash charges with each use's earliest
        possible time falling within [window_start_ms, window_end_ms].

        Mirrors Player.ts:674-684's recharge queue exactly: every charge use
        (regardless of which of the up-to-3 slots is used) schedules its next
        ready time off the shared queue tail, not off "now" — so charges
        cannot all recharge in parallel even with 3 max charges. Returns
        (ok, new_slot_ready_times, new_queue_tail); state is unchanged if not ok.
        """
        slots = list(slot_ready_times)
        tail = queue_tail_ms
        cursor = window_start_ms

        for _ in range(count):
            idx = min(range(len(slots)), key=lambda i: slots[i])
            available_at = max(cursor, slots[idx])
            if available_at > window_end_ms:
                return False, slot_ready_times, queue_tail_ms
            new_ready = max(available_at, tail) + cooldown_ms
            slots[idx] = new_ready
            tail = new_ready
            cursor = available_at

        return True, slots, tail

    # Per-projectile damage/pierce/cooldown/pellet-count all come from
    # app/core/projectile_data.py / app/core/data/projectiles.json - only
    # bullet is currently selectable, and no upgrade currently changes fire
    # rate for any projectile.
    # Grace on the minimum gap between consecutive shots, for client clock/
    # event-loop jitter - same spirit as the movement check's walk tolerance.
    FIRE_RATE_TOLERANCE = 0.15

    # A wave token's own expiry doesn't need to model wave-specific timing at
    # all - there's no benefit to it outliving the user's own login session
    # (a stale auth token would already be rejected first), so it's just set
    # to match access_token_expire_minutes. The fire-rate ceiling no longer
    # depends on elapsed real time at all (see _validate_fire_rate /
    # shots_fired below), so there's nothing left for a long-lived token to
    # exploit by sitting unsubmitted.
    WAVE_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60

    # Bundles are luck-based bonus loot, not a metered resource like kills or
    # shots, so there's no exact count to validate against. Instead we cap
    # grants per wave against a generous multiple of the expected count
    # (enemy_count * drop_chance) - comfortably covers legitimate variance
    # while still bounding a script hammering this endpoint to a small,
    # fixed number of free upgrades instead of unlimited. Guaranteed boss
    # piles are added on top unmultiplied, and whatever a wave leaves unspent
    # rolls into the next (see _bundle_grant_cap / _unspent_bundle_grants).
    BUNDLE_GRANT_SAFETY_MULTIPLIER = 4
    MIN_BUNDLE_GRANTS_PER_WAVE = 2
    BUNDLE_RARITY_ORDER = ["common", "uncommon", "rare", "epic", "legendary"]

    def _bundle_grant_cap(self, difficulty: Difficulty, wave_number: int) -> int:
        """
        Bundle grants a wave's own token allows, before any carryover.

        Random drops: each enemy type's share of the wave's spawn pool times
        its own per-bundle drop chance (mirrors Enemy.ts's bundleDropChance;
        difficulty.get_bundle_drop_chance() is only the fallback for types
        with none of their own) and its bundle_drop_max, scaled by
        BUNDLE_GRANT_SAFETY_MULTIPLIER.

        Scheduled boss spawns (e.g. wave 10's dodecahedron) sit outside the
        regular spawn_weights pool entirely - mirrors
        calculate_expected_health_spawned, which adds them "on top" for the
        same reason. A boss with a guaranteed drop scatters a fixed pile
        (Dodecahedron.ts's NORMAL_DROPS / ArrowHeadConfig.drops, up to 22
        bundles), so its full bundle_drop_max goes straight onto the cap
        rather than into the multiplied expectation - counting the pile as
        one expected bundle let the pile alone overrun the cap.
        """
        enemy_count = difficulty.get_enemy_count(wave_number)
        spawn_weights = difficulty.get_spawn_weights(wave_number)
        total_weight = sum(w["weight"] for w in spawn_weights) or 1.0
        expected = sum(
            enemy_count * (w["weight"] / total_weight)
            * get_enemy_bundle_drop_chance(w["type"], difficulty, wave_number)
            * get_enemy_bundle_drop_max(w["type"])
            for w in spawn_weights
        )
        guaranteed = 0
        for boss_type in (difficulty.get_scheduled_boss_spawns(wave_number) or []):
            chance = get_enemy_bundle_drop_chance(boss_type, difficulty, wave_number)
            if chance >= 1:
                guaranteed += get_enemy_bundle_drop_max(boss_type)
            else:
                expected += chance * get_enemy_bundle_drop_max(boss_type)
        return max(
            self.MIN_BUNDLE_GRANTS_PER_WAVE,
            math.ceil(expected * self.BUNDLE_GRANT_SAFETY_MULTIPLIER)
        ) + guaranteed

    def _unspent_bundle_grants(self, difficulty: Difficulty, token: WaveValidationToken) -> int:
        """
        Grant allowance a completed wave's token left unused. Bundles lie on
        the ground for minutes (DroppedUpgradeBundle.timeLeft) and survive
        wave transitions - e.g. a boss pile left alone through the shop and
        collected next wave - so this becomes GameSave.bundle_grant_carryover
        and is added onto the next wave's token. It already includes the
        token's own carryover, so an untouched pile keeps rolling forward
        until it's collected. Total grants over a run stay bounded by the sum
        of every wave's cap - carryover only moves allowance, never adds it.
        """
        cap = self._bundle_grant_cap(difficulty, token.wave_number) + token.bundle_grant_carryover
        return max(0, cap - token.bundles_granted)

    @staticmethod
    def _pending_buff_grants(pending: List[Dict[str, Any]]) -> List[BundleBuffGrant]:
        """Queued ledger entries for a new token, from GameSave.pending_bundle_buffs."""
        return [
            BundleBuffGrant(
                id=rolled["buff"],
                granted_frame=0,
                duration_ticks=ms_to_ticks(rolled["duration"]),
                stats=rolled.get("stats", {}),
                queued=True,
            )
            for rolled in pending
        ]

    async def collect_upgrade_bundle(
        self,
        user_id: ObjectId,
        wave_number: int,
        client_bundle_tier: int,
        token_string: str,
        offer_open: bool = True,
        client_frame: int = 0
    ) -> Tuple[bool, List[str], List[BuffRoll], Optional[str]]:
        """
        Roll and grant a mid-wave upgrade-bundle pickup.

        Mirrors MainScene.ts's client-side bundle roll (first slot is a
        regular upgrade at the bundle's tier, remaining slots are 25% curse /
        15% buff / 60% regular at a re-rolled tier <= the bundle's, 1-4
        items, no duplicates within one bundle) so the "at least one item
        matches the bundle's own rarity" guarantee the client displayed still
        holds. A buff slot is 50/50 buff or debuff; see _pick_bundle_buff for
        which buffs can be granted online.
        The bundle's tier is the client's own claim (it was rolled at drop
        time, before pickup), but clamped to the highest tier this wave's
        difficulty can actually drop - a client can't claim e.g. legendary on
        wave 1. What actually bounds abuse is the per-wave grant cap (see
        BUNDLE_GRANT_SAFETY_MULTIPLIER) via an atomic counter on the wave's
        own (still-open) validation token, not the claimed tier - a
        malicious client always claiming the best plausible tier still only
        gets a handful of grants per wave.

        offer_open is the client's claim that the wave-select offer is still
        buyable (see BundlePickupRequest); when set, whatever is unbought in
        that offer is excluded from the roll so loot can't hand out - or
        invalidate - a card the shop is about to sell.

        Free - no cost deducted, same as dev-tool upgrade grants. Recorded
        against this wave's own validation token (bundle_upgrades), NOT the
        game save - it only becomes a permanent part of the save once
        complete_wave() actually completes this wave (success or death),
        same as every other upgrade source. This is deliberate: it lets the
        upgrade apply for the rest of THIS run immediately (the client
        applies it locally right away), while quitting mid-wave without ever
        completing it drops the grant entirely, same as it drops in-progress
        kills/damage - so bundle pickups can't be used to farm permanent
        upgrades by repeatedly grabbing loot and quitting before the wave
        completes.

        Granted buffs are recorded on the token's bundle_buffs ledger with
        their window start (client_frame, bounded by _bound_grant_frame).
        Buffs end with the wave, so they are never written to the save.
        """
        game_save = await self.game_save_repo.find_by_user_id(user_id)
        if not game_save:
            return False, [], [], "No active game found"

        difficulty = get_difficulty(game_save.difficulty_id)

        # This wave's own cap, plus whatever earlier waves left unspent (the
        # token's bundle_grant_carryover, added inside the filter below) -
        # bundles left on the ground, like a boss pile ignored through the
        # shop, get picked up against the NEXT wave's token.
        max_grants = self._bundle_grant_cap(difficulty, wave_number)

        # Matched by the exact token string (not just user_id + wave_number,
        # which isn't guaranteed unique - a mid-wave reload can leave a
        # second, never-completed token sitting unused for the same wave).
        # Matching the token the client is actually holding guarantees the
        # grant lands where /waves/complete will later look for it.
        token_doc = await self.wave_tokens_collection.find_one_and_update(
            {
                "token": token_string,
                "user_id": user_id,
                "wave_number": wave_number,
                "used": False,
                # $ifNull: tokens issued before bundle_grant_carryover existed.
                "$expr": {"$lt": [
                    "$bundles_granted",
                    {"$add": [max_grants, {"$ifNull": ["$bundle_grant_carryover", 0]}]}
                ]}
            },
            {"$inc": {"bundles_granted": 1}}
        )
        if not token_doc:
            return False, [], [], "Bundle grant limit reached for this wave, or wave token invalid/expired"

        token = WaveValidationToken.from_mongo(token_doc)

        # Include this token's own already-granted bundle upgrades (not yet
        # persisted to the save) so back-to-back pickups in the same wave
        # still see each other for dependency/duplicate checks.
        current_upgrades = list(game_save.current_upgrades) + list(token.bundle_upgrades)
        attack_type = game_save.current_attack_type
        picked: List[str] = []

        # Whatever is still unbought in the player's wave-select offer is off
        # the bundle table. The offer is rolled at wave *completion* (the
        # client's GameManager.completeWave pre-loads the next wave via
        # /waves/start), which is before the player has walked over the bundles
        # still on the ground and before the modal is even opened - so without
        # this, the offer roll and the bundle roll each see the upgrade as
        # unowned and can both pick it. On a one-stack upgrade (ricochet) that
        # leaves a card in the modal that can never be bought.
        # Only while the offer is actually buyable (offer_open), which is just
        # the gap between a wave completing and the player pressing Start
        # Wave. offered_upgrades stays on the save for the whole following
        # wave, but there's no mid-wave reroll and no way to buy from it, so
        # excluding those ids then would hold <=3 upgrades out of the loot
        # pool every single wave - and specifically the expensive ones the
        # player couldn't afford, which is the normal reason cards go unbought.
        # Within the window an id leaves the set as soon as it's bought, or
        # wholesale when a reroll replaces the offer (nothing records what was
        # rerolled past - there is no "decline").
        # Mirrors MainScene.ts's offline roll (WaveValidation.getPendingOfferIds).
        offered_ids = (
            {u.id for u in game_save.offered_upgrades if not u.purchased}
            if offer_open
            else set()
        )

        def pick_from_pool(curse: bool, max_tier: int) -> Optional[str]:
            for tier in range(max_tier, -1, -1):
                rarity = self.BUNDLE_RARITY_ORDER[tier]
                candidates = [
                    u["id"] for u in UPGRADES.values()
                    if bool(u.get("curse")) == curse
                    and u["rarity"] == rarity
                    and u["id"] not in picked
                    and u["id"] not in offered_ids
                    # Never drop a run-start ability from a bundle. Owning it
                    # already makes can_apply_upgrade say no, but a save that
                    # predates the ability would otherwise "win" it as loot.
                    and not u.get("starting")
                    # Variants are never bundle loot - mirrors
                    # MainScene.pickRegularUpgrade. incompatibleWith already
                    # stops a bundle swapping an ACTIVE variant, but a bundle
                    # is a silent auto-apply and picking your bullet type is a
                    # run-defining choice that belongs to the post-wave modal.
                    and u.get("type") != "variant"
                    and can_apply_upgrade(u["id"], current_upgrades + picked, attack_type)
                ]
                if candidates:
                    return random.choice(candidates)
            return None

        weights = difficulty.get_bundle_rarity_weights(wave_number)
        max_possible_tier = max(
            (t for t, rarity in enumerate(self.BUNDLE_RARITY_ORDER) if weights.get(rarity, 0) > 0),
            default=0
        )
        # Dodecahedron always force-drops 1-2 legendary-tier bundles client-side
        # (Dodecahedron.ts's DropBundles, the only enemy that does this),
        # independent of the wave's own organic bundle-rarity odds. A wave's
        # weights having legendary at 0 means legendary shouldn't be won by
        # luck yet, not that a dodecahedron's own guaranteed drop is fake -
        # recognize it as a legitimate claim on any wave one is scheduled.
        if "dodecahedron" in (difficulty.get_scheduled_boss_spawns(wave_number) or []):
            max_possible_tier = max(max_possible_tier, self.BUNDLE_RARITY_ORDER.index("legendary"))
        bundle_tier = max(0, min(client_bundle_tier, max_possible_tier))

        # First slot always a regular upgrade at the bundle's own tier
        # (falls back to lower tiers if that pool is exhausted).
        first = pick_from_pool(curse=False, max_tier=bundle_tier)
        if first:
            picked.append(first)

        weight_sum = sum(weights[self.BUNDLE_RARITY_ORDER[t]] for t in range(bundle_tier + 1)) or 1.0

        def roll_item_tier() -> int:
            roll = random.random() * weight_sum
            for t in range(bundle_tier + 1):
                roll -= weights[self.BUNDLE_RARITY_ORDER[t]]
                if roll <= 0:
                    return t
            return 0

        picked_buffs: List[Dict[str, Any]] = []
        count = random.randint(1, 4)
        for _ in range(1, count):
            roll = random.random()
            if 0.25 <= roll < 0.4:
                drop = self._pick_bundle_buff(roll_item_tier(), random.random() < 0.5, picked_buffs)
                if drop:
                    picked_buffs.append(drop)
                continue
            item = pick_from_pool(curse=roll < 0.25, max_tier=roll_item_tier())
            if item:
                picked.append(item)

        roll_ctx: BuffRollContext = {
            "wave": wave_number,
            "difficulty_id": game_save.difficulty_id,
            "upgrades": current_upgrades + picked,
        }
        rolled_buffs = [roll_drop(drop, roll_ctx, DROP_DEFAULTS) for drop in picked_buffs]
        granted_frame = self._bound_grant_frame(client_frame, token.created_at)
        grants = [
            BundleBuffGrant(
                id=rolled["buff"],
                granted_frame=granted_frame,
                duration_ticks=ms_to_ticks(rolled["duration"]),
                stats=rolled["stats"],
                queued=offer_open,
            ).model_dump()
            for rolled in rolled_buffs
        ]

        push: Dict[str, Any] = {}
        # Between waves the grant is saved right away (below), so it isn't
        # also listed for complete_wave to record a second time.
        if picked and not offer_open:
            push["bundle_upgrades"] = {"$each": picked}
        if grants:
            push["bundle_buffs"] = {"$each": grants}
        if push:
            await self.wave_tokens_collection.update_one({"_id": token_doc["_id"]}, {"$push": push})

        if offer_open:
            # Survives a reload: start_wave seeds the next token's cap count
            # and queued buffs from these. $push/$inc so pickups can't clobber each other.
            from app.models.game_save import UpgradeEntry
            now_ms = int(datetime.utcnow().timestamp() * 1000)
            save_push: Dict[str, Any] = {}
            if picked:
                save_push["current_upgrades"] = {"$each": picked}
                save_push["upgrade_history"] = {"$each": [
                    UpgradeEntry(upgrade_id=uid, purchased_at=now_ms, wave_number=wave_number).model_dump()
                    for uid in picked
                ]}
            if rolled_buffs:
                save_push["pending_bundle_buffs"] = {"$each": [dict(r) for r in rolled_buffs]}
            save_update: Dict[str, Any] = {"$inc": {"intermission_bundles_granted": 1}}
            if picked:
                # $inc, like the counter, so concurrent pickups can't clobber each other.
                health_delta = self.max_health_delta(current_upgrades, current_upgrades + picked)
                if health_delta:
                    save_update["$inc"]["current_health"] = health_delta
                    save_update["$inc"]["current_max_health"] = health_delta
            if save_push:
                save_update["$push"] = save_push
            await self.game_save_repo.collection.update_one({"_id": game_save.id}, save_update)

        return True, picked, rolled_buffs, None

    # Positive buffs the validators know how to credit (movement, fire rate
    # and damage read BuffTimeline). Debuffs only weaken the player, so they're
    # always allowed. Kept as a safety net: a new offensive buff stays
    # offline-only until its validation exists.
    ONLINE_SAFE_BUFFS = {
        "mending", "toughness_1", "toughness_2",
        "haste_1", "haste_2", "haste_3", "frenzy",
        "wrath_1", "wrath_2", "wrath_3", "wrath_4", "wrath_5",
        "burning_bullets_1", "burning_bullets_2", "burning_bullets_3",
        "burning_bullets_4", "burning_bullets_5",
        "poison_tipped_rounds_1", "poison_tipped_rounds_2", "poison_tipped_rounds_3",
        "poison_tipped_rounds_4", "poison_tipped_rounds_5",
    }

    def _pick_bundle_buff(
        self, max_tier: int, debuff: bool, exclude: List[Dict[str, Any]]
    ) -> Optional[Dict[str, Any]]:
        """Port of MainScene.pickBundleBuff, limited to online-grantable buffs. Falls back to lower tiers."""
        for tier in range(max_tier, -1, -1):
            rarity = self.BUNDLE_RARITY_ORDER[tier]
            candidates = []
            for drop in BUNDLE_BUFF_DROPS:
                buff = get_buff(drop["buff"])
                if not buff or bool(buff.get("isDebuff")) != debuff or buff.get("rarity") != rarity:
                    continue
                if "player" not in buff.get("appliesTo", []) or drop in exclude:
                    continue
                if not debuff and drop["buff"] not in self.ONLINE_SAFE_BUFFS:
                    continue
                candidates.append(drop)
            if candidates:
                return random.choice(candidates)
        return None

    def _bound_grant_frame(self, client_frame: int, token_created_at: datetime) -> int:
        """
        The client's frame, capped at the most ticks that can have passed
        since the token was issued. The fixed-step loop never runs faster than
        real time and the client resets its counter only after /waves/start
        returns, so the cap holds; pauses only lower the real frame.
        """
        elapsed_s = max(0.0, (datetime.utcnow() - token_created_at).total_seconds())
        return max(0, min(client_frame, int(elapsed_s * LOGIC_HZ) + LOGIC_HZ))

    def _calculate_max_damage_per_hit(
        self, current_upgrades: List[str], attack_type: str
    ) -> Dict[str, float]:
        """
        Max legitimate damage for a single primary hit and a single explosion
        hit, from owned upgrades. Mirrors CollisionManager.ts's damage
        pipeline, which applies two independent modifier pools in sequence:

        1. An attack-type-target pool (bullet_damage_* under target "bullet",
           laser_damage_* under "laser"; shattered_bullet_* curses) - this is
           the primary hit's OWN damage, and is NOT applied to explosions
           (CollisionManager gates it on `projectile.damageSource !==
           'explosion'` - explosions already got their own damage from the
           modifyExplosion hook below, and re-adding the primary's own
           attack-specific bonus would double it).
        2. An "attack"-target pool (damage_*: percent, genuinely universal -
           no attack-type restriction on purchase; damage_reduc_* curses) -
           applied to BOTH the primary hit and the explosion, since this one
           really is meant to buff all damage sources equally.

        Explosion damage additionally has its own upgrades that bypass both
        generic pools entirely: each owned instance's modifyExplosion hook
        runs sequentially against a shared explosion object
        (explosion_damage_*.ts: flat variants do `explosion.damage += value`,
        percent variants do `explosion.damage *= 1 + value`). Percent
        instances therefore COMPOUND per stack rather than summing into one
        combined percentage - two 5% stacks yield 1.05*1.05=1.1025x, not
        1.10x. The ceiling-maximizing order (given any purchase-order
        interleaving) is flats-first-then-percents, since adding before
        multiplying never decreases the result for positive values.

        Buckshot is a special case within the primary pool: each pellet only
        deals a fraction of the resolved buckshot_bullets damage
        (BuckshotBullet.OnSpawn(): `pellet.damage = this.damage * fraction`,
        applied AFTER both modifier pools above, not before - see
        get_pellet_damage_fraction). Every pellet-enemy collision reports as
        its own 'primary' hit (BuckshotPellet never overrides
        Projectile.damageSource), so the per-hit ceiling must reflect the
        per-pellet damage, not the pre-split buckshot_bullets base.

        The attack-type-targeted pool is keyed by attack_type itself
        (bullet_damage_* under "bullet", laser_damage_* under "laser"), so
        each attack type only credits its own upgrades. The laser's per-hit
        distance falloff and pierce-reduction multipliers (Laser.ts) are both
        <= 1, so the resolved damage above is already the per-hit ceiling.
        This includes the laser's bounced segments (reflection_*) and its
        re-hits of an already-hit enemy: a bounce adds no damage multiplier
        of its own, falloff measures cumulative path length across segments,
        and the pierce-reduction multiplier compounds across every hit the
        shot lands (re-hits included), so bounces and re-hits can only lower
        a hit, never raise it above the straight-beam ceiling.
        """
        active_projectile = resolve_active_projectile(attack_type, current_upgrades)
        primary_base = get_base_damage(active_projectile)

        flat_target, percent_target = self._sum_stat_modifiers(current_upgrades, attack_type, "damage")
        flat_attack, percent_attack = self._sum_stat_modifiers(current_upgrades, "attack", "damage")

        max_primary = (primary_base + flat_target) * (1 + percent_target)
        max_primary = (max_primary + flat_attack) * (1 + percent_attack)
        max_primary *= get_pellet_damage_fraction(active_projectile)

        # Explosion hits only exist in the bullet pipeline (explosive_bullets
        # and explosion_on_kill are bullet-only, never offered to other attack
        # types), so other attack types get a zero ceiling: any explosion
        # damage they report is false by construction.
        max_explosion = 0.0
        if attack_type == "bullet":
            # Flat explosion-damage upgrades follow the generic linear-sum rule
            # (safe to route through the shared helper); percent ones don't -
            # see the compounding note above - so they're accumulated separately.
            flat_explosion, _ = self._sum_stat_modifiers(current_upgrades, "bullet", "explosionDamage")
            explosion_multiplier = 1.0
            for upgrade_id in current_upgrades:
                upgrade = UPGRADES.get(upgrade_id)
                if (
                    upgrade
                    and upgrade.get("type") == "stat_modifier"
                    and upgrade.get("target") == "bullet"
                    and upgrade.get("stat") == "explosionDamage"
                    and upgrade.get("isMultiplier", False)
                ):
                    explosion_multiplier *= (1 + upgrade.get("value", 0))

            max_explosion = (get_explosion_defaults()["damage"] + flat_explosion) * explosion_multiplier
            max_explosion = (max_explosion + flat_attack) * (1 + percent_attack)

        return {
            "max_primary": max_primary,
            "max_explosion": max_explosion,
        }

    def _calculate_max_hits_per_shot(
        self, current_upgrades: List[str], attack_type: str
    ) -> int:
        """
        Max enemies a single cooldown-gated Player.shoot() discharge could
        legitimately hit: one projectile per polygon side (Player.ts's vertex
        fanout - polygon_sides itself, not a separate upgrade multiplier),
        times pellets-per-vertex (base max_pellets from projectile data, plus
        denser_shells stacks - only meaningful when buckshot_bullets is
        active, and denser_shells' purchase-time dependency already
        guarantees that), times max unique enemies each projectile can
        pierce (base pierce from projectile data; bullet_pierce_1 /
        laser_pierce_* stacks add +1 each, up to their own maxStacks).
        Pellet and pierce modifiers are summed from the attack_type's own
        target pool. The laser's hitscan beam fits the same bound through its
        pierce budget rather than per-enemy uniqueness: Laser.ts keeps no
        per-enemy dedup, so a bounced segment may re-hit an enemy an earlier
        segment already hit, but every landed hit - unique enemy or re-hit -
        spends one charge of ONE pierce budget shared across all segments,
        so a projectile reports at most pierce enemy hits per discharge no
        matter how much the beam bounces (reflection_*); beam thickness only
        decides which enemies compete for that budget. Keep the shared
        budget in Laser.ts; it is load-bearing for this bound, not just a
        balance choice - per-segment pierce budgets would break this ceiling
        (bounces * pierce hits per shot). The bounce delay only skews hit
        timestamps up to (pierce - 1) * bounceDelay behind the shot; nothing
        here validates
        hit timing against geometry, and the skew stays well under one laser
        cooldown, so delayed bounce hits need no special handling.
        """
        derived_stats = self._calculate_player_stats_from_upgrades(current_upgrades)
        sides = max(3, min(12, int(derived_stats["polygon_sides"])))

        active_projectile = resolve_active_projectile(attack_type, current_upgrades)

        _, base_pellets = get_pellet_range(active_projectile)
        flat_pellets, _ = self._sum_stat_modifiers(current_upgrades, attack_type, "maxPellets")
        pellets = base_pellets + flat_pellets

        flat_pierce, _ = self._sum_stat_modifiers(current_upgrades, attack_type, "pierce")
        pierce = get_base_pierce(active_projectile) + flat_pierce

        return int(sides * pellets * pierce)

    def _validate_fire_rate(
        self,
        shots_fired: List[float],
        shot_frames: List[int],
        projectile: str,
        attack_type: str,
        current_upgrades: List[str],
        buff_timeline: BuffTimeline
    ) -> List[FlagReason]:
        """
        Validate that consecutive weapon discharges respect the active
        projectile's fire cooldown (app/core/projectile_data.py - mirrors
        that projectile class's own SetDefaults() cooldown; see
        resolve_active_projectile for how the active projectile is
        determined from attack_type + owned upgrades). shots_fired is a list
        of ms-since-wave-start timestamps, one per Player.shoot() call that
        passed its own cooldown check client-side (see Player.ts) - NOT one
        per hit (a single discharge can produce many hits at once, see
        _calculate_max_hits_per_shot).
        shot_frames places each shot on the buff timeline: a granted fire-rate
        buff divides the cooldown like Player.shoot does. Without matching
        frames no buff is credited.
        Cooldown stat_modifier upgrades (fast_flash: flat -50ms, target
        "laser") shorten the base like Player.shoot's modifier probe does -
        (base + flat) * (1 + percent), no clamp, mirroring the client.
        """
        flags = []
        flat_cd, percent_cd = self._sum_stat_modifiers(current_upgrades, attack_type, "cooldown")
        cooldown_ms = (get_fire_cooldown_ms(projectile) + flat_cd) * (1 + percent_cd)
        base_min_gap_ms = cooldown_ms * (1 - self.FIRE_RATE_TOLERANCE)

        frames: List[Optional[int]] = (
            list(shot_frames) if len(shot_frames) == len(shots_fired) else [None] * len(shots_fired)
        )
        ordered = sorted(zip(shots_fired, frames), key=lambda s: s[0])
        for i in range(1, len(ordered)):
            (prev_ms, prev_frame), (curr_ms, curr_frame) = ordered[i - 1], ordered[i]
            gap = curr_ms - prev_ms
            min_gap_ms = base_min_gap_ms
            if prev_frame is not None and curr_frame is not None:
                fire_rate = buff_timeline.apply("fireRate", 1.0, min(prev_frame, curr_frame), max(prev_frame, curr_frame))
                min_gap_ms = base_min_gap_ms / max(0.1, fire_rate)
            if gap < min_gap_ms:
                deviation = ((min_gap_ms - gap) / min_gap_ms) * 100
                flags.append(FlagReason(
                    category="fire_rate",
                    severity="critical" if deviation > 100 else "high",
                    description="Consecutive shots fired faster than the weapon's cooldown allows",
                    expected=min_gap_ms,
                    actual=gap,
                    deviation_percent=deviation
                ))

        return flags

    def _validate_damage(
        self,
        reported_damage: int,
        kills: int,
        enemy_deaths: List[Dict[str, Any]],
        wave: int,
        difficulty: Difficulty,
        hits: Dict[str, Dict[str, int]],
        dot_damage: int,
        upgrades_used: List[str],
        attack_type: str,
        shot_count: int,
        shot_frames: List[int],
        buff_timeline: BuffTimeline
    ) -> List[FlagReason]:
        """
        Validate damage dealt is reasonable. reported_damage is hits + DoT.
        `hits` is bucketed by the buff signature each projectile was fired
        with (Projectile.buffSignature): each bucket's buffs must have been
        granted and active together, and its hits are bounded by the shots
        fired while they were. Shots without matching frames credit no buffs.
        The minimum-damage floor is enemy-health based, so it's attack-type
        agnostic (a kill costs its HP whatever dealt it); the per-hit and
        per-shot ceilings take attack_type and bound by that attack's own
        upgrade pools.
        """
        flags = []

        # Calculate enemy type counts
        enemy_counts = {}
        for death in enemy_deaths:
            enemy_type = death.get("type", "triangle")
            enemy_counts[enemy_type] = enemy_counts.get(enemy_type, 0) + 1

        # Calculate minimum required damage
        min_damage = calculate_minimum_damage_required(wave, enemy_counts, difficulty)

        if reported_damage < min_damage * 0.8:
            deviation = ((min_damage - reported_damage) / min_damage) * 100
            flags.append(FlagReason(
                category="damage",
                severity="high" if deviation > 50 else "medium",
                description="Damage dealt is suspiciously low for kills reported",
                expected=min_damage,
                actual=reported_damage,
                deviation_percent=deviation
            ))

        # Hit-count-based ceiling: overkill and AoE fan-out mean total_damage
        # has no meaningful bound relative to enemy health (a single hit can
        # legitimately deal far more than the enemy's remaining HP, and one
        # explosion independently damages every enemy in its radius) — so the
        # ceiling is bounded by how many hits were reported and the max
        # per-hit damage the player's build could produce, not by enemy stats.
        max_damage_per_hit = self._calculate_max_damage_per_hit(upgrades_used, attack_type)
        max_primary = max_damage_per_hit["max_primary"]
        max_explosion = max_damage_per_hit["max_explosion"]
        max_hits_per_shot = self._calculate_max_hits_per_shot(upgrades_used, attack_type)
        tolerance = 1.2  # Same overkill margin as the floor check above.
        frames = shot_frames if len(shot_frames) == shot_count else []

        def is_damage_buff(buff_id: str) -> bool:
            # Same rule as the client's signature filter in MainScene.spawnProjectile.
            buff = get_buff(buff_id)
            if not buff or buff.get("isDebuff"):
                return False
            return "dotOnHit" in buff or any(
                e["stat"] == "damage" and e["value"] > 0 for e in buff.get("stats", [])
            )

        def dot_per_hit(buff_ids: List[str], hit_damage: float) -> float:
            # A hit refreshes its DoT to the full duration (non-stacking), so
            # one hit adds at most tick × duration. See BurningBullets1.onProjectileHit.
            total = 0.0
            for buff_id in buff_ids:
                dot = get_buff(buff_id).get("dotOnHit")
                if not dot:
                    continue
                dot_def = get_buff(dot["buff"]) or {}
                base = max(
                    (-e["value"] for e in dot_def.get("stats", []) if e["stat"] == "lifeRegen"),
                    default=0.0,
                )
                total += max(base, dot["fraction"] * hit_damage) * dot["duration"] / 1000.0
            return total

        damage_ceiling = 0.0
        dot_ceiling = 0.0
        primary_hits = 0
        for signature, bucket in hits.items():
            bucket_primary = bucket.get("primary", 0)
            bucket_explosion = bucket.get("explosion", 0)
            primary_hits += bucket_primary
            buff_ids = sorted({b for b in signature.split(",") if b})

            multiplier = 1.0
            if buff_ids:
                ranges = buff_timeline.together(buff_ids) if all(map(is_damage_buff, buff_ids)) else []
                if not ranges:
                    # Credited at base damage below, so the ceiling stays honest.
                    flags.append(FlagReason(
                        category="damage",
                        severity="high",
                        description="Hits reported with damage buffs that weren't granted together",
                        actual=signature,
                    ))
                    buff_ids = []
                else:
                    multiplier = max(
                        buff_timeline.apply("damage", 1.0, start, end, buff_ids) for start, end in ranges
                    )
                    shots_in_window = sum(
                        1 for f in frames if any(start <= f <= end for start, end in ranges)
                    )
                    max_bucket_hits = int(shots_in_window * max_hits_per_shot * tolerance) + 5
                    if bucket_primary > max_bucket_hits:
                        deviation = (bucket_primary - max_bucket_hits) / max_bucket_hits * 100
                        flags.append(FlagReason(
                            category="damage",
                            severity="critical" if deviation > 100 else "high",
                            description="Buffed hit count exceeds the shots fired while those buffs were active",
                            expected=max_bucket_hits,
                            actual=bucket_primary,
                            deviation_percent=deviation
                        ))

            damage_ceiling += tolerance * multiplier * (
                bucket_primary * max_primary + bucket_explosion * max_explosion
            )
            dot_ceiling += (
                bucket_primary * dot_per_hit(buff_ids, max_primary)
                + bucket_explosion * dot_per_hit(buff_ids, max_explosion)
            )

        hit_damage = reported_damage - dot_damage
        if hit_damage > damage_ceiling:
            deviation = (
                ((hit_damage - damage_ceiling) / damage_ceiling) * 100
                if damage_ceiling > 0 else 100.0
            )
            flags.append(FlagReason(
                category="damage",
                severity="critical" if deviation > 100 else "high",
                description="Damage dealt exceeds what the reported hits could produce",
                expected=damage_ceiling,
                actual=hit_damage,
                deviation_percent=deviation
            ))

        # +1: the client rounds its DoT total once, at the end.
        dot_ceiling = tolerance * dot_ceiling + 1
        if dot_damage > dot_ceiling:
            deviation = (dot_damage - dot_ceiling) / dot_ceiling * 100
            flags.append(FlagReason(
                category="damage",
                severity="critical" if deviation > 100 else "high",
                description="Damage over time exceeds what the reported DoT hits could produce",
                expected=dot_ceiling,
                actual=dot_damage,
                deviation_percent=deviation
            ))

        # Hit-count plausibility: bound primary_hits by the number of
        # validated shots fired (shot_count - already checked for legitimate
        # spacing by _validate_fire_rate, so it can't be inflated without
        # tripping that blocking check first) times the max enemies one
        # discharge could hit given the player's build, so a cheater can't
        # just inflate the `hits` field directly to raise their own ceiling.
        max_possible_primary_hits = int(
            shot_count * max_hits_per_shot * tolerance
        ) + 5  # small flat buffer for rounding/edge hits

        if primary_hits > max_possible_primary_hits:
            deviation = (
                ((primary_hits - max_possible_primary_hits) / max_possible_primary_hits) * 100
                if max_possible_primary_hits > 0 else 100.0
            )
            flags.append(FlagReason(
                category="damage",
                severity="critical" if deviation > 100 else "high",
                description="Reported hit count exceeds what fire rate allows",
                expected=max_possible_primary_hits,
                actual=primary_hits,
                deviation_percent=deviation
            ))

        return flags

    def _validate_movement(
        self,
        frame_samples: List[Dict[str, Any]],
        base_player_speed: float,
        dash_stats: Dict[str, float],
        buff_timeline: BuffTimeline
    ) -> List[FlagReason]:
        """
        Validate player movement frame-by-frame, allowing for legitimate dash
        bursts. A single pass walks the frame samples in order and simulates
        the player's dash-charge queue forward through time (see
        _try_consume_dash_bursts) rather than checking each interval in
        isolation — an isolated per-interval check would let a cheater
        "reset" the charge assumption every interval.
        Walk speed per interval includes any granted move-speed buff active
        in it (Player.move); dash speed doesn't read buffs. dt stays in ms,
        since physics integrates on real time, not logic ticks.
        """
        flags = []

        if len(frame_samples) < 2:
            return flags  # Not enough data

        # Honest sampling/rounding noise was measured under 1% (2026-10-15).
        tolerance = 1.02
        max_dash_speed = dash_stats["max_dash_speed"]
        dash_cooldown_ms = dash_stats["dash_cooldown_ms"]
        dash_duration_ms = dash_stats["dash_duration_ms"]
        max_dash_charges = int(dash_stats["max_dash_charges"])

        # Charges assumed fully ready at wave start (idle time between waves).
        slot_ready_times = [0.0] * max_dash_charges
        queue_tail_ms = 0.0
        # Unused time of the last interval's burst(s). A burst near a sample
        # boundary spills into the next interval, which must not cost a
        # second charge.
        carry_s = 0.0

        for i in range(1, len(frame_samples)):
            prev_frame = frame_samples[i - 1]
            curr_frame = frame_samples[i]

            prev_player = prev_frame.get("player", {})
            curr_player = curr_frame.get("player", {})

            # Calculate distance moved
            dx = curr_player.get("x", 0) - prev_player.get("x", 0)
            dy = curr_player.get("y", 0) - prev_player.get("y", 0)
            distance = (dx ** 2 + dy ** 2) ** 0.5

            t_start = prev_frame.get("timestamp", 0)
            t_end = curr_frame.get("timestamp", 0)
            time_delta = (t_end - t_start) / 1000.0

            if time_delta <= 0:
                continue

            frame_a, frame_b = prev_frame.get("frame", 0), curr_frame.get("frame", 0)
            player_speed = base_player_speed * buff_timeline.apply(
                "moveSpeed", 1.0, min(frame_a, frame_b), max(frame_a, frame_b)
            )
            base_max_distance = player_speed * time_delta * tolerance
            prev_carry_s, carry_s = carry_s, 0.0

            if distance <= base_max_distance:
                continue  # Explained by base movement alone, no dash needed.

            if max_dash_charges == 0 or max_dash_speed <= player_speed:
                deviation = ((distance - base_max_distance) / base_max_distance) * 100
                flags.append(FlagReason(
                    category="movement",
                    severity="critical" if deviation > 100 else "high",
                    description=f"Player moved faster than possible (frame {curr_frame.get('frame')})",
                    expected=base_max_distance,
                    actual=distance,
                    deviation_percent=deviation
                ))
                continue

            # How much dash-time (bounded by [0, time_delta]) would be needed
            # to explain the reported distance, given base_speed for the rest
            # of the interval and max_dash_speed while dashing.
            dash_time_s = (distance / tolerance - player_speed * time_delta) / (max_dash_speed - player_speed)
            dash_time_s = max(0.0, min(time_delta, dash_time_s))

            # Honest sampling noise measured well under the tolerance above,
            # so any overage past it is real dash time. Spill-over from the
            # previous interval's burst pays first; the rest costs charges.
            remaining_s = dash_time_s - prev_carry_s
            if remaining_s <= 0:
                continue

            burst_s = dash_duration_ms / 1000.0
            bursts_needed = math.ceil(remaining_s / burst_s)
            dash_window_s = min(time_delta, bursts_needed * burst_s + prev_carry_s)

            max_dash_distance = tolerance * (
                max_dash_speed * dash_window_s
                + player_speed * (time_delta - dash_window_s)
            )

            ok, new_slots, new_tail = False, slot_ready_times, queue_tail_ms
            if distance <= max_dash_distance:
                ok, new_slots, new_tail = self._try_consume_dash_bursts(
                    bursts_needed, t_start, t_end, slot_ready_times, queue_tail_ms, dash_cooldown_ms
                )
                if ok:
                    carry_s = bursts_needed * burst_s - remaining_s

            if not ok:
                deviation = ((distance - base_max_distance) / base_max_distance) * 100
                flags.append(FlagReason(
                    category="movement",
                    severity="critical" if deviation > 100 else "high",
                    description=f"Player moved faster than dash charges allow (frame {curr_frame.get('frame')})",
                    expected=base_max_distance,
                    actual=distance,
                    deviation_percent=deviation
                ))
            else:
                slot_ready_times, queue_tail_ms = new_slots, new_tail

        return flags

    def _validate_kills(
        self,
        kills: int,
        wave: int,
        difficulty: Difficulty,
        enemy_deaths: List[Dict[str, Any]]
    ) -> List[FlagReason]:
        """
        Check kill count against the real per-wave spawn count (plus scheduled
        boss spawns, plus a small margin for enemies left over from the
        previous wave), instead of a flat heuristic unrelated to actual spawns.

        Enemies that split on death (Octogon.ts: always spawns exactly 2
        'square' on death, no RNG) are real, separately-killable enemies that
        were never part of the wave's own raw spawn count - each split
        parent's own reported death credits exactly its own children (see
        get_split_children), so a wave full of splitting enemies doesn't
        false-flag as exceeding the ceiling.

        Spawn-family enemies get the same treatment one level up, off the
        wave's EXPECTED spawns rather than reported deaths: a super octogon's
        lineage (2 suspicious squares, each either killed or grown into a
        second-generation octogon - see get_family_members) contains more
        super octogons, so crediting per reported death would let each
        generation re-credit the one above it. Pricing the whole terminated
        lineage off the wave's own expected natural super octogons keeps that
        finite.

        That lineage includes its seeking squares, which are only priceable
        because each octogon has a lifetime budget of them (SuperOctogon's
        maxTotalMinions). Its other cap, maxMinions, bounds nothing over a
        wave: a killed square frees its slot and is replaced 4s later, so
        without the lifetime budget an octogon left alive would be an infinite
        source of kills against a fixed spawn count, and no honest ceiling
        would exist at all.
        """
        flags = []

        boss_spawns = difficulty.get_scheduled_boss_spawns(wave) or []
        base_ceiling = int((difficulty.get_enemy_count(wave) + len(boss_spawns)) * 1.15) + 10
        split_bonus = sum(
            len(get_split_children(death.get("type", "triangle")))
            for death in enemy_deaths
        )
        # Same 1.15 margin as base_ceiling: these counts come from the same
        # expected-spawn math, so they carry the same spawn-variance slack.
        family_bonus = int(
            sum(calculate_family_spawn_counts(wave, difficulty).values()) * 1.15
        )
        max_reasonable = base_ceiling + split_bonus + family_bonus

        if kills > max_reasonable:
            deviation = ((kills - max_reasonable) / max_reasonable) * 100
            flags.append(FlagReason(
                category="kills",
                severity="high",
                description="Kill count exceeds wave-scaled ceiling",
                expected=max_reasonable,
                actual=kills,
                deviation_percent=deviation
            ))

        return flags

    def _validate_enemy_types(self, enemy_deaths: List[Dict[str, Any]], wave: int) -> List[FlagReason]:
        """
        Check that every reported enemy type could actually spawn on this
        wave (min_wave gating, and boss-only types restricted to boss waves).
        """
        flags = []

        invalid_types = sorted({
            death.get("type", "triangle")
            for death in enemy_deaths
            if not validate_enemy_spawn(death.get("type", "triangle"), wave)
        })

        if invalid_types:
            flags.append(FlagReason(
                category="enemy_type",
                severity="high",
                description=f"Enemy type(s) reported that couldn't spawn on wave {wave}: {invalid_types}",
                expected=[],
                actual=invalid_types
            ))

        return flags

    def _credit_planned_kills(
        self,
        wave_plan: Optional[WavePlan],
        planned_kills: List[int],
        enemy_deaths: List[Dict[str, Any]]
    ) -> Tuple[List[FlagReason], Wallet]:
        """
        Sum the plan's fragments for each reported planned-enemy index. An
        index pays at most once, and only while a reported death of its
        planned type is left to match it. Rejected indices get a medium flag
        (recorded, never blocking): the credit is exact, so nothing is lost
        by trimming them.
        """
        credited = empty_wallet()
        if not wave_plan:
            return [], credited

        entries = wave_plan.entries()
        deaths_left: Dict[str, int] = {}
        for death in enemy_deaths:
            death_type = death.get("type", "")
            deaths_left[death_type] = deaths_left.get(death_type, 0) + 1

        paid: set = set()
        rejected = 0
        for index in planned_kills:
            if not isinstance(index, int) or not 0 <= index < len(entries) or index in paid:
                rejected += 1
                continue
            entry = entries[index]
            if deaths_left.get(entry.type, 0) <= 0:
                rejected += 1
                continue
            deaths_left[entry.type] -= 1
            paid.add(index)
            credited = add_wallets(credited, normalize_wallet(entry.fragments))

        flags = []
        if rejected:
            flags.append(FlagReason(
                category="fragments",
                severity="medium",
                description="Planned kills reported that don't match the plan or the reported deaths",
                expected=len(paid),
                actual=len(planned_kills)
            ))
        return flags, credited

    async def _flag_wave(
        self,
        user_id: ObjectId,
        username: str,
        wave: int,
        flags: List[FlagReason],
        submitted_data: Dict[str, Any],
        expected_data: Dict[str, Any]
    ):
        """Save flagged wave for admin review"""
        highest_severity = max(
            (f.severity for f in flags),
            key=lambda s: ["low", "medium", "high", "critical"].index(s)
        )

        auto_ban = any(f.severity == "critical" for f in flags)

        flagged_wave = FlaggedWave(
            user_id=user_id,
            username=username,
            wave_number=wave,
            total_flags=len(flags),
            highest_severity=highest_severity,
            auto_ban=auto_ban,
            reasons=flags,
            submitted_data=submitted_data,
            expected_data=expected_data
        )

        await self.flagged_waves_collection.insert_one(flagged_wave.to_dict(exclude_none=True))

    async def _update_player_stats_after_wave(
        self,
        user_id: ObjectId,
        kills: int,
        damage: int,
        wave: int,
        duration_seconds: int,
        damage_taken: int
    ):
        """Update permanent account stats after successful wave completion"""
        stats = await self.player_stats_repo.find_by_user_id(user_id)
        if stats:
            # Check for perfect wave (no damage taken, wave > 5)
            is_perfect_wave = damage_taken == 0 and wave > 5
            experience_gain = 1 if is_perfect_wave else 0

            if is_perfect_wave:
                print(f"🌟 PERFECT WAVE! No damage taken on wave {wave}. Experience +1")

            await self.player_stats_repo.update_by_id(
                stats.id,
                {
                    "total_kills": stats.total_kills + kills,
                    "total_damage_dealt": stats.total_damage_dealt + damage,
                    "highest_wave_ever": max(stats.highest_wave_ever, wave),
                    "games_won": stats.games_won + 1,
                    "total_playtime_seconds": stats.total_playtime_seconds + duration_seconds,
                    "experience": stats.experience + experience_gain
                }
            )

    async def _save_game_state(
        self,
        user_id: ObjectId,
        wave_data: Dict[str, Any],
        wave_number: int,
        kill_fragments: Wallet,
        bonus_fragments: Wallet,
        is_death: bool,
        bundle_upgrades: Optional[List[str]] = None,
        milestone_upgrade: Optional[str] = None,
        wave_duration_seconds: float = 0.0,
        token: Optional[WaveValidationToken] = None,
        flags: Optional[List[FlagReason]] = None
    ) -> Wallet:
        """
        Save/update game state after a validated wave submission (normal
        completion or death). current_speed/current_max_health/
        current_polygon_sides/unlocked_attacks are always recomputed from the
        authorized upgrade list rather than trusted from the client.

        Also appends this wave's WaveSnapshot to the user's active GameRun
        (the permanent per-run analytics document - see app/models/game_run.py),
        and finalizes that run on death, right alongside where DeathFrozenState
        gets frozen onto the save. wave_duration_seconds/token/flags carry the
        completion context the snapshot needs: the server-computed duration,
        the wave's own token (reroll counters recorded there by
        reroll_upgrades), and every anti-cheat flag this submission raised.

        bundle_upgrades are this wave's mid-wave loot-bundle grants (see
        collect_upgrade_bundle) - never written to the save at grant time, so
        they're recorded into upgrade_history here, at the same moment
        they're first folded into current_upgrades, same as every other
        upgrade source becoming permanent.

        milestone_upgrade is the evolution-milestone grant for this
        completion, if any (see complete_wave) - folded into
        current_upgrades/upgrade_history here too, gated on can_apply_upgrade
        so it's silently skipped once polygon_upgrade's own maxStacks is hit,
        same as the client's local apply would no-op.

        Returns the resulting wallet, so callers can report it back to the
        client as authoritative.
        """
        fragments_earned = add_wallets(kill_fragments, bonus_fragments)
        existing_save = await self.game_save_repo.find_by_user_id(user_id)
        authorized_upgrades = wave_data.get("upgrades_used", existing_save.current_upgrades if existing_save else [])

        milestone_recorded = None
        if milestone_upgrade:
            attack_type = existing_save.current_attack_type if existing_save else "bullet"
            if can_apply_upgrade(milestone_upgrade, authorized_upgrades, attack_type):
                authorized_upgrades = authorized_upgrades + [milestone_upgrade]
                milestone_recorded = milestone_upgrade

        derived_stats = self._calculate_player_stats_from_upgrades(authorized_upgrades)
        polygon_sides = max(3, min(12, int(derived_stats["polygon_sides"])))

        if existing_save:
            new_wallet = add_wallets(existing_save.wallet, fragments_earned)
            new_kills = existing_save.current_kills + wave_data.get("kills", 0)

            save_data = {
                "current_kills": new_kills,
                "current_upgrades": authorized_upgrades,
                "fragments": new_wallet,
                "current_health": wave_data.get("current_health", existing_save.current_health),
                "current_max_health": derived_stats["max_health"],
                "current_speed": int(derived_stats["speed"]),
                "current_polygon_sides": polygon_sides,
                "unlocked_attacks": ["bullet"],
                "seed": existing_save.seed,
                # This wave's between-waves pickups are now part of the result.
                "intermission_bundles_granted": 0,
                "pending_bundle_buffs": [],
            }

            # Record this wave's bundle grants (and any evolution-milestone
            # grant) into upgrade_history now that they're actually becoming
            # permanent - bundle ids only count if the client still reported
            # them as applied (authorized_upgrades already dropped anything
            # unauthorized above in complete_wave); the milestone grant was
            # already gated on can_apply_upgrade above.
            newly_recorded = [u for u in (bundle_upgrades or []) if u in authorized_upgrades]
            if milestone_recorded:
                newly_recorded = newly_recorded + [milestone_recorded]
            if newly_recorded:
                now_ms = int(datetime.utcnow().timestamp() * 1000)
                from app.models.game_save import UpgradeEntry
                save_data["upgrade_history"] = [
                    e.model_dump() for e in existing_save.upgrade_history
                ] + [
                    UpgradeEntry(upgrade_id=uid, purchased_at=now_ms, wave_number=wave_number).model_dump()
                    for uid in newly_recorded
                ]

            if is_death:
                # The died-in wave was never completed: don't advance
                # current_wave or clear offered_upgrades. Freeze death_state
                # from these same server-computed totals.
                now = datetime.utcnow()
                death_state = DeathFrozenState(
                    frozen_at=int(now.timestamp() * 1000),
                    waves_completed=wave_number,
                    enemies_killed=new_kills,
                    time_survived=int((now - existing_save.created_at).total_seconds()),
                    fragments_at_death=new_wallet
                )
                save_data["death_state"] = death_state.model_dump()
                save_data["game_over"] = True
            else:
                # Increment to NEXT wave (after completing wave_number, player advances to wave_number + 1)
                save_data["current_wave"] = wave_number + 1
                save_data["offered_upgrades"] = []  # Clear offered upgrades after wave completion
                save_data["wave_plan"] = None
                if token:
                    save_data["bundle_grant_carryover"] = self._unspent_bundle_grants(
                        get_difficulty(existing_save.difficulty_id), token
                    )

            await self.game_save_repo.update_by_id(
                existing_save.id,
                save_data
            )

            await self._record_wave_snapshot(
                user_id=user_id,
                existing_save=existing_save,
                wave_data=wave_data,
                wave_number=wave_number,
                fragments_earned=fragments_earned,
                fragments_bonus=bonus_fragments,
                is_death=is_death,
                derived_stats=derived_stats,
                polygon_sides=polygon_sides,
                authorized_upgrades=authorized_upgrades,
                newly_recorded=newly_recorded,
                wave_duration_seconds=wave_duration_seconds,
                token=token,
                flags=flags or []
            )

            return new_wallet
        else:
            # Create new save (shouldn't happen since wave 1 creates it)
            save_data = {
                "current_wave": wave_number,
                "fragments": fragments_earned,
                "current_health": 100,
                "current_max_health": derived_stats["max_health"],
                "current_speed": int(derived_stats["speed"]),
                "current_polygon_sides": polygon_sides,
                "current_kills": wave_data.get("kills", 0),
                "current_upgrades": authorized_upgrades,
                "unlocked_attacks": ["bullet"],
                "seed": wave_data.get("seed", 0)
            }
            new_save = GameSave(
                user_id=user_id,
                **save_data
            )
            await self.game_save_repo.create(new_save)
            # No snapshot on this defensive path: without the pre-existing
            # save there's no upgrade history, offer, or difficulty context
            # to build one from (and no GameRun was created either - runs
            # are only opened by start_wave's wave-1 branch).
            return fragments_earned

    async def _record_wave_snapshot(
        self,
        user_id: ObjectId,
        existing_save: GameSave,
        wave_data: Dict[str, Any],
        wave_number: int,
        fragments_earned: Wallet,
        fragments_bonus: Wallet,
        is_death: bool,
        derived_stats: Dict[str, float],
        polygon_sides: int,
        authorized_upgrades: List[str],
        newly_recorded: List[str],
        wave_duration_seconds: float,
        token: Optional[WaveValidationToken],
        flags: List[FlagReason]
    ) -> None:
        """
        Build this completed wave's WaveSnapshot and $push it onto the user's
        active GameRun; on death, also finalize the run (status/ended_at/
        final_wave/denormalized totals). Purely additive analytics - a
        missing run (e.g. a save from before this system shipped, which never
        got a GameRun) just logs and skips, never fails the completion.
        """
        run = await self.game_run_repo.find_active_by_user_id(user_id)
        if not run:
            print(f"No active game run for user {user_id} - wave {wave_number} snapshot skipped")
            return

        difficulty = get_difficulty(existing_save.difficulty_id)

        # existing_save was read before this completion appended anything, so
        # this wave's history holds only shop buys (with a cost_paid) and
        # between-waves bundle pickups (free, no cost_paid). Mid-wave bundle
        # and milestone grants are in newly_recorded.
        wave_entries = [
            e for e in existing_save.upgrade_history if e.wave_number == wave_number
        ]
        purchased_entries = [e for e in wave_entries if e.cost_paid is not None]
        intermission_pickups = [e.upgrade_id for e in wave_entries if e.cost_paid is None]
        fragments_spent = empty_wallet()
        auto_converted = empty_wallet()
        for e in purchased_entries:
            if isinstance(e.cost_paid, FragmentPriceRecord):
                fragments_spent[e.cost_paid.tier] += e.cost_paid.amount
            for step in e.conversions:
                auto_converted[step.from_tier] += step.cost

        def unaffordable(offer) -> List[str]:
            # Can't cover the offered price even with auto-convert.
            if offer.wallet_at_roll is None or len(offer.prices) != len(offer.upgrades):
                return []
            wallet = normalize_wallet(offer.wallet_at_roll)
            return [
                uid for uid, price in zip(offer.upgrades, offer.prices)
                if plan_auto_conversion(wallet, price.model_dump()) is None
            ]

        highest_flag_severity = None
        if flags:
            highest_flag_severity = max(
                (f.severity for f in flags),
                key=lambda s: ["low", "medium", "high", "critical"].index(s)
            )

        buckets = wave_data.get("hits", {}).values()
        # Theoretical damage output, not realized damage - see WaveSnapshot's
        # player_projectile_damage/player_explosion_damage docstring. Reuses
        # the anti-cheat ceiling calc (_calculate_max_damage_per_hit) instead
        # of re-deriving the damage pipeline. max_explosion is nonzero there
        # even with no explosion upgrade owned (it's a validation ceiling,
        # only ever consulted when hits.explosion > 0) - gate it here so a
        # build that can never actually explode doesn't get a phantom
        # explosion-damage stat.
        max_damage = self._calculate_max_damage_per_hit(
            authorized_upgrades, existing_save.current_attack_type
        )
        explosion_active = (
            "explosion_on_kill" in authorized_upgrades
            or "explosive_bullets" in authorized_upgrades
        )
        snapshot = WaveSnapshot(
            wave_number=wave_number,
            wave_duration_seconds=wave_duration_seconds,
            game_version=GAME_VERSION,
            damage_dealt=wave_data.get("total_damage", 0),
            damage_taken=wave_data.get("damage_taken", 0),
            kills=wave_data.get("kills", 0),
            shots_fired=len(wave_data.get("shots_fired", [])),
            damage_dot=wave_data.get("dot_damage", 0),
            hits_primary=sum(b.get("primary", 0) for b in buckets),
            hits_explosion=sum(b.get("explosion", 0) for b in buckets),
            player_health_start=existing_save.current_health,
            player_health_end=wave_data.get("current_health", existing_save.current_health),
            player_max_health=derived_stats["max_health"],
            player_speed=int(derived_stats["speed"]),
            player_polygon_sides=polygon_sides,
            attack_type=existing_save.current_attack_type,
            player_projectile_damage=max_damage["max_primary"] * polygon_sides,
            player_explosion_damage=max_damage["max_explosion"] if explosion_active else 0.0,
            enemy_total_health_spawned=calculate_expected_health_spawned(wave_number, difficulty),
            enemy_health_multiplier=difficulty.get_health_multiplier(wave_number - 1),
            fragments_earned=fragments_earned,
            fragments_bonus=fragments_bonus,
            fragments_spent=fragments_spent,
            fragments_auto_converted=auto_converted,
            rerolls=token.rerolls_used if token else 0,
            reroll_commons_spent=token.reroll_commons_spent if token else 0,
            upgrade_offers=[
                OfferRoll(
                    upgrades=offer.upgrades,
                    wallet_at_roll=offer.wallet_at_roll,
                    unaffordable=unaffordable(offer)
                )
                for offer in (token.offers_rolled if token else [])
            ],
            upgrades_purchased=[e.upgrade_id for e in purchased_entries],
            upgrades_obtained_free=intermission_pickups + newly_recorded,
            flag_count=len(flags),
            highest_flag_severity=highest_flag_severity
        )

        await self.game_run_repo.append_wave_snapshot(run.id, snapshot)

        if is_death:
            now = datetime.utcnow()
            all_snapshots = list(run.wave_snapshots) + [snapshot]
            await self.game_run_repo.finalize(
                run.id,
                final_wave=wave_number,
                ended_at=now,
                totals={
                    "total_kills": sum(s.kills for s in all_snapshots),
                    "total_damage_dealt": sum(s.damage_dealt for s in all_snapshots),
                    "total_damage_taken": sum(s.damage_taken for s in all_snapshots),
                    "total_fragment_value_earned": sum(wallet_value(normalize_wallet(s.fragments_earned)) for s in all_snapshots),
                    # Wall clock, mirroring DeathFrozenState.time_survived.
                    "total_time_seconds": int((now - run.started_at).total_seconds()),
                }
            )
            print(f"Finalized game run {run.id} at wave {wave_number} (death)")
