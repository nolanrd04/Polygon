# Backend Connection

This document covers how the frontend communicates with the backend: the Axios configuration, authentication, and every API endpoint the game calls.

---

## Axios instance

**File:** `frontend/src/config/axios.ts`

All HTTP requests go through a single shared Axios instance exported as the default from this file. It has two interceptors:

**Request interceptor** — reads `localStorage.getItem('token')` and, if present, sets `Authorization: Bearer <token>` on every outgoing request. No manual token management is required at call sites.

**Response interceptor** — on a 401 response, clears the token from `localStorage` and redirects to `/login` via `window.location.href`. Auth endpoints (`/auth/login`, `/auth/register`) are exempted from this redirect so they can handle their own error display.

The instance also exposes `isAxiosError` from the Axios base so callers can type-narrow errors without importing from Axios directly.

---

## Where `/api` requests go

Call sites always use paths starting with `/api/...`. Where they end up depends on the Axios `baseURL`, which is `VITE_API_URL` if set at build time:

| Running as | `VITE_API_URL` | Requests go to |
|------------|----------------|----------------|
| `npm run dev` (localhost:3000) | unset | `localhost:3000/api/...`, forwarded by the Vite dev proxy (`vite.config.ts` → `server.proxy`) |
| Deployed on Vercel | the Render URL (set in Vercel project settings) | the backend directly, cross-origin |

In production the browser talks to the backend directly, so the backend's `CORS_ORIGINS` must list the Vercel domain exactly (`https://...`, no trailing slash). Preview deployments have their own domains and are blocked unless added. `vercel.json` has no `/api` rewrite on purpose; its only rewrite is the SPA fallback to `index.html`, so routes like `/login` survive a refresh.

`VITE_*` values are inlined into the bundle when Vite builds, so changing `VITE_API_URL` in Vercel only takes effect after a redeploy. See `backend/documentation/DEPLOYMENT.md` for the full hosting setup.

**Switching the local dev backend.** The Vite proxy target is `API_TARGET` if set, otherwise `http://127.0.0.1:8000`. It's read with `loadEnv`, so it can come from `frontend/.env` (gitignored, template in `frontend/.env.example`) or from the shell, which takes priority:

```bash
npm run dev                                          # local backend
API_TARGET=https://<render-url> npm run dev          # cloud backend (production database!)
```

`API_TARGET` has no `VITE_` prefix, so it stays in the dev server and is never embedded in the browser bundle. `VITE_API_URL` is public on purpose (the browser needs the address). Never put secrets or database URLs in `VITE_*` variables.

---

## Authentication

Tokens are stored in `localStorage` under the key `token`. They are set by the auth pages after a successful login or registration response. The Axios interceptor picks them up automatically — no context or prop drilling required.

A missing token is treated as offline/sandbox mode throughout the game (see [OFFLINE_MODE.md](OFFLINE_MODE.md)).

---

## API endpoints

### Wave lifecycle

| Endpoint | Method | Caller | Purpose |
|----------|--------|--------|---------|
| `/api/waves/start` | POST | `WaveValidationService.startWave()` | Begin a wave — returns a short-lived token, the upgrade pool, the server's wave plan, the wallet and any saved between-waves buffs |
| `/api/waves/complete` | POST | `WaveValidationService.completeWave()` | Submit telemetry for validation — requires the wave token. Saves the wave and returns the authoritative wallet |
| `/api/waves/select-upgrade` | POST | `WaveValidationService.selectUpgrade()` | Purchase an upgrade — backend prices it from the saved offer, pays it (auto-converting if asked) and returns the new wallet |
| `/api/waves/convert-fragments` | POST | `WaveValidationService.convertFragments()` | Convert between tiers — returns the new wallet |
| `/api/waves/reroll` | POST | `WaveValidationService.rerollUpgrades()` | Reroll the upgrade pool — backend charges the fixed reroll price and returns a fresh pool + new wallet |
| `/api/waves/bundle-pickup` | POST | `WaveValidationService.collectBundle()` | Roll and grant an upgrade bundle (see [ONLINE_MODE.md](ONLINE_MODE.md#post-apiwavesbundle-pickup)) |

#### `/api/waves/start` request body
```json
{
  "wave_number": 5,
  "seed": 1234567890
}
```

#### `/api/waves/start` response
```json
{
  "token": "<jwt-wave-token>",
  "offered_upgrades": [...],
  "expires_in": 600,
  "wave_plan": { "wave": 5, "spawns": [{ "type": "square", "fragments": { "common": 2 } }], "bosses": [], "bonus": { "common": 6 } },
  "fragments": { "common": 900, "uncommon": 80, "rare": 6, "epic": 0, "legendary": 0 },
  "pending_buffs": []
}
```

The `token` field is stored in `WaveValidationService.waveToken` and must be included in the matching `completeWave` call. A wave number that doesn't match a live save's current wave is rejected.

#### `/api/waves/complete` request body
```json
{
  "token": "<wave-token>",
  "wave": 5,
  "kills": 42,
  "total_damage": 18500,
  "current_health": 80,
  "damage_taken": 20,
  "frame_samples": [...],
  "enemy_deaths": [...],
  "upgrades_used": ["bullet_damage_1", "bullet_speed_1"],
  "planned_kills": [0, 1, 3],
  "is_death": false
}
```

The body shown is abbreviated; the full field list is in [ONLINE_MODE.md](ONLINE_MODE.md#wave-completion--post-apiwavescomplete). The server pays the `planned_kills` from its own wave plan, plus the wave bonus unless `is_death`.

`frame_samples` are sub-sampled (every other entry kept) if the array exceeds 200 entries to cap payload size. Each sample has `{ frame, timestamp, player: { x, y, vx, vy, health } }`.

`enemy_deaths` are `{ type, x, y, frame }` objects recorded whenever `WaveValidationService.recordEnemyDeath()` is called by `CollisionManager`.

---

### Save CRUD

All save endpoints require `Authorization: Bearer <token>`.

| Endpoint | Method | Caller | Purpose |
|----------|--------|--------|---------|
| `/api/saves/full` | GET | `SaveManager.loadFullGame()` | Load the complete save; returns `null`-equivalent if no save or `can_continue = false` |
| `/api/saves/validate-load` | GET | `SaveManager.hasSavedGame()` | Lightweight check for save existence and continuability |
| `/api/saves/` | DELETE | `MainMenu` (new game flow) | Wipe the existing save before starting fresh |

The client doesn't write saves through these endpoints. The server saves each action itself, through the wave endpoints above (see [ONLINE_MODE.md](ONLINE_MODE.md#save-system)).

#### `/api/saves/full` response shape (backend snake_case)
```json
{
  "can_continue": true,
  "last_saved_at": 1714000000000,
  "game_stats": { "current_wave": 5, "current_kills": 42, "seed": ..., "time_survived": 180 },
  "fragments": { "common": 900, "uncommon": 80, "rare": 6, "epic": 0, "legendary": 0 },
  "upgrades": { "purchase_history": [...] },
  "player_state": { "current_health": 80, "current_max_health": 100, ... },
  "death_state": null
}
```

`SaveManager.loadFullGame()` transforms this into the camelCase `FullGameSave` shape used internally. If `can_continue` is `false`, `loadFullGame()` returns `null` and the main menu shows the game-over state.

---

## Auth endpoints

Authentication is handled by the React auth pages, not the game itself. The backend routes are:

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/auth/login` | POST | Returns a Bearer token on success |
| `/auth/register` | POST | Creates account and returns a Bearer token |

These endpoints are exempted from the 401-redirect logic in the Axios response interceptor.
