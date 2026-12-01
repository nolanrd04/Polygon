# Components

React overlay components that render on top of the Phaser canvas. They receive data from `GamePage` via props and interact with the game through `EventBus` or direct `GameManager` calls.

All components live in `frontend/src/components/`.

---

## GameHUD

**File:** `GameHUD.tsx`

Always-visible heads-up display. Shows:
- **Health bar** – filled rectangle scaled to `health / maxHealth`, color shifts red as health drops.
- **Wave counter** – current wave number.
- **Fragments** – the wallet, one `FragmentIcon` and count per tier (stacked in a column on tall phones). A bonus popup shows the wave bonus when `wave-complete` fires.
- **Kill count** – total enemies killed this session.

Props: `health`, `maxHealth`, `fragments`, `kills`, `wave`.

Also exports **`hudBlockBottom()`** — the bottom edge of this HUD in CSS pixels, the taller of the health block (left) and the wave/fragments block (right), halved on mobile where both are `scale(0.5)`. The mobile ability pads hang off the joysticks and grow upward, so they need to know where this ends. The unscaled block heights are constants at the top of the file, beside the markup they describe.

---

## PerfOverlay

**File:** `PerfOverlay.tsx`

On-screen performance readout, parked top-right under the wave block. Three modes: `off`, `basic` (Settings › Show FPS), `full` (Show Diagnostics, or `?perf=1`). Separate from `DevTools` because it has to stay legible *while* playing, and that panel covers the screen on mobile. See [LIGHTING.md](LIGHTING.md) for what the timings mean.

Also exports **`perfOverlayBottom()`** — its bottom edge in CSS pixels, or `0` when it is not rendered. Height depends on the mode (row and divider counts are constants beside the JSX). The mobile ability pads use it the same way they use `hudBlockBottom()`: this readout sits exactly where the upper-right pads want to go.

---

## AbilityDisplay

**File:** `AbilityDisplay.tsx`

The player's owned on-demand abilities (shield, dash, heal, …). Fully data-driven — it knows no ability by name. Two presentations:

- **Desktop** — a passive card per ability, stacked top-left. Key chip, name, progress bar or charge pips, count.
- **Mobile** — **these are the ability buttons.** One square 65px pad per ability, positioned by `abilityPadPosition()` (see **TouchLayout** in [CORE.md](CORE.md)) so it lands exactly where the old on-canvas ability button sat, above the joysticks. Tapping emits `activate-ability`; `MainScene` turns that into `AbilitySystem.activate(id)`.

The mobile pad carries the same state the desktop card does, minus the key chip — keyboard-only information, and in 65px the room is better spent on the name. Cooldown reads twice over: a scrim wiping down the pad, and the progress bar under the label. A pad with no charge ready is `disabled` and dimmed, so a dead tap looks dead rather than merely failing silently.

There used to be a separate on-canvas button stack drawn alongside these cards, duplicating every field and forcing the two to be laid out around each other. See [TOUCH_CONTROL_MANAGER.md](TOUCH_CONTROL_MANAGER.md).

The container is `pointer-events-none` so bare space still passes touches through to the canvas — the joysticks read raw DOM events on it — and each pad re-enables pointer events for itself.

On mobile the pads must stay clear of the top HUD, which they would otherwise climb into on a short screen. The ceiling is the max of `hudBlockBottom()` (exported by `GameHUD` — health block on the left, wave/points on the right) and `perfOverlayBottom()` (exported by `PerfOverlay`, 0 when the FPS readout is off), plus clearance. Each component reports its own extent so no file has to guess at another's Tailwind. What the stack then does with that ceiling — compress, slide, clamp — is in **TouchLayout** in [CORE.md](CORE.md). The ceiling is captured once per mount, since the FPS readout does not appear or disappear mid-run.

**Props:** `{ slots: AbilitySlotState[], bindingCount: number }`. `GamePage` polls `request-ability-state` every 100 ms and stores the `ability-state-update` payload, which `MainScene` fills from `AbilitySystem.getSlots()` (owned abilities only, in `slot` order) plus `getBindings().length`. `bindingCount` covers every registered ability, owned or not — the pads sit in fixed slots, so the layout depends on the full count rather than on what is owned yet.

Each `AbilitySlotState` carries `{ id, label, keyLabel, theme, ready, max, progress, recharges, index }`:

