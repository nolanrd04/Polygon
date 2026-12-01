# Services

Services live in `frontend/src/game/services/`. They handle persistence, backend communication, and offline play. The configured Axios instance lives in `frontend/src/config/axios.ts`.

---

## Axios (config/axios.ts)

A configured `axios` instance shared by all services.

**Request interceptor:** Automatically injects `Authorization: Bearer <token>` from `localStorage.token` on every outgoing request.

**Response interceptor:** On a `401 Unauthorized` response, clears `localStorage.token` and redirects to `/login` — unless the request was to an auth endpoint (`/auth/login`, `/auth/register`), which handles its own error.

---

## SaveTypes.ts

TypeScript interfaces and enums that define the shape of all save data, both frontend-facing and backend-facing (snake_case variants). This file has no runtime behaviour — it is documentation for the data contract between the client and server.

### Save categories

The client no longer writes save sections one by one. The server persists everything as it happens (wave completion and death through `/api/waves/complete`, purchases through `/api/waves/select-upgrade`, `/reroll` and `/convert-fragments`, bundle pickups through `/api/waves/bundle-pickup`). The client only reads: `GET /api/saves/full` and `GET /api/saves/validate-load`. The categories below are the shape of that read.

| Category | Holds |
|----------|-------|
| `GameStats` | Current wave, kills, seed, time survived |
| `Fragments` | The wallet: a count per tier (`FragmentCounts`). A save from before fragments has `points` instead and `restoreGameState` converts it |
| `Upgrades` | The ordered purchase history |
| `PlayerState` | Health, max health, speed, polygon sides, unlocked attacks |
| `DeathState` | Written once on death |

Health and max health are saved at wave completion and death, and also when a shop purchase or an intermission pickup changes max health (the server shifts both by the same amount, as the client does). They aren't saved mid-wave, so a mid-wave refresh restores the last completed wave's health.

### Key types

- `UpgradeEntry` – `{ upgradeId, purchasedAt, waveNumber }`. Order is preserved to allow correct stat reconstruction on load.
- `DeathFrozenState` – `{ frozenAt, wavesCompleted, enemiesKilled, timeSurvived, fragmentsAtDeath }`. Immutable once set.
- `FullGameSave` – composite of the categories above plus `canContinue` and `lastSavedAt`. Used for `GET /api/saves/full`. `fragments` is optional and `points` is the legacy field.
- `WaveSnapshot` – anti-cheat token + pre-wave locked state.

---

## SaveManager

**File:** `SaveManager.ts`  
**Export:** `SaveManager` (singleton)

Holds the local session state (upgrade history, death snapshot) and loads a saved game from the backend. It writes nothing to the backend: the server saves each action as it happens (see Save categories above).

### Session initialization

| Method | Description |
|--------|-------------|
| `initialize()` | Called by `GameManager.reset()` on new game. Clears death state and upgrade history. |
| `restoreFromLoad(upgradeHistory)` | Called after loading a saved game. Preserves the upgrade history for correct future saves. |

### Upgrade tracking

| Method | Description |
|--------|-------------|
| `recordUpgradePurchase(upgradeId, wave)` | Appends an `UpgradeEntry` to the in-memory history. Call this every time the player buys an upgrade. |
| `getUpgradeHistory()` | Returns the full ordered `UpgradesSaveData` struct. |
| `getUpgradeIds()` | Returns just the IDs in purchase order. |

### Death state management

| Method | Description |
|--------|-------------|
| `freezeDeathState()` | Captures the exact moment of death (wave, kills, time, wallet). Can only run once per session; subsequent calls return the cached value. Called immediately in `GameManager.takeDamage()` before anything else. |
| `isDeathStateFrozen()` | Whether death has occurred. |
| `getDeathState()` | Returns the frozen state or `null`. |

### Current state getters

| Method | Description |
|--------|-------------|
| `getCurrentGameStats()` | Wave, kills, seed and time survived, for the local (offline) save export |
| `getCurrentFragments()` | The wallet from `GameManager` |
| `getCurrentPlayerState()` | Health, max health, speed, polygon sides, unlocked attacks |

### Load operations

| Method | Description |
|--------|-------------|
| `loadFullGame()` | `GET /api/saves/full`. Returns `null` if no save exists or `can_continue` is `false`. Transforms snake_case backend fields to camelCase. |
| `hasSavedGame()` | `GET /api/saves/validate-load`. Returns `{ exists, wave }`. |
| `restoreGameState(savedData)` | Applies a loaded `FullGameSave` to `GameManager` — sets wave, player stats (health, max health and the wallet come straight from the save; a points-only save becomes commons), applied upgrades, and seed. Also calls `restoreFromLoad()`. The upgrade replay afterwards keeps the saved health and only rebuilds the max, which is why the server has to save health when a purchase changes max health. |

---

## WaveValidation

**File:** `WaveValidation.ts`  
**Export:** `waveValidation` (singleton of `WaveValidationService`)

