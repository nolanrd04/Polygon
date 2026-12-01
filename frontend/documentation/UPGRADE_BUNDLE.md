# Upgrade Bundle System

Enemies drop collectible in-world upgrade bundles on death. The player walks over them mid-combat to receive one or more upgrades (and possibly curses) immediately, bypassing the post-wave modal.

---

## Files

| File | Role |
|------|------|
| `src/game/entities/upgrades/DroppedUpgradeBundle.ts` | Renderable in-world pickup. Handles its own visuals, physics body, fade/expiry. |
| `src/game/entities/enemies/Enemy.ts` | Base class owns `bundleDropChance`, `bundleDropMin`, `bundleDropMax`, `dropBundle()`, `DropBundles()`. |
| `src/game/entities/enemies/Dodecahedron.ts` | Overrides `DropBundles()` to scatter its `NORMAL_DROPS` table (14–22 forced-rarity bundles, 1–2 legendary) on boss death. `ArrowHeadHead.ts` does the same from `ArrowHeadConfig.drops`. `scripts/enemy_defs_sync.py` sums each table's `count.max` into the backend's `bundle_drop_max`, which the per-wave grant cap adds on top — keep those counts plain literals. |
| `src/game/systems/CollisionManager.ts` | Calls `enemy.DropBundles()` on every projectile kill. |
| `src/game/systems/WaveManager.ts` | Exposes `getBundleDropChance()`, `getBundleRarityWeights()`, `getRarityWeights()` as passthroughs to the Difficulty. |
| `src/game/systems/difficulty/Difficulty.ts` | Interface — declares `getBundleDropChance(wave)` and `getBundleRarityWeights(wave)`. |
| `src/game/systems/difficulty/Normal.ts` | Implements both methods with per-wave tables (`BUNDLE_RARITY_WEIGHTS_BY_WAVE`, `getBundleDropChance`). |
| `src/game/upgrades/index.ts` | `UPGRADE_REGISTRY` + `getAllUpgrades()` / `getUpgrade()` / `getUpgradeEntry()` — the single catalog `pickRegularUpgrade`/`pickCurse` filter over. |
| `src/game/systems/upgrades/UpgradeSystem.ts` | `UpgradeDef.curse?: boolean` (see [UPGRADES.md](./UPGRADES.md)). `canApply()` used by item pickers. |
| `src/game/systems/upgrades/UpgradeModifierSystem.ts` | `addModifier()` has a curse guard for additive modifiers to prevent going below 0. |
| `src/game/core/EventBus.ts` | `'upgrade-bundle'` event type: `{ x, y, bundleDropChance, forcedRarity? }`. |
| `src/game/scenes/MainScene.ts` | Bundle group, player-bundle overlap handler, item roll logic (offline), `collectBundle` call (online), pickup text, `_update()` tick. |
| `src/game/services/WaveValidation.ts` | `collectBundle(waveNumber, bundleTier)` — online-mode pickup, posts to the backend instead of rolling locally. `getPendingOfferIds()` — the unbought wave-select offer, excluded from the offline roll (see *Bundles never roll what the shop is offering*). |
| `src/game/data/ID.ts` | `const enum BundleRarity { Common=0, Uncommon=1, Rare=2, Epic=3, Legendary=4 }` — one of several enums in this file; see [UPGRADES.md](./UPGRADES.md) and its `ID.ts — Named Constants` section below for the rest. |
| `src/game/upgrades/curses/` | 15 curse files (one per curse, `curse: true` on the def). See [CURSES.md](./CURSES.md). |

---

## Architecture — Call Chain

