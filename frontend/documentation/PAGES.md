# Pages

Pages live in `frontend/src/pages/` and are standard React components registered as routes in the app router. Each page is a full-screen view.

---

## MainMenu

**File:** `MainMenu.tsx`

The entry point for authenticated and unauthenticated users alike. On mount it checks `localStorage` for a JWT token; if one is present it calls `GET /api/saves/full` to determine save state.

**Displayed states:**

| Condition | What the user sees |
|-----------|--------------------|
| Logged in, active save | `CONTINUE GAME` button (shows current wave) + `NEW GAME` |
| Logged in, save is game-over | Run-ended stats panel (wave, "Final Fragments" per tier, kills) + `NEW GAME`. A death recorded before fragments only has points, which show as commons |
| Logged in, no save | `PLAY` button |
| Not logged in | `PLAY OFFLINE`, `LOAD FROM SAVE`, `LOGIN` buttons |

**Key behaviors:**
- `NEW GAME` calls `DELETE /api/saves/` to wipe the existing backend save before navigating to `AttackSelectPage`.
- `CONTINUE GAME` sets `sessionStorage.loadSavedGame = 'true'` then navigates to `/game`. `GamePage` reads this flag and calls `SaveManager.loadFullGame()`. `GamePage` also sets the same flag on each `wave-start` while an online run is alive, so refreshing the page reloads the run instead of starting a new one (a refresh after dying returns to the menu). Health comes back as last saved: the last completed wave's, adjusted by any max-health upgrade bought since.
- `PLAY OFFLINE` sets `sessionStorage.playOffline = 'true'` and `sessionStorage.selectedAttack = 'bullet'` then navigates directly to `/game`, bypassing attack selection.
- `LOAD FROM SAVE` opens a `LoadGameModal` for the copy-paste sandbox save flow.

---

## AttackSelectPage

**File:** `AttackSelectPage.tsx`

Lets the player choose their starting weapon before a new game. Displays all five attack types as selectable cards. Each card shows an icon, name, and description.

**Attack types:** `bullet`, `laser`, `zapper`, `flamer`, `spinner`.

Currently `bullet` and `laser` are implemented and selectable (`implementedAttacks`); the rest display "COMING SOON" and are disabled.

On confirm, stores `sessionStorage.selectedAttack = <type>` and navigates to `/game`. `MainScene` reads this value when spawning the `Player`.

---

## GamePage

**File:** `GamePage.tsx`

The container for the running game session. Manages:

- **Phaser lifecycle** – instantiates `new Game(gameConfig)` inside a `<div>` ref on mount; destroys it on unmount.
- **Save/load flow** – reads `sessionStorage` flags (`loadSavedGame`, `loadLocalSave`, `playOffline`) to restore state before the Phaser game starts.
- **React overlays** – renders `GameHUD`, `AbilityDisplay`, `PauseMenu`, `WaveComplete`, `IntermissionBar` (desktop), `UpgradeModal`, and `DevTools` on top of the canvas.
- **EventBus bridge** – subscribes to all game events (`wave-start`, `wave-complete`, `intermission-start`, `request-start-wave`, `show-upgrades`, `player-stats-update`, `game-pause`, `game-resume`, `player-death`) and updates React state accordingly.
- **Intermission** – `intermission` state is set on `intermission-start` / `wave-complete` and cleared by `handleStartWave`, the one start path for every control (it returns early if a wave is already active). The shop opens only on request: `handleToggleShop` (desktop bar / Tab), `handleOpenShopFromPause` (pause menu), and `handleCloseShop`. See [WAVE_MANAGER.md](WAVE_MANAGER.md#intermission).
- **Save on death** – listens for `player-death` and calls `SaveManager.saveOnDeath()` exactly once per session (guarded by a ref).
- **Save on quit** – calls `SaveManager.saveOnQuit()` on component unmount and on the `beforeunload` DOM event.
- **ESC key** – handled at the DOM level (not Phaser level) so that pause/resume works even while the Phaser scene itself is paused- **Ability polling** – emits `request-ability-state` every 100 ms and stores the `ability-state-update` payload (`{ slots, bindingCount }`, from `AbilitySystem.getSlots()` and `getBindings().length`) in `abilitySlots` / `abilityBindingCount` state, which it hands straight to `AbilityDisplay`. `bindingCount` is every registered ability, owned or not: on mobile the pads sit in fixed slots, so their layout depends on the full count. Both events are typed members of `GameEvents`; the page knows no ability by name.

---

## LoginPage

**File:** `LoginPage.tsx`

Standard username + password form. Posts credentials to the backend auth endpoint, stores the returned JWT in `localStorage.token`, then redirects to `MainMenu`.

---

## RegisterPage

**File:** `RegisterPage.tsx`

Registration form with username, password, and confirm-password fields. Performs real-time username availability checks against the backend. On success, redirects to `LoginPage`.

---

## SettingsPage

**File:** `SettingsPage.tsx`

A wrapper around `SettingsPanel.tsx`, which `PauseMenu` renders too, so the same settings are reachable mid-run. Settings persist to `localStorage.gameSettings`; defaults and the typed getters (`SETTINGS`) live in `game/core/SettingsStorage.ts`. The panel exposes:
- Music volume, SFX volume and brightness sliders (brightness applies on the next scene start)
- Show FPS (`showFPS`), with Show Diagnostics (`showDiagnostics`) nested under it
- Auto Fire (`autoFire`, off by default): fires without input during a wave, never in the [intermission](WAVE_MANAGER.md#intermission). Manual shooting works either way
- Show enemy health bars (`showEnemyHealthBar`) and numbers (`showEnemyHealthNumber`)
- Keybinds (`KeybindSettings.tsx`)

`GameConfig.DEV_SETTINGS` and `SETTINGS` read from this same `localStorage` key through getters. `autoFire` is read every logic step, so toggling it from the pause menu applies as soon as the game resumes.
