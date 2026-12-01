# Online Mode

Online mode is active whenever `localStorage.getItem('token')` returns a non-empty string. In this mode the backend is authoritative for the fragment wallet, the wave plan and upgrade validation, wave telemetry is submitted for anti-cheat checks, and the server saves progress as each action happens (the client only loads).

---

## Wave token system

Each wave is bookended by two backend calls that form a validation envelope.

### Wave start — `POST /api/waves/start`

Called by `WaveValidationService.startWave()` at the beginning of every wave. The request includes the wave number and the map seed. The backend responds with:

- A short-lived **wave token** (JWT) that expires in a fixed window (reported in `expires_in` seconds).
- The **offered upgrades** for this wave — three upgrade objects chosen server-side using the same rarity weights as `NormalDifficulty.getRarityWeights()`. A reload gets the same offer back.
- The **wave plan**: the spawn list, each enemy's fragment payout and the wave bonus, rolled by the server. `WaveManager` spawns from it, and a reload gets the same plan, so reloading can't reroll what spawns or pays.
- The **wallet** and any between-waves bundle **buffs** the save already holds.

The server rejects a wave number that doesn't match a live save's current wave.

The token is stored privately in `WaveValidationService.waveToken`. All wave stats (kills, damage dealt, damage taken, player positions) are accumulated locally during the wave.

### In-wave telemetry collection

While the wave runs, `WaveValidationService` records:

| Method | Trigger | What it stores |
|--------|---------|----------------|
| `sampleFrame(x, y, vx, vy, health)` | Every N frames from `MainScene` | `{ frame, timestamp, player }` — position and health snapshot |
| `recordEnemyDeath(type, x, y)` | `CollisionManager` on kill | `{ type, x, y, frame }` |
| `recordDamage(amount)` | Projectile hit handler | Running total of damage dealt |
| `recordDamageTaken(amount)` | `Player.takeDamage()` | Running total of damage received |
| `recordPlannedKill(planIndex)` | `KillRewards` when a planned enemy dies | The enemy's index in the server's plan |

Frame samples are sub-sampled: if the array exceeds 200 entries, every other entry is dropped. This caps the payload size regardless of wave length.

All recording methods guard against post-death calls — if `GameManager.getPlayerStats().isDead` is true, they return immediately without updating state.

### Wave completion — `POST /api/waves/complete`

Called by `WaveValidationService.completeWave()` after `WaveManager` signals the wave is done. The payload includes the wave token plus all accumulated telemetry:

```
token, wave, kills, total_damage, hits, dot_damage, current_health,
damage_taken, frame_samples, enemy_deaths, upgrades_used,
planned_kills, fragments_earned, shots_fired, shot_frames, wave_start_frame, is_death
```

The server credits fragments from its own plan: exactly the `planned_kills` indices it can match to reported deaths, plus the wave bonus. The response carries the authoritative wallet, which replaces the local one. A death submission (`is_death`) still pays its planned kills but never the wave bonus, since the wave wasn't completed.

`shot_frames` and `wave_start_frame` place shots and held bundle buffs on the server's buff timeline (see [BUFFS.md](BUFFS.md#bundle-drops)).

