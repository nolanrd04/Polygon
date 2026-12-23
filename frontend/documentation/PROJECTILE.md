# Projectile

**Base class:** `frontend/src/game/entities/projectiles/Projectile.ts`

---

## Base class – `Projectile`

An abstract base class for all projectiles. Handles spawning, physics movement, lifetime tracking, per-enemy hit cooldowns, pierce logic, and the rendering lifecycle.

### Stat fields (set in `SetDefaults()`)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `damage` | `number` | 10 | Damage per hit |
| `damageMultiplier` | `number` | 1 | Multiplied against `damage` at collision time (e.g. 0.5 for reduced-damage hits). `MainScene.spawnProjectile` also multiplies in the owner's buff `Damage` at fire time, so set it in `SetDefaults()` (before spawn) and never copy it to child projectiles — see [BUFFS.md](BUFFS.md#outgoing-damage) |
| `penetration` | `number` | 0 | Armor penetration — how much of the enemy's `defense` this hit ignores. The enemy's armor is floored at 0, so excess penetration is wasted rather than becoming bonus damage. E.g. `BuckshotPellet` sets 15, so Dodecahedron's 25 defense only subtracts 10 |
| `speed` | `number` | 400 | Travel speed (px/s) |
| `size` | `number` | 5 | Radius in pixels; drives both the hitbox and sprite scale |
| `pierce` | `number` | 1 | Maximum unique enemies this projectile can hit before being destroyed |
| `color` | `number` | `0x00ffff` | Hex tint |
| `glowAlpha` | `number` | 0.3 | Opacity of the glow effect layer |
| `glowScale` | `number` | 1.5 | Size of glow relative to main sprite |
| `timeLeft` | `number` | 60 000 | Lifetime in milliseconds before auto-destroy |
| `hitEnemyCooldown` | `number` | 500 | Milliseconds before the same enemy can be hit again by this projectile. Allows homing/piercing projectiles to re-hit |
| `canCutTiles` | `boolean` | false | If true, terrain collisions count as pierce hits but don't destroy the projectile |
| `knockback` | `number` | 0 | Knockback force applied to enemies on hit |
| `spawnSound` | `string` | `''` | Audio key played on spawn |

### Position & movement fields

