# Enemy

**Base class:** `frontend/src/game/entities/enemies/Enemy.ts`  
**Enemy files:** `frontend/src/game/entities/enemies/`

---

## Base class – `Enemy`

An abstract base class all enemy types extend. Handles physics spawning, sprite rendering, health bar display, knockback, damage, and the rendering lifecycle.

### Stat fields (set in `SetDefaults()`)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `health` | `number` | 50 | Current HP |
| `maxHealth` | `number` | 50 | Maximum HP (set from `health` on spawn) |
| `speed` | `number` | 60 | Base movement speed (px/s) |
| `damage` | `number` | 10 | Damage dealt on player contact |
| `defense` | `number` | 0 | Flat damage subtracted from every incoming hit (min 1 damage always lands). Reduced per-hit by the attacker's `penetration` |
| `sides` | `number` | 4 | Number of polygon sides for the sprite texture |
| `radius` | `number` | 20 | Visual radius in pixels |
| `color` | `number` | `0xff0000` | Hex tint color |
| `fragmentWeight` | `number` (static) | 1 | This class's share of a wave's fragments relative to other classes. The wave plan hands each planned enemy fragments by this weight times a random 0.8–1.2 multiplier. Static because the spawn list is planned before any enemy exists |
| `fragments` | `FragmentCounts \| null` | `null` | What a player kill pays, set from the wave plan at spawn. Only planned wave spawns hold any, so sub-spawns, minions and summons pay nothing |
| `planIndex` | `number \| null` | `null` | This enemy's slot in the wave plan (`spawns` then `bosses`). `KillRewards` reports it so the server pays that slot's fragments |
| `bundleDropChance` | `number` | 0 | Override chance (0–1) for `DropBundles()`'s emitted rolls; `0` means "use the difficulty's default chance", not "never drop" |
| `canDropBundle` | `boolean` | `true` | Hard on/off switch for `DropBundles()` — `false` makes it a no-op regardless of `bundleDropChance`. Set to `false` via `EnemyManager.spawnEnemy(typeId, x, y, false)` for sub-spawns that shouldn't award their own bundles |
| `speedCap` | `number` | 2 | Maximum speed multiplier from wave scaling |
| `scale` | `number` | 1.0 | Visual + hitbox container scale |
| `hitboxSize` | `number` | 1.0 | Collision radius as a fraction of `radius × scale` |
| `knockbackResistance` | `number` | 0 | 0 = full knockback, 1 = immune |
| `barWidth` / `barHeight` | `number` | 20 / 4 | Health bar dimensions |
| `buffImmune` | `BuffID[]` | `[]` | Buffs `AddBuff` refuses on this enemy (see [BUFFS.md](BUFFS.md)) |

### Runtime state fields

| Field | Description |
|-------|-------------|
| `x` / `y` | World-space position, synced from container each frame |
| `velocityX` / `velocityY` | Current velocity applied to physics body |
| `rotation` | Current rotation angle |
| `isBoss` | When `true`, the enemy passes through map obstacles |
| `lastHitPlayerTime` | Timestamp of last contact damage to prevent rapid re-hits (500 ms cooldown) |
| `doOldPositionTracking` / `doOldVelocityTracking` / `doOldRotationTracking` | Opt-in flags for history arrays used by trail rendering |
| `oldPositionX[]` / `oldPositionY[]` | Ring buffer of recent world positions (used by `TrailRenderer`) |
| `hitSound` / `deathSound` | Audio keys played on hit and death |

### Abstract method

`SetDefaults()` — override to set the enemy's base stats before spawning.

### Rendering hooks (tModLoader-style)

| Hook | Signature | Default |
|------|-----------|---------|
| `PreDraw()` | `(): boolean` | Returns `true` (proceed) |
| `Draw()` | `(): void` | Updates sprite tint when `displayColor()` (`color` + buff tints, see BUFFS.md) changes |
| `PostDraw()` | `(): void` | Empty (override for trails, outlines) |

### AI hooks

| Hook | Description |
|------|-------------|
| `PreAI()` | Return `false` to skip AI this tick |
| `AI(playerX, playerY)` | Custom per-tick behaviour. Default is empty — base movement toward player is always applied via `moveTowards()`. |
| `OnHit(damage, source)` | Called when taking damage. Return `false` to cancel the hit. Default plays hit sound. |
| `OnHitPlayer(player)` | Called after this enemy's contact damage lands on the player. Default no-op. Override to apply a debuff, e.g. `player.AddBuff(BuffID.OnFire1, 3000)`. Its projectiles use `Projectile.OnHitPlayer` instead. |
| `OnDeath()` | Called when HP reaches 0. Default plays death sound. Override for drops, splits, explosions. |