- `recharges: true` (dash, heal) → progress bar plus an `x{n}` ready count.
- `recharges: false` (shield) → one pip per remaining charge.
- `theme` indexes a local `THEMES` table (`cyan`, `blue`, `rose`, `green`, …) supplying border/chip/text/bar/pip classes. A *recharging* ability sitting at full charges switches to the `green` theme regardless of its declared theme.
- `index` is the position among **all** registered bindings, not among the owned ones — it is what pins each mobile pad to a fixed slot for the run.

> **Tailwind:** the class strings in `THEMES` are spelled out literally rather than interpolated. Tailwind only keeps classes it can see in source, so building them from the theme name would silently drop the styles at build time. Adding a theme means adding a full literal entry.

The component renders nothing while `slots` is empty, so abilities appear only once owned. See [ABILITY_SYSTEM.md](ABILITY_SYSTEM.md).

Also exports `useViewport()` (viewport size, updated on resize/orientation change), used by `BuffBar` too.

---

## BuffBar

**File:** `BuffBar.tsx`

The player's active buffs as a row of chips at bottom center, with as many as fit and the rest collapsed into `+N`. Tapping pauses the game and opens `ViewBuffs`. Desktop chips have a hover tooltip. Also exports `sortBuffs`, `BuffChip` and `hexColor` for `ViewBuffs`.

**Props:** `{ buffs: BuffSlotState[], onOpen: () => void }`. `GamePage` polls `request-buff-state` alongside the ability poll. Layout, ordering and data flow: **HUD** in [BUFFS.md](BUFFS.md).

---

## ViewBuffs

**File:** `ViewBuffs.tsx`

Read-only panel of every active player buff, split into debuffs and buffs: icon chip, name, rarity, description, current stat values (per-application overrides included) and time left. Opened from `PauseMenu`. Props: `{ buffs, onBack }`.

---

## GameIcon

**File:** `GameIcon.tsx`

Draws an `IconID` (`data/ID.ts`) from its `ICONS` map, falling back to `fallback` when `icon` is unset. Used by upgrade cards, `ViewUpgrades`, `BuffBar`, `ViewBuffs` and the DevTools buff/upgrade lists. Defs store the `IconID` rather than a component so they stay JSON-serializable. The current icons are `react-icons/gi` placeholders (CC BY 3.0).

---

## UpgradeModal

**File:** `UpgradeModal.tsx`