| Field | Description |
|-------|-------------|
| `positionX` / `positionY` | World-space position, synced from physics body each frame |
| `velocityX` / `velocityY` | Current velocity; modify in `AI()` for homing/curved shots |
| `rotation` | Current angle in radians |
| `owner` | `'player'` or `'enemy'` |
| `ownerId` | ID of the entity that spawned this projectile |
| `buffFlags` | `Set<BuffID>` stamped by the shooter's buffs at spawn (`modifyProjectileSpawn`). Each id's `onProjectileHit` runs when this lands — see [BUFFS.md](BUFFS.md#projectile-stamps) |
| `buffSignature` | Player projectiles: the damage/DoT buffs active at spawn, set by `MainScene.spawnProjectile`. Wave validation buckets hits by it — see [BUFFS.md](BUFFS.md#buff-signature) |
| `doOldPositionTracking` | Opt-in flag for trail rendering |
| `oldPositionX[]` / `oldPositionY[]` | Ring buffer of past positions |

### Abstract method

`SetDefaults()` — override to set the projectile's base stats.

### Rendering hooks

| Hook | Signature | Default |
|------|-----------|---------|
| `PreDraw()` | `(): boolean` | Returns `true` |
| `Draw()` | `(): void` | Updates sprite tint when `color` changes; updates sprite scale when `size` changes |
| `PostDraw()` | `(): void` | Empty (override for trails) |

### Lifecycle hooks

| Hook | Description |
|------|-------------|
| `AI()` | Called every frame. Override to change velocity for homing or curved behavior. Default: no-op (straight line). |
| `OnHitNPC(enemy)` | Called when hitting an enemy. Return `false` to suppress default collision damage. |
| `OnHitPlayer(player)` | Called after an enemy-owned projectile's damage lands on the player. Default no-op. Override to apply a debuff from one specific projectile class, e.g. `player.AddBuff(BuffID.OnFire1, 3000)`. |
| `OnObstacleCollide(obstacle?)` | `(): boolean`, default `true`. Called when hitting a map obstacle, before `CollisionManager` decides what happens next. Return `true` to let the default pierce/destroy handling run afterward; return `false` to take full ownership of the collision (e.g. ricochet — see below). |
| `OnKill()` | Called when the projectile is destroyed for any reason. Override for death effects (explosions, particles). |

### Helper methods (usable in `AI()` or hooks)

| Method | Description |
|--------|-------------|
| `distanceTo(x, y)` | Euclidean distance to a point |
| `angleTo(x, y)` | Angle in radians toward a point |
| `moveTowards(x, y)` | Sets velocity and rotation to move toward a point at current `speed` |
| `ricochet(obstacle)` | Reflects velocity off an obstacle using the surface normal. Increments pierce count; destroys if exhausted. Pure physics — knows nothing about upgrades; call it from `OnObstacleCollide()` (returning `false`) when a class should bounce. |
| `swapToCustomCircle(options)` | Replaces the default sprite with a custom-colored translucent circle texture. |

### Internal methods (prefixed `_`)

| Method | Description |
|--------|-------------|
| `_spawn(scene, sx, sy, tx, ty)` | Creates container, sprite, optional graphics, physics body. Sets initial velocity toward target. |
| `_update()` | Per-frame: syncs position, checks lifetime, calls `AI()`, applies velocity, calls render pipeline. |
| `_canHitEnemy(enemyId)` | Returns `true` if the hit cooldown for this enemy has elapsed. |
| `_recordHit(enemyId)` | Records hit timestamp, increments `currentPierceCount` on first hit of each unique enemy. Destroys if pierce limit reached. |
| `_isOutOfBounds(w, h)` | Returns `true` if position is outside the world bounds plus a 50 px margin. |
| `_destroy()` | Calls `OnKill`, destroys the container, removes from `GameManager` registry. |

---

## Player projectiles

Located in `frontend/src/game/entities/projectiles/player_projectiles/`.

### Bullet (and variants)

**File:** `Bullet.ts`

The default projectile. Small, fast, green-tinted circles. Multishot and pierce upgrades apply directly. Three subclasses swap behavior via `OnHitNPC` / `AI`:

| Class | Behavior |
|-------|----------|
| `Bullet` | Default straight-line shot |
| `HeavyBullet` | Larger, slower, higher damage, more knockback |
| `HomingBullet` | In `AI()`, steers toward the nearest enemy using a lerp on velocity |
| `ExplosiveBullet` | Deals its normal direct hit, and on hit / obstacle / death spawns a `BulletExplosion` (stationary AOE projectile, `damageSource: 'explosion'`) through `spawnProjectile`, so the blast damages through `CollisionManager` like any shot |

`Bullet`, `ExplosiveBullet`, and `BuckshotPellet` each override `OnObstacleCollide()` to check `UpgradeEffectSystem.hasEffect(UpgradeEffectID.Ricochet)` and call `this.ricochet(obstacle)` when owned — see [UPGRADES.md § Effect upgrades that need per-class behavior](UPGRADES.md#effect-upgrades-that-need-per-class-behavior) for why this check lives here instead of in `CollisionManager`. `HomingBullet` is incompatible with the upgrade and never checks it.

### Laser

**File:** `Laser.ts`

Hitscan beam: it never travels (`speed = 0`) and its body is disabled in `OnSpawn()`, so the arcade overlap path never fires for it. All damage is resolved geometrically in `castBeam()`. With the `ricochet` effect (the `reflection_*` upgrades, see [UPGRADES.md](UPGRADES.md#laser-only-upgrades)) the beam reflects off obstacles and re-casts; without it, one straight shot.

Each `castBeam()` pass is one segment:

1. Casts a ray from the current origin (the muzzle, or the previous bounce point) along the beam direction, up to the remaining range or the world edge (`distanceToRectEdge`). `range` (1600) is shared across **all** segments — `pathUsed` accumulates and the beam dies when it runs out.
2. Clips the ray at the nearest obstacle. It reads the invisible static circle hitboxes in `mapManager.getObstacles()` (the drawn graphics have no body and are skipped), and remembers that obstacle's center for the reflection.
3. Collects every enemy whose hit circle (`radius × scale × hitboxSize`, plus half the red core width, `thickness × coreWidthMult / 2`) touches the clipped ray, sorts them nearest-first, and hits up to the remaining pierce budget. The hit width therefore equals the visible red core, not just `thickness`.
4. Each hit goes through `scene.collisionManager.applyProjectileHit(this, enemy)` ([COLLISION_MANAGER.md](COLLISION_MANAGER.md#applyprojectilehitprojectile-enemy)), so it gets the same upgrade/buff/DoT/wave-validation handling as a moving projectile, then spends one charge of the pierce budget. Pierce bookkeeping is done by hand here (`currentPierceCount++` per hit) — the laser never calls `_canHitEnemy`/`_recordHit`, because `_recordHit` auto-destroys the projectile and would pop the beam mid-fade instead of letting the last segment play out.
5. If the pierce is spent (or the pierce multiplier hits its floor) with more enemies still in line, the segment is cut to the far edge of the last enemy hit, so the beam visibly stops there instead of drawing through the rest.
6. A segment that actually reached an obstacle (not trimmed by enemies), with a reflection charge left and pierce remaining, bounces. `OnSpawn()` reads the charge pool from the Ricochet effect total (`bouncesRemaining`; each `reflection_*` stack adds 1). The obstacle touch itself costs one pierce and bursts sparks at the touch point; after a `bounceDelay` (50 ms) charge, the direction reflects off the obstacle circle's surface normal and `castBeam()` re-casts from 1 px off the surface. A touch that spends the last pierce ends the beam without spending a charge — it was never a reflection.

Phases run `casting → waiting (charge) → casting → … → done`, driven from `AI()`. `timeLeft` is the worst case (`segmentFade + bounceDelay × pierce`) so the container outlives the final segment's fade silently. `castBeam()` is separate from `OnSpawn()` so a future sustained-beam variant can re-cast on a tick.

**Re-hits are allowed.** There is no per-enemy dedup across segments: an enemy already hit by one segment can be hit again by a later bounced segment (e.g. an enemy sitting against a wall takes the beam coming in *and* going out — wall-adjacent targets are the Reflection burst combo). One enemy can still only be hit once *per segment* (the scan visits each enemy once), and consecutive hits are always separated by the 50 ms bounce charge, never instant. The pierce budget is the only limiter, and it is load-bearing for online wave validation: every landed hit — unique enemy or re-hit — spends one charge, so a beam reports at most `pierce` enemy hits per shot no matter how much it bounces (bound documented in the backend's `_calculate_max_hits_per_shot`).

**Damage per hit** is `baseDamage × falloff × pierceMult`, scaled from the base each hit (never compounded on `this.damage`):
- `falloff` drops linearly from 100% to `minDamage` (30%) at `damageRange` (400 px), measured along **cumulative path length** across all segments — the beam does not regain energy at a bounce. Past `damageRange`, everything takes flat `minDamage`.
- `pierceMult` is `(1 - pierceDamageReduction)^i` with `i` the global count of hits this shot has already landed (20% less per hit: 100%, 80%, 64%, 51%). It compounds across segments and across re-hits, so a bounce-back re-hit is always the weaker hit. Hitting stops once it falls below `minPierceMultiplier` (5%).

**Rendering:** the visible beam is only a flourish: `usesCustomRendering = true`. Each live segment is stored in world coords (`BeamSegment`: endpoints, `bornAt`, and a `fromMuzzle` flag — index can't tell you which end behind the player once earlier segments have dropped) and `Draw()` converts them around the muzzle. The container keeps the fire angle for the tail seam trick: the muzzle segment starts `tailDepthForThickness()` px behind the muzzle so the player's polygon hides the seam and the beam reads as growing out of the ship. Each segment draws three layered `Graphics` lines — a glow (`glowWidthMult` 2.5 × `thickness` at 0.65 alpha), a red core (`coreWidthMult` 1.5, also the hit width), and a white center (`whiteWidthMult` 0.5) — closed by a dome cap (filled circles matching each stroke width) at the segment end; bounce junctions get a bead, the muzzle end gets no cap. Every segment fades linearly from full alpha to 0 over its own `segmentFade` (250 ms) and `AI()` drops it when done, so segments vanish independently.

**Lighting:** `AI()` adds a point light every `lightSpacing` (24 px) along every live segment at `lightIntensity` (`LightingIntensityID.Projectile`), fading with the segment; only the muzzle segment lights the tail behind the player. While a bounce charges, a flare light grows at the touch point. Lights merge by max, so overlaps don't stack. See [LIGHTING.md](LIGHTING.md).

**Knockback:** `knockback = 3`, applied by `CollisionManager` like any projectile, so the Knockback Boost upgrades work. The push direction is from the muzzle (`positionX/Y`) toward the enemy, not along the beam, so enemies off to the side of the beam get pushed diagonally.

Defaults: damage 15, pierce 4, cooldown 750 ms, thickness 3, range 1600, `damageRange` 400, `segmentFade` 250 ms, `bounceDelay` 50 ms, color `COLORS.laser` (red, `0xff0000`). `timeLeft` is derived in `OnSpawn()` (worst-case above), not a flat default.

**Upgrades that change it:** `Player.applyUpgradeModifiers()` applies `thickness` modifiers (the `wider_lens_*` upgrades) before `OnSpawn()` runs, so the hit test and drawing both use the widened beam. The `reflection_*` upgrades feed `bouncesRemaining` — actual bounce count is `min(bouncesRemaining, pierce)`, since the shared pierce budget caps bouncing from the other side. See [UPGRADES.md](UPGRADES.md#laser-only-upgrades).

### Zapper

**File:** `Zapper.ts`

Chain-lightning projectile. On collision, it jumps to the nearest enemy within a set radius.

### Flame

**File:** `Flame.ts`

Continuous short-range cone. Only one instance exists at a time; when the player holds fire it repositions the existing flame rather than spawning a new one.

### Spinner

**File:** `Spinner.ts`

A large spinning hitbox that orbits the player. Uses `followPlayer(x, y)` to track the player position. Only one spinner can be active at a time. `pierce` is set to the player's `sides` count so a more-evolved polygon has more piercing hits per revolution.

---

## Enemy projectiles

Located in `frontend/src/game/entities/projectiles/enemy_projectiles/`.

| Class | Description |
|-------|-------------|
| `EnemyBullet` | Basic enemy projectile. Straight-line. |
| `AcidBullet` | Slow-moving projectile fired by the Dodecahedron boss. |
| `AcidExplosion` | AOE hazard created when an AcidBullet lands. |
| `DodecahedronBullet` | Boss-specific projectile with custom stats and visual. |
| `ArrowHeadBodyProj` | Fired by the Arrow Head boss. Overrides `OnObstacleCollide()` to always call `this.ricochet(obstacle)` and return `false` — bounces off walls unconditionally, no upgrade involved. |