`AI()` runs on the fixed 60 Hz logic tick, not per rendered frame — see [CORE.md](CORE.md#fixed-logic-timestep). A tick counter is therefore a valid clock (`240 ticks = 4 s`), and anything expressed in real units should scale by `FIXED_STEP_MS`, never by `scene.game.loop.delta`.

**There is no `OnSpawn()` hook on `Enemy`** (unlike `Particle` and `Projectile`, which have one). Per-spawn setup belongs in `SetDefaults()`; `maxHealth` is captured by `_spawn()` after all stat modifiers, so read `this.maxHealth` rather than caching `health` yourself.

### Public methods

| Method | Description |
|--------|-------------|
| `moveTowards(tx, ty)` | Lerp velocity toward a target (smoothing factor 0.15). Also lerps rotation. |
| `applyKnockback(vx, vy)` | Sets velocity directly, reduced by `knockbackResistance`. Suppresses AI for 100 ms. |
| `takeDamage(amount, source?, penetration?)` | Calls `OnHit`, runs buff `modifyEnemyHurt`, subtracts `(amount - effectiveDefense(penetration)) × buff DamageTaken` (min 1) from health, redraws health bar, flashes white. Calls `_die()` if HP ≤ 0. `CollisionManager` passes the hitting projectile's `penetration`. |
| `effectiveDefense(penetration?)` | `defense` plus buff `Defense`, after penetration, floored at 0 — excess penetration never becomes bonus damage. |
| `buffStat(stat, base)` | A stat after buffs, read from `buffTarget`. Every enemy-side buff read goes through this. |
| `AddBuff(id, ms, options?)` / `HasBuff(id)` / `ClearBuff(id)` / `GetBuffTime(id)` | Buff API, routed through `buffTarget` (overridden by `ArrowHeadPart` to the shared-health owner). See [BUFFS.md](BUFFS.md). |
| `takeBuffDamage(amount)` *(protected)* | Debuff damage: ignores defense, skips `OnHit` and the hit flash/sound. Emits `damage-dealt` with `source: 'dot'`. Calls `_die()` at 0 HP. |

### Module exports

| Export | Description |
|--------|-------------|
| `formatCompactNumber(value)` | Compresses a number to its largest place value with one truncated decimal digit: `1100 → "1.1K"`, `1050 → "1.0K"`, `2_500_000 → "2.5M"`, `940 → "940"`. Used for the `showEnemyHealthNumber` readout (`health/maxHealth`), which `drawHealthBar()` refreshes every frame. Truncated rather than rounded so the display never reads higher than the real value. |

### Internal methods (prefixed `_`)

| Method | Description |
|--------|-------------|
| `_spawn(scene, x, y, id)` | Creates the container, sprite, optional health bar/text, and physics body. Called by `EnemyManager`. |
| `_update(playerX, playerY)` | Per-frame tick: syncs position, runs history tracking, calls `PreAI/AI`, sets body velocity, calls render pipeline. |
| `_updateBuffs()` | Called by `MainScene.stepLogic` before enemy AI: ticks buffs and applies their life regen. Returns `true` if buff damage killed the enemy, so the scene can award the kill. |
| `_die()` | Clears buffs, emits `enemy-killed`, calls `OnDeath`, destroys health bar, plays fade-out tween. |
| `_destroy()` | Clears buffs and forcefully removes without death effects (used by `EnemyManager.clear()`). |

---

## Enemy types

All enemies are registered in `frontend/src/game/entities/enemies/index.ts` as a string-keyed registry used by `EnemyManager.spawnEnemy(typeId)`.

| Type ID | Class | Sides | Notes |
|---------|-------|-------|-------|
| `triangle` | `Triangle` | 3 | Basic fast enemy, first introduced wave 1 |
| `square` | `Square` | 4 | Slower, tankier than triangle |
| `super_triangle` | `SuperTriangle` | 3 | Faster, stronger triangle. Renders with an outer outline sprite |
| `pentagon` | `Pentagon` | 5 | Medium enemy |
| `diamond` | `Diamond` | custom rhombus | Uses `TextureGenerator.getOrCreateDiamond()` instead of a polygon. Performs dash attacks toward the player. Dash cooldown decreases at waves 10/15/20 |
| `hexagon` | `Hexagon` | 6 | Tough enemy, appears in boss waves |
| `octogon` | `Octogon` | 8 | High health, introduced mid-game |
| `super_square` | `SuperSquare` | 4 | Enhanced square with outline sprite |
| `dodecahedron` | `Dodecahedron` | 12 | Boss. High health, large size, fires acid projectiles. `isBoss = true` (passes through obstacles) |
| `arrow_head` | `ArrowHeadHead` | custom kite | Boss. Head of a multi-part worm — spawns and drives its own body/tail chain, owns every segment's stats and the shared health pool. See [ARROW_HEAD.md](ARROW_HEAD.md) |
| `arrow_head_body` | `ArrowHeadBody` | custom concave arrow | Body segment of `arrow_head`. No AI — positioned by the head each frame. Never spawned directly by a wave |
| `arrow_head_tail` | `ArrowHeadTail` | custom kite | Tail segment of `arrow_head`. Same behaviour as the body, far end of every stat curve |

### Enemy abilities

Enemy classes can compose from the `frontend/src/game/enemyAbilities/` directory:

| Ability | File | Description |
|---------|------|-------------|
| `Ability` | `Ability.ts` | Abstract base |
| `DashAbility` | `DashAbility.ts` | Rush toward the player |
| `ExplodeAbility` | `ExplodeAbility.ts` | Detonate on death |
| `ShieldAbility` | `ShieldAbility.ts` | Temporary damage immunity |
| `ShootAbility` | `ShootAbility.ts` | Fire projectiles at the player |
| `SplitAbility` | `SplitAbility.ts` | Split into smaller enemies on death |

These abilities are instantiated inside enemy subclass `SetDefaults()` or `AI()` methods and are not automatically applied — each enemy class opts in explicitly.