```
Enemy dies (projectile kill)
  → CollisionManager.handleProjectileEnemyCollision()
      → enemy.DropBundles()                         // virtual — subclasses override
          → this.dropBundle(forcedRarity?, offsetX, offsetY)   // protected helper on Enemy
              → EventBus.emit('upgrade-bundle', { x, y, bundleDropChance, forcedRarity? })

MainScene (registered once in create())
  → listens for 'upgrade-bundle'
      → if forcedRarity is set: skip drop-chance roll + rarity roll, spawn immediately
      → else: roll drop chance, roll rarity via rollBundleRarity(), spawn DroppedUpgradeBundle
      → push to activeBundles[], add container to bundleGroup

Player overlaps bundle (Phaser overlap, registered in create())
  → ONLINE (localStorage has a token): waveValidation.collectBundle(wave, upgradeValue)
      → skipped while no wave token is in play (between waves), or while
        bundle.canRequestPickup(token) is false (request in flight / already refused under this token)
      → bundle.beginPickup() hides it while the request is in flight (prevents double-pickup)
      → POST /api/waves/bundle-pickup { wave, bundle_tier, token: waveToken, offer_open, frame }
      → backend rolls the bundle's contents itself (WaveService.collect_upgrade_bundle) —
        the client-rolled tier/contents can't be trusted for what free upgrades to grant.
        Same slot split as offline; buff slots only grant debuffs, Mending and Toughness
        online, and each granted buff goes on the token's bundle_buffs ledger
      → accepted: bundle.destroy(), pickup sound, response.upgrade_ids applied via applyUpgrade(id, true),
        response.buffs applied as given via player.AddBuff(buff, duration, { stats })
        (held until wave-start if no wave is active, same as offline)
      → refused (grant cap spent, token closed): bundle.rejectPickup(token) shows it again;
        it retries once a new wave token is in play, so a refused bundle is never silently lost

  → OFFLINE/SANDBOX (no token, no backend to roll against): bundle.destroy() + sound, then fully local roll
      → roll count (1–4 items)
      → build capped + re-normalized rarity weights for this bundle's tier
      → seed exclude with waveValidation.getPendingOfferIds() (the unbought
        wave-select offer — the online path excludes the same ids server-side)
      → slot 1: pickRegularUpgrade(upgradeValue, exclude)        // guaranteed matching-tier item
      → slots 2–N: 25% curse / 15% buff (50/50 buff/debuff) / 60% regular
          → pickCurse / pickBundleBuff / pickRegularUpgrade(rollItemRarity())
      → applyUpgrade(id, true) for each picked id, rollDrop + player.AddBuff for each picked buff

  → showBundlePickupText() for each (staggered 220 ms apart)

MainScene._update()
  → iterates activeBundles[], calls bundle._update()
  → prunes destroyed bundles from the array
```

---

## Enemy Drop Configuration

Three fields on `Enemy` (base class defaults):

```typescript
bundleDropChance: number = 0    // 0 = use difficulty; >0 overrides per-enemy (1.0 = guaranteed)
bundleDropMin: number = 1       // min bundles emitted on death
bundleDropMax: number = 1       // max bundles emitted on death
```

`DropBundles()` picks a count in `[bundleDropMin, bundleDropMax]` and calls `dropBundle()` that many times, with random scatter when count > 1.

### How to customize drops on a new enemy

```typescript
// Option A — just change count (no override needed):
SetDefaults(): void {
  this.bundleDropMin = 3
  this.bundleDropMax = 6
}

// Option B — force specific rarities (requires override):
import { BundleRarity } from '../../data/ID'

DropBundles(): void {
  this.dropBundle(BundleRarity.Legendary)           // guaranteed legendary
  this.dropBundle(BundleRarity.Rare, 20, -10)      // rare, offset right/up
  this.dropBundle()                                 // random rarity via normal roll
}
```

`dropBundle()` is `protected` — subclasses never touch `EventBus` directly.

### Current enemy overrides

| Enemy | Override | Behavior |
|-------|----------|----------|
| `Dodecahedron` (boss) | `DropBundles()` | `dropBundle(BundleRarity.Legendary)` — one guaranteed legendary |
| All others | none | default: 1 bundle per kill, drop chance + rarity from Difficulty |