The backend validates the telemetry against what it expects for the given wave, upgrade set, and seed. On success the token is cleared from `WaveValidationService` and the game proceeds to the [intermission](WAVE_MANAGER.md#intermission). The next token is pre-loaded before the intermission starts. Its frame counter runs from then, and `wave_start_frame` marks when the player actually pressed Start Wave. Shots fired before that frame are not recorded, intermission movement samples are dropped at that frame (all but the last), and the server times the wave from it for run analytics.

If the call fails (network error, expired token, validation rejection), `completeWave()` returns `{ success: false, errors: [...] }`. The game currently logs the errors but continues — validation failures do not block the player.

---

## Upgrade selection

### `POST /api/waves/select-upgrade`

When the player buys an upgrade between waves, `WaveValidationService.selectUpgrade()` sends the upgrade ID, the current wave number and `auto_convert` (the shop toggle). The backend:

1. Verifies the upgrade was in the offered pool for this wave.
2. Works out the price from the saved offer, discount included, never from the client.
3. Pays it from the wallet, converting other tiers first only if `auto_convert` is on.
4. Writes the payment, the upgrade and the purchase history in one guarded write that only applies if nothing else changed the wallet, the offer slot or the pickup count in between. A conflict returns 409.
5. Shifts the saved health and max health when the upgrade changes max health, the same way the client raises current health with it, so a refresh restores the same health.
6. Returns `{ success: true, fragments: <wallet> }`.

The frontend uses the returned wallet, not a locally computed value, to update `GameManager`.

### `POST /api/waves/convert-fragments`

The Convert tab sends `{ from_tier, to_tier, amount }`. The server works out the cost, applies it in a guarded write and returns the wallet.

### `POST /api/waves/reroll`

When the player pays to reroll the upgrade pool, the server charges the fixed reroll price (the client sends no cost) and generates a new set of three upgrades. The response contains `{ success: true, offered_upgrades: [...], fragments: <wallet> }`. `WaveValidationService` updates its `offeredUpgrades` cache and returns the new pool to the caller.

### `POST /api/waves/bundle-pickup`

`WaveValidation.collectBundle()` sends `{ wave, bundle_tier, token, offer_open, frame }` when the player walks over an upgrade bundle. The backend rolls the contents (upgrades, curses and buffs) and returns `{ success, upgrade_ids, buffs }`, where each buff is `{ buff, duration (ms), stats }`. The client applies both exactly as given and never rolls a buff locally online; a buff picked up between waves is held until the wave starts. A pickup between waves (`offer_open`) is saved at once, so a reload or Quit then Continue keeps it; one made mid-wave is dropped if the page is refreshed before the wave completes. Mid-wave upgrades sit on the wave token until the wave completes; granted buffs go on the token's `bundle_buffs` ledger for buff-aware validation, starting at `frame`, or at the wave's start for a between-wave (`queued`) pickup. Full flow: [UPGRADE_BUNDLE.md](UPGRADE_BUNDLE.md#architecture--call-chain), buff rules: [BUFFS.md](BUFFS.md#bundle-drops).

---

## Save system

**File:** `frontend/src/game/services/SaveManager.ts`

The client never writes the save. The server saves each action as it happens, and `SaveManager` only loads (`GET /api/saves/full`, `GET /api/saves/validate-load`) and keeps local session state.

| What | Saved by | When |
|------|----------|------|
| Wave, kills, health, max health, speed, polygon sides, wallet, upgrades | `POST /api/waves/complete` | Wave completion and death |
| Purchase, wallet, purchase history | `POST /api/waves/select-upgrade` | Each purchase. Also max health and health when the upgrade changes max health |
| Wallet | `POST /api/waves/reroll`, `/convert-fragments` | Each reroll or conversion |
| Between-waves upgrades and buffs | `POST /api/waves/bundle-pickup` | At pickup (max health and health shift if the upgrade changes max health). Mid-wave pickups persist at wave completion |
| Offer and wave plan | `POST /api/waves/start` | When the wave's token is issued, reused on a reload |

Health is deliberately not checkpointed mid-wave or during the intermission, so a refresh in either restores the last saved health: the last completed wave's, adjusted by any max-health upgrade bought since.

The death state is a local snapshot for the death screen (see below).

---

## Death state and freezing

The death state is a snapshot captured at the exact moment of death, before any async code runs:

```ts
GameManager.freezeDeathState()   // called first, in GameManager itself
SaveManager.freezeDeathState()   // called next, reads GameManager's frozen snapshot
```

`GameManager.freezeDeathState()` records the kill count and wave at the instant of death. `SaveManager.freezeDeathState()` reads that snapshot so that kills from in-flight projectiles arriving after the death event are not lost.

The frozen state contains: `frozenAt`, `wavesCompleted`, `enemiesKilled`, `timeSurvived`, `fragmentsAtDeath`. It cannot be overwritten — the flag `deathStateFrozen` makes all subsequent freeze calls return the existing object.

---

## Loading a saved game

`SaveManager.loadFullGame()` calls `GET /api/saves/full`. If the response has `can_continue: false`, the method returns `null` and the main menu shows the game-over state instead of a continue option.

On a successful load, `SaveManager.restoreGameState(save)` applies the data:

1. Sets the wave number in `GameManager`.
2. Restores all player stats (health, max health, speed, polygon sides, the fragment wallet, kills, unlocked attacks). A save from before fragments has points, which become commons.
3. Calls `GameManager.setAppliedUpgrades()` with the ordered upgrade ID list from the purchase history.
4. Sets the map seed via `GameManager.setSeed()`.
5. Calls `SaveManager.restoreFromLoad()` to repopulate the local upgrade history so future saves are cumulative rather than starting from scratch.

`MainScene.applyUpgrade()` is then called for each upgrade in purchase order with `isRestore = true`, which suppresses cost deduction, sound effects, and backend sync — the upgrade effect is applied without any side effects.

---

## Online vs offline summary

| Behavior | Online | Offline/Sandbox |
|----------|--------|-----------------|
| Wave token | Issued by backend | Not issued |
| Offered upgrades | Backend-generated | Locally generated |
| Fragment wallet | Backend-authoritative | Locally tracked |
| Wave plan (spawns and payouts) | Rolled by the server | Rolled by `WaveManager` |
| Purchase, reroll, convert | Backend-processed | Locally processed |
| Telemetry | Submitted on wave complete | Discarded |
| Save persistence | Saved by the server as each action happens | Local copy-paste JSON only |
| Death state | Local snapshot (the server records the death through `/api/waves/complete`) | Local snapshot |