Manages per-wave communication with the backend: starts waves (gets a token + offered upgrades), records gameplay telemetry, and submits wave completion for server-side validation.

In **offline/sandbox mode** (no `localStorage.token`) or when the player is dead, all backend calls are silently skipped and local logic replaces them.

### Wave lifecycle

| Method | Online behavior | Offline behavior |
|--------|----------------|-----------------|
| `startWave(waveNumber, seed)` | `POST /api/waves/start` → gets `waveToken`, `offeredUpgrades`, the server's `wavePlan`, the wallet and any saved between-waves buffs | Generates 3 local upgrades weighted by rarity; returns cached offers; no plan (`WaveManager` rolls its own) |
| `completeWave(waveNumber, isDeath)` | `POST /api/waves/complete` with the telemetry payload and `planned_kills`; the response's wallet replaces the local one | Returns `{ success: true }` immediately |
| `selectUpgrade(upgradeId, wave)` | `POST /api/waves/select-upgrade` with `auto_convert` → returns the authoritative wallet | Pays locally with `payFragments`, returns the new wallet |
| `convertFragments(from, to, amount)` | `POST /api/waves/convert-fragments` → returns the authoritative wallet | Converts locally with `FragmentBudget.convertFragments` |
| `rerollUpgrades(wave)` | `POST /api/waves/reroll` (the server charges the fixed `REROLL_PRICE`, the client sends no cost) → returns new offered upgrades + wallet | Spends `REROLL_PRICE` locally, generates 3 new random upgrades |
| `getPendingOfferIds()` | Same in both: the unbought ids from the cached offer, or `[]` once the wave is underway. Bundle rolls exclude them so loot can't hand out an upgrade the shop is about to sell — see [UPGRADE_BUNDLE.md](UPGRADE_BUNDLE.md) | |

The offline roll draws from `getAllUpgrades()` filtered by `!curse`, `upgradeType !== 'visual_effect'`, `!starting`, and `UpgradeSystem.canApply()` — mirroring the backend's `_roll_upgrades`. `starting: true` upgrades are granted at run start and never sold (see [ABILITY_SYSTEM.md](ABILITY_SYSTEM.md#starting-true--permanent-never-offered-abilities)).

### Fragments, plans and the shop toggle

| Member | Description |
|--------|-------------|
| `autoConvert` | The shop's auto-convert checkbox. Off by default and lasts the session. When on, a purchase may convert other tiers to cover the price; `selectUpgrade` sends it to the server as `auto_convert`, and offline `payFragments` uses it directly |
| `getWavePlan(wave)` | The server's plan for that wave (`spawns`, `bosses`, `bonus`; each entry has its enemy `type` and `fragments`), or `null` offline. `WaveManager` spawns from it |
| `recordPlannedKill(planIndex)` | Records that a planned enemy paid out, by its index in `spawns + bosses`. Sent as `planned_kills`; the server pays exactly those from its own copy of the plan. Ignored after death |
| `recordFragmentsEarned(counts)` / `getFragmentsEarned()` | The wave's running fragment total, for the popups and the wave summary |
| `takePendingBuffs()` | Between-waves bundle buffs the save already holds, from the last start response. Returns them and empties the list, so a reload restores them once |
| `getOfferPrice(upgrade)` | The price of an offered card, with its roll discount (a `FragmentPrice`: one tier and an amount) |

### Telemetry collected per wave

| Field | Description |
|-------|-------------|
| `frameSamples` | Player position/velocity/health sampled every 30 frames (up to 200 samples, sub-sampled if over limit) |
| `enemyDeaths` | Type, position, and frame of each enemy kill |
| `totalKills` | Kill count for the wave |
| `totalDamage` | Total damage dealt to enemies |
| `damageTaken` | Total damage the player received |
| `plannedKills` | Indices into the server's wave plan for the enemies that paid out. A death submission still pays these, but never the wave bonus |

Recording is blocked after player death to prevent dead-state data from inflating or corrupting validation.

---

## LocalSaveManager

**File:** `LocalSaveManager.ts`

Pure functions for the sandbox copy-paste save system. Requires no backend.

| Function | Description |
|----------|-------------|
| `exportLocalSave()` | Builds a `FullGameSave` from current `SaveManager` and `GameManager` state, serializes it to a JSON string. |
| `importLocalSave(raw)` | Parses and validates a JSON string. Returns `null` on parse errors or missing required fields. |
| `applyLocalSave(save)` | Calls `GameManager.reset()` then `SaveManager.restoreGameState(save)` to apply the loaded data to the running game. |
| `summarizeLocalSave()` | Returns a short human-readable summary: `"Wave N • M upgrades • F fragments"`, where F is the total number of fragments across tiers. |

These functions use the same `FullGameSave` shape as the backend save so that `SaveManager.restoreGameState()` works without modification for both online and offline loads.