---

## Drop Chance (Normal Difficulty)

Defined in `Normal.ts → getBundleDropChance(wave)`:

| Wave range | Per-kill drop chance |
|------------|----------------------|
| 1–4        | 50% *(wave 1 is generous for early feel)* |
| 5–9        | 7% |
| 10–14      | 9% |
| 15–19      | 10% |
| 20+        | 12% |

If `enemy.bundleDropChance > 0` the per-enemy value takes precedence over the difficulty's value.  
`forcedRarity` bypasses the drop-chance roll entirely.

---

## Bundle Rarity Weights (Normal Difficulty)

Defined in `BUNDLE_RARITY_WEIGHTS_BY_WAVE` in `Normal.ts`. More common-heavy than the post-wave modal weights because bundles are mid-combat bonus loot. Waves 1–20 have explicit tables; wave 21+ uses the fallback:

```
Fallback: { common: 0.33, uncommon: 0.36, rare: 0.20, epic: 0.08, legendary: 0.03 }
```

Legendary weight is 0.0 until wave 11.

---

## DroppedUpgradeBundle Visual

Layered rotating polygons. Number of color layers = `upgradeValue + 1`, rendered outer → inner so the triangle is always on top.

| Rarity | upgradeValue | Layers (outer → inner) |
|--------|-------------|------------------------|
| Common | 0 | triangle *(+ a faint white triangle behind it for visibility)* |
| Uncommon | 1 | square → triangle |
| Rare | 2 | pentagon → square → triangle |
| Epic | 3 | hexagon → pentagon → square → triangle |
| Legendary | 4 | septagon → hexagon → pentagon → square → triangle *(+ white triangle on top for visibility)* |

Rarity colors: `#aaaaaa / #44cc66 / #4488ff / #cc44ff / #ffaa00`

- Outer layers are larger, more transparent, and rotate slower.
- Sprites use `BlendMode.ADD`.
- Rotation is applied via `sprite.setRotation()` every `_update()` — never baked into the texture key (that would flood the texture cache).
- Hitbox: circle with `radius = size + 4` (currently `size = 9`, so radius 13).
- Lifespan: 30 000 frame ticks (≈ 500 s at 60 fps). Fades out over the last 180 ticks (≈ 3 s).

---

## Item Selection — What's In The Bundle

**This section describes the offline/sandbox roll only.** In online mode the backend rolls contents itself (`WaveService.collect_upgrade_bundle`, mirrored from the same logic) and hands back a list of upgrade ids — the client never runs `pickRegularUpgrade`/`pickCurse` in that path. Both paths select **at collection time**, not spawn time, so `canApply()` reflects live upgrade state.

### Step-by-step (offline/sandbox)

1. **Roll count** — `Math.floor(Math.random() * 4) + 1` → 1, 2, 3, or 4 items.
2. **Build capped rarity weights** — take the wave's `getRarityWeights()`, sum only the tiers ≤ `upgradeValue`, and use that sum as the random ceiling. This redistributes probability from higher tiers into the eligible range.
   - *Example:* rare bundle (tier 2) on wave 25 with weights `[0.22, 0.36, 0.30, 0.09, 0.03]`. Eligible sum = 0.88. Roll lands on common ~25%, uncommon ~41%, rare ~34%.
