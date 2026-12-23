# Player

**File:** `frontend/src/game/entities/Player.ts`  
**Extends:** `Phaser.GameObjects.Container`

The player character. Rendered as a polygon whose number of sides grows with the `polygon_upgrade` evolution milestone. Controlled via keyboard (WASD/arrows) or the left virtual joystick on mobile.

---

## Fields

| Field | Type | Description |
|-------|------|-------------|
| `sides` | `number` | Current polygon side count (starts at 3, increases with evolution) |
| `radius` | `number` | Visual radius in pixels (fixed at 25) |
| `attackType` | `AttackType` | Which projectile class to spawn on shoot |
| `hitboxSize` | `number` (getter) | Circular collision radius as a fraction of `radius`. Scales linearly from 0.65 (3 sides) to 1.0 (8+ sides) |
| `positionX` / `positionY` | `number` | World-space position, synced from physics body each frame |
| `body` | `Phaser.Physics.Arcade.Body` | Arcade physics body used for movement and collision |

### Private fields

| Field | Description |
|-------|-------------|
| `sprite` | Main polygon sprite |
| `headIndicator` | Small white circle at the front vertex, shows facing direction |
| `projectiles` | Array of active projectiles owned by this player |
| `projectileGroup` | Phaser `Group` of projectile containers (used by `CollisionManager`) |
| `lastFireTime` | Timestamp of last shot for cooldown enforcement |
| `activeSpinner` | Reference to the currently active `Spinner` projectile (only one allowed at a time) |
| `activeFlame` | Reference to the currently active `Flame` projectile (continuous beam) |
| `shielded` | Whether the shield ability is currently active |
| `shieldSprite` | Cyan semi-transparent circle rendered when shield is active |
| `isDashing` / `dashEndTime` | Dash burst state tracking |
| `dashSpeed` | Base dash speed (500 px/s) |
| `dashDuration` | How long each dash lasts (200 ms) |
| `dashDirection` | Unit vector the burst is travelling along |

Only the burst itself lives here. Dash cooldown, charge count and charge timers moved to `AbilitySystem` — see [ABILITY_SYSTEM.md](ABILITY_SYSTEM.md).
| `lastChargeReadyTime` | Latest ready time across all charges; used to queue sequential recharges |

---

## Methods

### Drawing

| Method | Description |
|--------|-------------|
| `Draw()` | Checks if `polygonSides` changed; if so, regenerates the polygon sprite via `TextureGenerator` and updates the circular hitbox. |
| `DrawWithColor(color)` | Temporarily swaps to a flash-color texture (red on damage). Restored after 100 ms. |
| `updatePolygon()` | Public wrapper for `Draw()` + hitbox update. Called when side count changes. |

### Movement

| Method | Description |
|--------|-------------|
| `move(vx, vy)` | Sets physics velocity. Input values are normalized so diagonal movement isn't faster. Speed is read from `GameManager.getPlayerStats().speed`. |
| `rotateTowards(x, y)` | Rotates the container to face a world-space point (mouse or right joystick). |

### Shooting

| Method | Description |
|--------|-------------|
| `shoot(targetX, targetY)` | Checks cooldown, then spawns projectiles from every polygon vertex, each pointing in the direction that vertex faces. Multishot from upgrades spawns multiple projectiles per vertex with spread. |
| `spawnProjectile(sx, sy, tx, ty)` | Selects the correct class (`Bullet` / variant, `Laser`, `Zapper`, `Flame`, `Spinner`), instantiates it, applies upgrade modifiers, then calls `scene.spawnProjectile()`. |
| `getBulletVariantClass()` | Reads active variant from `UpgradeSystem.getVariant('bullet')` and returns the corresponding class. |
| `applyUpgradeModifiers(projectile)` | Applies additive + multiplicative modifiers from `UpgradeModifierSystem` to `damage`, `speed`, `size`, `pierce`, `timeLeft`, and `thickness` (laser only; skipped on projectiles without the field). Global `attack` damage modifiers are applied on top of attack-specific ones. |
| Fire cooldown | There is no `getCooldown()`. `shoot()` instantiates the projectile class, reads `cooldown` from its `SetDefaults()` (bullet 300 ms, laser 750 ms), and divides it by the fire-rate buff stat. |

### Damage & Abilities

| Method | Description |
|--------|-------------|
| `takeDamage(amount, source?)` | No-ops if shielded. Otherwise passes damage through upgrade `modifyPlayerHurt` (armor, fragility, thorns), then buff `modifyPlayerHurt`, then multiplies by buff `DamageTaken`, records it for wave validation, triggers a red flash, and calls `GameManager.takeDamage()`. |
| `activateShield()` | Consumes one shield charge from `UpgradeEffectSystem`, sets `shielded = true`, renders the shield sprite, and schedules `deactivateShield()` after 3 seconds. Returns `false` (consuming nothing) if already shielded or out of charges. |
| `performDash()` | Fires the dash burst using current velocity direction (or facing angle if stationary). Always returns `true` — `AbilitySystem` has already confirmed a charge is ready. |
| `updateDash()` | Per-frame dash state, called from `update()`. Drives the physics body for the duration of the burst. |

**Abilities live in `AbilitySystem`, not here.** `Player` owns only the physics of the dash burst; charges, cooldowns, keybinds, ownership checks and HUD state are all in [ABILITY_SYSTEM.md](ABILITY_SYSTEM.md). The old `dash()`, `getDashCooldownProgress()`, `getDashQueueProgress()`, `getReadyDashCharges()` and `setMaxDashCharges(n)` no longer exist — the charge queue moved to `AbilitySystem.ChargeQueue` verbatim, and charge ceilings are now set through `ctx.abilities?.setCharges('dash_ability', n)`.

Both `performDash()` and `activateShield()` return `boolean` because they are called from `DashAbility.onActivate` / `ShieldAbility.onActivate`, where `false` means "declined — spend nothing".

### Buffs

| Method | Description |
|--------|-------------|
| `AddBuff(id, ms, options?)` / `HasBuff(id)` / `ClearBuff(id)` / `GetBuffTime(id)` | Buff API over the player's `BuffContainer`. See [BUFFS.md](BUFFS.md). |
| `_updateBuffs()` | Called first in `MainScene.stepLogic`: ticks buffs, then applies their life regen. Buff damage skips upgrade armor, the shield and the hurt flash, but is recorded as damage taken. |

Buffs are cleared at wave end and on `player-death`. Buff stats read on the player: `MoveSpeed` in `move()`, `FireRate` in `shoot()` (cooldown ÷ factor), `DamageTaken` in `takeDamage()`, and `Damage` at projectile spawn (`MainScene.spawnProjectile`).

### Lifecycle

| Method | Description |
|--------|-------------|
| `update()` | Called every frame by `MainScene`. Syncs position, updates dash state, updates spinner position, and ticks/cleans up all owned projectiles. |
| `clearProjectiles()` | Destroys all active projectiles. Called at wave end via the `clear-projectiles` scene event. |
| `getProjectiles()` | Returns the current projectile array. |
| `addProjectile(p)` | Registers a projectile for update tracking. Called by `MainScene.spawnProjectile()` for every player-owned projectile — that is the **only** registration point. Code that calls `scene.spawnProjectile(...)` must not also add the projectile itself, or it lands in the list twice and gets `_update()`d twice per frame. |
| `getProjectileGroup()` | Returns the Phaser Group used by `CollisionManager` for overlap detection. |
