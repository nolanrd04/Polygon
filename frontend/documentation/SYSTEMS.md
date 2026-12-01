# Systems

Systems live in `frontend/src/game/systems/`. They are classes instantiated once in `MainScene.create()` and updated each frame by `MainScene.update()`. Unlike entities, systems are not game objects — they manage groups of entities and coordinate cross-entity logic.

---

## System overview

| System | File | Role |
|--------|------|------|
| [AbilitySystem](ABILITY_SYSTEM.md) | `AbilitySystem.ts` | Binds every ability's key, owns charge queues and cooldowns, dispatches `Upgrade.onActivate`, feeds the HUD and mobile buttons |
| [CollisionManager](COLLISION_MANAGER.md) | `CollisionManager.ts` | Registers all Phaser overlap/collider callbacks; handles damage, knockback, pierce, and effects |
| KillRewards | `KillRewards.ts` | `awardPlayerKill(enemy)` — everything a player-credited kill awards; shared by projectile hits and debuff kills ([BUFFS.md](BUFFS.md)) |
| FragmentBudget | `FragmentBudget.ts` | The fragment economy's shared maths: tiers and worth, prices and roll discounts, conversion cost and auto-convert, the per-wave budget roll and its split among planned enemies, the starting wallet. Pure functions, no scene. The backend mirrors it in `app/core/fragment_budget.py` ([see Fragment economy](DIFFICULTY.md#fragment-economy)) |
| FragmentPopups | `FragmentPopups.ts` | The floating "+N" per tier on each paying kill; a pooled set of Phaser objects fed by the `fragments-awarded` event |
| [EnemyManager](ENEMY_MANAGER.md) | `EnemyManager.ts` | Spawns, updates, and removes enemies; manages enemy projectiles; applies wave scaling |
| [MapManager](MAP_MANAGER.md) | `MapManager.ts` | Generates the seeded obstacle layout and background grid |
| [ProjectileManager](PROJECTILE_MANAGER.md) | `ProjectileManager.ts` | Legacy — mostly unused; Player now manages its own projectiles directly |
| [TouchControlManager](TOUCH_CONTROL_MANAGER.md) | `TouchControlManager.ts` | Virtual joysticks and pause button for mobile input (abilities are DOM pads — see [COMPONENTS.md](COMPONENTS.md)) |
| [WaveManager](WAVE_MANAGER.md) | `WaveManager.ts` | Drives wave start/end flow; schedules enemy spawning; delegates difficulty to the `Difficulty` interface |
| [Upgrade systems](UPGRADE_MANAGER.md) | `upgrades/` | UpgradeSystem, UpgradeEffectSystem, UpgradeModifierSystem, EffectHandlers |

---

## How systems interact

```
MainScene.update()
    │
    ├── TouchControlManager.update()
    │       └── calls player.move(), player.rotateTowards(), player.shoot()
    │           (abilities are DOM pads: activate-ability → AbilitySystem.activate(id))
    │
    ├── UpgradeEffectSystem.onUpdate(delta)
    │       └── fires onUpdate handlers (e.g. regeneration heals GameManager)
    │
    ├── player.update()
    │       └── ticks owned projectiles, updates spinner/flame position
    │
    ├── enemyManager.update(playerX, playerY)
    │       └── ticks each enemy._update(), ticks enemy projectiles
    │
    └── waveManager.isWaveComplete() → waveManager.completeWave()
            └── waveValidation.completeWave() (backend submit)
            └── GameManager.completeWave() (offline wave bonus, pre-load the next wave)
            └── currentWave++

CollisionManager (event-driven, registered in create())
    ├── player projectile ↔ enemy → handleProjectileEnemyCollision()
    │       → UpgradeEffectSystem.onProjectileHit() (lifesteal, etc.)
    │       → enemy.takeDamage()
    │       → awardPlayerKill() (KillRewards.ts: kill, the enemy's planned fragments, on-kill hooks, bundles)
    │       → projectile._recordHit() (pierce management)
    │       → enemy.applyKnockback()
    │
    ├── enemy projectile ↔ player → handleEnemyProjectilePlayerCollision()
    │       → player.takeDamage()
    │
    ├── player ↔ enemy → handlePlayerEnemyCollision()
    │       → player.takeDamage()
    │       → UpgradeEffectSystem thorns check
    │
    └── projectile ↔ obstacle → processProjectileObstacleCollision()
            → ricochet if effect active, else projectile._destroy()

EventBus (shared by all systems and React)
    ├── game-pause/resume → MainScene pauses/resumes
    ├── wave-complete → React shows WaveComplete modal, then the intermission
    ├── intermission-start → React shows intermission controls (session start)
    ├── show-upgrades / hide-upgrades → shop opened / closed
    ├── request-start-wave → GamePage.handleStartWave → start-next-wave
    ├── upgrade-selected → MainScene.applyUpgrade()
    ├── player-death → MainScene shows death text; GamePage saves death state
    ├── player-stats-update → GamePage updates HUD
    ├── enemy-explode → MainScene draws explosion + deals AOE
    ├── request-ability-state → MainScene answers with ability-state-update { slots }
    └── evolution-milestone → MainScene applies polygon_upgrade

AbilitySystem (event-driven, bound in create())
    ├── keydown-<key> per binding → AbilitySystem.activate(id)
    │       └── ownership + charge check → Upgrade.onActivate(ctx) → spend on true
    ├── activate-ability (mobile pad tapped) → AbilitySystem.activate(id)
    └── getSlots() → desktop HUD cards AND mobile ability pads
```

### Key dependencies

- `WaveManager` depends on `EnemyManager` (to spawn enemies and check active count).
- `CollisionManager` depends on both `Player` and `EnemyManager` (to get Phaser groups).
- `EnemyManager` depends on `WaveManager` indirectly (wave number drives scaling).
- All systems read upgrade state from `UpgradeSystem` / `UpgradeEffectSystem` / `UpgradeModifierSystem`.
- All systems communicate state changes via `EventBus` and `GameManager`.