The shop, opened on demand during the [intermission](WAVE_MANAGER.md#intermission) (desktop: `IntermissionBar` or Tab; mobile: the pause menu). Fetches the offered upgrades for the current wave from `WaveValidationService.getOfferedUpgrades()`, displays three cards, and lets the player purchase one.

- Four tabs: **Roll** (the three cards), **Convert**, and two "coming soon" placeholders. Every tab sits in the same bordered box (`SHOP_PANEL_CLASS`); **Close** and **Start Wave** stay outside it.
- Each card shows the upgrade name, description, rarity badge and its price as a `FragmentIcon` and amount (a rolled discount shows the lowered price). Cards the wallet can't cover are grayed out. With auto-convert on, "can cover" includes converting other tiers.
- **Reroll** costs a fixed `REROLL_PRICE` (50 commons) and calls `waveValidation.rerollUpgrades()`; it's disabled when the wallet can't pay it.
- The **Auto-convert fragments** checkbox sets `waveValidation.autoConvert` (off by default, lasts the session). Off, a card is only affordable in its own tier; if converting would cover it, the card says so.
- **Close** (`onClose`) returns to the field without starting the wave.
- **Start Wave** (`onStartWave`) starts the next wave.
- Includes a **View Upgrades** button to open `ViewUpgrades`.

### Convert tab (`ConvertPanel`)

Pick a source and a target tier (`TierPicker`; picking the other side's tier swaps them), then type the amount to get. The `-1`, `+1`, `-10` and `+10` buttons and `MAX` snap the amount to a valid batch (converting down yields whole batches, converting up any amount), and the "Get" line shows the result. Typing doesn't snap and nothing clamps on blur: an invalid amount stays as typed, the "Get" line turns red and **Convert** stays disabled. The conversion goes through `waveValidation.convertFragments`, so online the server works out the cost and returns the wallet.

The shop can be closed and reopened within one intermission, and it remounts each time. So purchased cards are seeded from the cached offer's `purchased` flags on load, not kept in component state alone. `WaveValidation.selectUpgrade` marks the entry bought in both online and offline mode (`markOfferPurchased`).

Props: `onStartWave`, `onClose`, `fragments`, `selectedAttack`.

---

## FragmentIcon

**File:** `FragmentIcon.tsx`

`FragmentIcon` draws one tier as a hollow polygon outline in the tier's colour: common is a triangle, uncommon a square, rare a pentagon, epic a hexagon, legendary a septagon (`fragmentPolygon` in `FragmentBudget.ts`). `FragmentRow` draws all five tiers with their counts, always all five so the layout doesn't jump as counts appear (`vertical` stacks them for tall phones). Used by the HUD, the shop, the wave-complete screen and the upgrade prices.

---

## IntermissionBar

**File:** `IntermissionBar.tsx`

Desktop only (`GamePage` doesn't mount it on mobile). Shown at the bottom centre, above the buff bar, during the intermission while the wave-complete screen is closed: "Wave N ready", a **Shop** button (Tab) and a **Start Wave** button (Enter). It stays mounted while the shop is open but renders nothing, so Tab also closes the shop. The keys are ignored while paused or while typing in an input. The buttons cancel `mousedown` so they never take focus. A focused button would be clicked by Space, the dash key.

Props: `wave`, `shopOpen`, `onToggleShop`, `onStartWave`.

---

## WaveComplete

**File:** `WaveComplete.tsx`

Splash screen shown briefly when a wave ends. Displays the wave number and the fragments the wave bonus paid (`FragmentRow`). **Continue** closes it and leaves the player on the field in the intermission; the shop is opened separately.

Props: `wave`, `bonus`, `onContinue`.

---

## PauseMenu

**File:** `PauseMenu.tsx`

Overlay shown when the game is paused (ESC key or mobile pause button). Provides:
- **Resume** – calls `GameManager.resume()`.
- **Shop** – only during the intermission while the shop is closed (`onOpenShop` set). Resumes and opens the shop. This is the mobile way into the shop.
- **Quit** – calls `SaveManager.saveOnQuit()` then navigates to `MainMenu`.
- **Settings** shortcut.
- **View Upgrades** / **View Buffs** – open `ViewUpgrades` / `ViewBuffs` in place of the menu.

Props: `onResume`, `onQuit`, `onOpenShop?`, `buffs: BuffSlotState[]`, `initialView?: 'buffs'` (set when the `BuffBar` is tapped, so the menu opens on `ViewBuffs`; BACK returns to the menu).

---

## SaveGameModal

**File:** `SaveGameModal.tsx`

Sandbox/offline save export modal. Calls `exportLocalSave()` from `LocalSaveManager` to serialize the current game state to a JSON string, then displays it in a text area for the player to copy. Shows a short summary line (`summarizeLocalSave()`) in the header.

---

## LoadGameModal

**File:** `LoadGameModal.tsx`

Sandbox/offline save import modal. Accepts a pasted JSON string, validates it with `importLocalSave()`, then calls `applyLocalSave()` to restore the game state in memory. Sets `sessionStorage.loadLocalSave = 'true'` and navigates to `/game`.

---

## DevTools

**File:** `DevTools.tsx`

Developer console, toggled by a hidden button. Provides:
- Toggle collision box visualization (emits `toggle-collision-boxes`).
- Spawn specific enemy types (emits `dev-spawn-enemy`).
- Apply any upgrade by ID for free (emits `dev-apply-upgrade`).
- Remove / decrement upgrades (emits `dev-remove-upgrade`).
- Jump to a specific wave (emits `set-wave`).

Props: `onToggleCollisionBoxes`, `showCollisionBoxes`.

**Mobile:** the panel used to `return null` on mobile outright, which made the touch ability buttons untestable without granting abilities the slow way. It now renders there too, repacked: the launcher sits **bottom-centre**, in the gap between the two joysticks (bottom-right, the desktop spot, is directly under the aim stick), and the open panel goes full-bleed since its 420px fixed width is wider than a phone viewport. Both branches key off `IS_MOBILE` — see [CORE.md](CORE.md) for the `?mobile=1` override.

Because `AbilitySystem` binds from the upgrade *registry* rather than from what the player owns, `TouchControlManager` already built a button for every ability at scene create and just toggles visibility. So an ability applied from this panel mid-run surfaces its touch button immediately, with no rebind.

---

## ViewUpgrades

**File:** `ViewUpgrades.tsx`

Read-only panel listing all upgrades the player currently has applied. Displays the upgrade icon, name, description, rarity, and stack count. Opened from within `UpgradeModal`.