3. **Seed the exclude list** — `waveValidation.getPendingOfferIds()`: every id still unbought in the wave-select offer, but only while that offer is open (between waves). Empty mid-wave. See *Bundles never roll what the shop is offering* below.
4. **Slot 1 (`pickRegularUpgrade(upgradeValue, exclude)`)** — always a regular upgrade at the bundle's exact tier (with tier-by-tier fallback if the pool is exhausted). Guarantees every bundle has at least one non-curse item matching its tier.
5. **Slots 2–N** — each independently rolled 25% curse / 15% buff / 60% regular: `pickCurse(rollItemRarity(), exclude)`, `pickBundleBuff(rollItemRarity(), debuff, pickedBuffs)` or `pickRegularUpgrade(rollItemRarity(), exclude)`. A buff slot is 50/50 positive or debuff. The exclude lists grow with each pick to prevent duplicates. A slot whose pool is empty is skipped.
6. **Apply all** — `applyUpgrade(id, true)` for each picked id (`true` = skip cost, no `waveValidation.selectUpgrade()` call), then `rollDrop(drop, ctx)` and `player.AddBuff(buff, duration, { stats })` for each picked buff (see [BUFFS.md](./BUFFS.md#bundle-drops) for custom rolls).
7. **Show pickup text** — `showBundlePickupText()` called once per item, staggered 220 ms apart, upgrades first then buffs. Curses and debuffs appear in red; everything else in its rarity color.

### pickBundleBuff()

Walks tiers downward from `maxRarity` over the `BUNDLE_BUFF_DROPS` whitelist (`buffs/bundleDrops.ts`), keeping entries whose def matches the tier and the requested `isDebuff`, and that can apply to the player. Offline only; the online port is `WaveService._pick_bundle_buff`, which also limits positive buffs to `ONLINE_SAFE_BUFFS`. See [BUFFS.md](./BUFFS.md#bundle-drops).

### pickRegularUpgrade()

Filters `getAllUpgrades()` (the single upgrade registry — every category folder, with `curse: true` and `starting: true` items excluded; a starting ability is granted at spawn and must never be winnable as loot, including on a legacy save that predates it) by rarity tier, walking tiers downward from `maxRarity` until a candidate pool is non-empty, then checks `UpgradeSystem.canApply()`. Additionally blocks **every** `upgradeType: variant` upgrade — bundles never hand out or swap a bullet type.

### pickCurse()

Same walk over `getAllUpgrades()`, filtered to `u.curse === true` instead. See [CURSES.md](./CURSES.md) for the current curse list.

---

## Curses

15 curse files under `src/game/upgrades/curses/` — full list, values, and the def/hook split in [CURSES.md](./CURSES.md). Nothing bundle-specific about them beyond the `curse: true` flag `pickCurse()` filters on.

---

## Curse Flow — End to End

```
curses/*.ts (registered via UPGRADE_REGISTRY, same glob as every other upgrade category)
  → pickCurse() filters getAllUpgrades() by curse === true, rarity, canApply()
  → applyUpgrade(id, true)
      → UpgradeSystem.apply(entry)
          → new entry.ctor(entry.def), append to ledger, run onApply(ctx)
              → stat_modifier curse (e.g. damage_reduc_*): default onApply →
                  UpgradeModifierSystem.addModifier(target, stat, value, isMultiplier, curse=true)
                      → multiplicativeModifiers[target][stat] += value  (value is negative)
              → effect curse (e.g. fragility_*): onApply() no-op, behavior lives in
                  modifyPlayerHurt(damage) → damage.amount *= 1 + this.def.value!
  → Bullet/stat reads:
      UpgradeModifierSystem.getMultiplicativeModifier('attack', 'damage')
          → multiplied into final damage in the projectile or damage formula
```

The `curse` flag in `addModifier` only guards additive modifiers (clamps at 0 to prevent negative base values). `health_reduc_*`/`shattered_bullet_*` are additive curses and do exercise this guard; `damage_reduc_*` is multiplicative and doesn't need it.

---

## `ID.ts` — Named Constants

`src/game/data/ID.ts` is modeled after Terraria's `Terraria.ID` pattern. `BundleRarity` (the bundle-visual tier) is one of several enums it now holds — `RarityID`, `UpgradeTypeID`, `UpgradeTargetID`, `UpgradeStatID`, `UpgradeVariantID`, `AttackTypeID`, `DifficultyID`, `SoundID`, `SoundtrackID` were added as the upgrade engine grew. See [UPGRADES.md](./UPGRADES.md) for how the upgrade-related ones are used; only `BundleRarity` is specific to this doc:

```typescript
export const enum BundleRarity {
  Common    = 0,
  Uncommon  = 1,
  Rare      = 2,
  Epic      = 3,
  Legendary = 4,
}
```

`const enum` values are inlined at compile time — `BundleRarity.Legendary` compiles to the literal `4`. Do not re-export through barrel `index.ts` files; import directly from `data/ID.ts`.

---

## Key Design Decisions

**Item selection happens at collection time, not spawn time.**
If the upgrade were selected at spawn, it could become invalid before pickup (e.g. a ricochet bundle spawns when you have 1/2 stacks, you pick another ricochet from the modal, and the bundle would now overflow the cap). `pickRegularUpgrade()` / `pickCurse()` run fresh on overlap, calling `UpgradeSystem.canApply()` against live state.

**Bundles never roll what the shop is offering.**
The wave-select offer is rolled at wave *completion* — `GameManager.completeWave()` pre-loads the next wave via `waveValidation.startWave(nextWave)` before it even emits `'wave-complete'`. The player roams the field during the [intermission](WAVE_MANAGER.md#intermission), with the shop open or closed, so they can still walk over bundles left on the ground after that roll has already happened. Both rolls then see the same upgrade as unowned and can independently pick it: the bundle grants it, and the modal is left showing a card that `canApply()` now refuses — a dead pick (`MainScene.applyUpgrade` bails at `UpgradeSystem.apply()`, so no fragments are spent, but the card still greys itself out as bought). One-stack upgrades like `ricochet` are where this is visible.

The fix is on the bundle side: both roll paths exclude every id still unbought in the current offer.

| Path | Source of the exclusion |
|------|-------------------------|
| Offline/sandbox | `waveValidation.getPendingOfferIds()` seeds `exclude` in `MainScene`'s overlap handler |
| Online | `game_save.offered_upgrades` where `not purchased`, filtered inside `pick_from_pool` (`wave_service.collect_upgrade_bundle`), gated on the request's `offer_open` |

This also covers the mirror case — grabbing a bundle *while the modal is open* can't invalidate a card you're looking at.

**The exclusion only applies while the offer is open** — the gap between a wave completing and the player pressing **Start Wave**, which is exactly `!GameManager.getState().isWaveActive` (`WaveValidation.isOfferOpen()`). Scoping matters: `offeredUpgrades` (and `game_save.offered_upgrades`) stays cached for the whole *following* wave, but there is no mid-wave reroll and no way to buy from it, so it isn't a live offer any more. Excluding those ids mid-wave would hold up to 3 upgrades out of the loot pool every single wave — and specifically the expensive ones the player couldn't afford, since that's the usual reason a card goes unbought.

Within the window, an id leaves the pending set as soon as it's bought, or wholesale when a reroll replaces the offer. There is no "decline" action, and nothing records what a player rerolled past — `rollUpgradesOffline` and the backend's `_roll_upgrades` take only the current upgrades, wave, and attack type — so a rerolled-away id is bundle-eligible again immediately and can be re-offered by any later roll.

| The player… | Effect |
|-------------|--------|
| Buys the card | Entry flips to `purchased` and leaves the pending set. It's owned now, so `canApply()` takes over |
| Rerolls | Offer swapped out on the spot; old ids are bundle-eligible again immediately |
| Presses Start Wave | Window closes — the whole exclusion switches off for the rest of the wave |

**The window is a client claim.** The server can't derive it: `/waves/start` fires a wave early (at the *previous* wave's completion) and nothing is posted when the wave actually starts, so a between-waves pickup and a mid-wave one are identical requests. So `/bundle-pickup` carries an `offer_open` flag, defaulting to `true` server-side so an older client keeps the stricter behavior. This is a safe thing to trust: claiming `false` only widens the pool by ≤ 3 ids the player could have simply bought from the shop.

**Variants are excluded from bundle rolls entirely.**
Picking a bullet type is a run-defining choice, and a bundle is a silent auto-apply — you don't get to say no. So `pickRegularUpgrade()` drops every `upgradeType: variant` upgrade from the pool, whether or not you already have one; variants are only obtainable from the post-wave modal, where the choice is deliberate. The server-side roll (`wave_service.collect_upgrade_bundle`'s `pick_from_pool`) applies the same `type != "variant"` filter, so online and offline pools match.

**Slot 1 is structurally forced to `pickRegularUpgrade(upgradeValue)`.**
This guarantees every bundle contains exactly one item at the bundle's tier. It's simpler than rolling all slots and re-rolling if all come up curse — no retry loop, deterministic count.

**Capped + normalized weights instead of a hard tier fallback.**
The old implementation (`pickUpgradeForRarity`) tried `maxRarity` then fell back tier-by-tier until it found something. That biased rare bundles toward always yielding rare items. The current roller samples from the full wave distribution capped at the bundle's tier; `pickRegularUpgrade` / `pickCurse` still have a tier fallback, but only for pool-exhaustion edge cases.

**Rarity guarantee fix (2026-06-29):** Slot 1 originally called `pickRegularUpgrade(rollItemRarity(), ...)` — the roller could sample a lower tier than the bundle's own tier. Fixed by passing `upgradeValue` directly as the max rarity for slot 1.

**`forcedRarity` bypasses both the drop-chance roll and the rarity roll.**
A forced rarity implies a guaranteed spawn. If you want a forced rarity that still respects drop chance, handle the coin flip inside `DropBundles()` before calling `dropBundle()`.

**Bundle drops only trigger from projectile kills.**
`enemy.DropBundles()` is called in `CollisionManager.handleProjectileEnemyCollision`. Enemies killed by explosion AoE (via the `'explosion-damage'` event in MainScene) do not trigger bundle drops.

---

## Known Issues / Follow-up Work

- **Backend sync gap — fixed for online mode.** Online play now routes through `waveValidation.collectBundle()`, which the backend validates and rolls itself (`WaveService.collect_upgrade_bundle`) instead of trusting a client roll. Offline/sandbox still applies locally with no server round-trip, which is fine — there's no backend to desync from in that mode.
- **Per-wave grant cap (online).** The backend caps pickups per wave token (`WaveService._bundle_grant_cap`): `ceil(expected random drops × 4)` (min 2), plus the full `bundle_drop_max` of every scheduled boss with a guaranteed drop (22 for the dodecahedron/arrow head). Whatever a wave leaves unspent rolls into the next wave's token (`GameSave.bundle_grant_carryover`), since bundles last ~30000 wave ticks (their lifetime doesn't count down during the intermission) and routinely outlive the wave that dropped them — e.g. a boss pile left alone through the shop and collected next wave.
- **`replaces` field type mismatch — fixed.** `UpgradeDef.replaces` is `string[]` and is stored/iterated as an actual array of ids (`for (const replacedId of entry.def.replaces)` in `UpgradeSystem`); the old JSON-string bug doesn't apply to the current def-based system.
- **Curse variety.** 15 curses now exist across three stat-modifier families (`damage_reduc`, `health_reduc`, `shattered_bullet`) plus two effect-hook curses (`fragility_1/2`) — see [CURSES.md](./CURSES.md). `fragility_*` are additive-via-multiply on damage taken, not stat-channel additive, so the `UpgradeModifierSystem.addModifier` curse guard is exercised by `health_reduc_*`/`shattered_bullet_*` (both additive) but not by `fragility_*` or `damage_reduc_*` (both multiplicative-only).
- **"Show highest rarity" on bundle visual** — the bundle's visual rarity is set at spawn (before items are rolled). This is effectively correct since `upgradeValue` IS the cap for item rarity, but revisit if multi-rarity bundles with items above the visual tier are ever added.