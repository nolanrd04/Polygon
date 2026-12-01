# Backend Syncing Guide

This document outlines the process for synchronizing backend data when frontend game data is updated. It serves as a reference for future syncs and helps prevent data mismatches between frontend and backend.

---

## Table of Contents

1. [Overview](#overview)
2. [When to Sync](#when-to-sync)
3. [What to Monitor](#what-to-monitor)
4. [Sync Process](#sync-process)
5. [File-by-File Mapping](#file-by-file-mapping)
6. [Validation Checklist](#validation-checklist)
7. [Testing](#testing)
8. [Common Pitfalls](#common-pitfalls)

---

## Overview

The Polygon game has two layers of data:

- **Frontend** (`frontend/src/game/data/` and entity files): Defines all upgrades, enemies, difficulties, and game mechanics
- **Backend** (`backend/app/core/`): Validates wave completion, enforces anti-cheat, and persists save state

Data consistency is critical. If the frontend changes an upgrade's damage value but the backend isn't updated, the anti-cheat validation will reject valid waves or accept cheated waves.

---

## When to Sync

Sync the backend whenever **any of these files change**:

| File | Why Sync? | Frequency |
|------|-----------|-----------|
| `frontend/src/game/upgrades/**/*.ts` | Upgrade logic, values, validation | ⚠️ Often (balancing, new mechanics) |
| `backend/app/core/upgrades/**/*.py` | Backend upgrade implementations | ⚠️ Often (when syncing with frontend) |
| `frontend/src/game/entities/enemies/*.ts` | Enemy health, damage, spawn rules | ⚠️ Often (balancing) |
| `frontend/src/game/systems/difficulty/Normal.ts` | Wave scaling, rarity weights, spawn timing | ⚠️ Often (difficulty changes) |
| `frontend/src/game/systems/MainScene.ts` | Curse roll probability, upgrade mechanics | ⚠️ Often (game loop changes) |
| `frontend/src/game/data/attackTypes.ts` | Attack type definitions | ℹ️ Rarely (system change) |

**Pro tip:** Use `sync-check.sh` to verify frontend and backend upgrades are in sync:
```bash
./sync-check.sh
```

The script does **value-parity**: it parses every frontend `UpgradeDef` and diffs it field-by-field against the live `backend/app/core/data/upgrades.json` (see `scripts/upgrade_defs_sync.py`) — not just filename presence.

---

## What to Monitor

### A. Upgrade System

**Track:** ID, type, name, description, rarity, cost, and implementation logic.

**Frontend:** `frontend/src/game/upgrades/<category>/<upgrade_id>.ts` — each file exports a
JSON-serializable `UpgradeDef` (the sync-relevant half) plus a behavior class:
```typescript
export const Damage2Def: UpgradeDef = {
  id: 'damage_2',
  name: 'Devastation',
  description: '+0.8% damage.',
  rarity: RarityID.Uncommon,
  upgradeType: UpgradeTypeID.StatModifier,
  cost: 6,
  targetClass: UpgradeTargetID.Attack,
  fieldInTargetClass: UpgradeStatID.Damage,
  value: 0.008,
  isMultiplier: true,
  stackable: true,
  maxStacks: 99999,
}

export class Damage2 extends Upgrade {}
```

The def half maps 1:1 onto the live backend catalog entry in
`backend/app/core/data/upgrades.json` — that JSON is what the backend actually
serves and validates against today, and it is **code-generated from these
defs** (`python3 scripts/upgrade_defs_sync.py --write`). Never hand-edit it;
edit the frontend def and regenerate. UI-only fields (`UI_ONLY_FIELDS` in the
script, currently `icon`) are left out.

**Backend (live path):** `backend/app/core/upgrade_data.py` + `backend/app/core/data/upgrades.json`

The old Python class registry under `backend/app/core/upgrades/` (stub
appliers, always-true `can_apply`) was unwired dead code and has been deleted
as part of the backend port.

**What to update when syncing:**
- Numeric values (damage multiplier, healing percent, damage reduction, etc.)
- Name, description (affects UI display)
- Rarity (affects wave rolling probabilities)
- Cost (price in fragments of the upgrade's own rarity)
- Type (stat_modifier, effect, ability, variant, visual_effect)
- Stacking/dependency/incompatibility rules (`maxStacks`, `dependentOn`, `incompatibleWith`, `replaces`)
- Add/remove entries when new upgrades ship or old ones are deleted

**Sync checklist:**
- ✅ Upgrade ID matches frontend def and backend `upgrades.json`
- ✅ Name and description are identical
- ✅ Rarity, type, and cost match
- ✅ Stacking/dependency/incompatibility rules match (`incompatibleWith` on the
  two bullet variants was a known divergence — fixed by the backend port; both
  now declare it)
- ✅ `sync-check.sh` passes with no mismatches

---

### B. Enemy Data

**Track:** Health, damage, spawn eligibility, visual properties.

```typescript
// Example: If frontend increases octagon health
SetDefaults(): void {
  this.health = 1500  // ← Changed from 1200
  this.color = 0xff8b1f
}
```

**Backend file:** `backend/app/core/enemy_data.py`

**What to update:**
- Base health in `ENEMY_BASE_HEALTH`
- Base damage in `ENEMY_BASE_DAMAGE` (used for validation context)
- Minimum wave eligibility in `ENEMY_MIN_WAVE` (if a new enemy is added or an existing one's wave threshold changes)
- Comments/documentation for major behavioral changes

**Note:** Enemy AI behavior (movement, attacks, special abilities) is client-side only and does NOT require backend updates. Examples: Pentagon teleport, Hexagon shield mechanics.

---

### C. Difficulty & Wave Scaling

**Track:** Rarity weight distributions, spawn counts, wave multipliers.

```typescript
// Example: If rarity weights change per wave
RARITY_WEIGHTS_BY_WAVE = {
  1: {"common": 0.50, "uncommon": 0.35, "rare": 0.15, ...}  // ← Updated
}
```

**Backend file:** `backend/app/core/upgrade_data.py` → `RARITY_WEIGHTS_BY_WAVE`

**What to update:**
- Per-wave rarity weight distributions (must sum to 1.0 per row)
- Fallback weights for waves beyond 30
- Enemy spawn rules (if moved from one file to another)

---

### D. Game Mechanics

**Track:** Curse probability, effect triggers, validation logic.

```typescript
// Example: If the bundle slot split changes
// 25% curse / 15% buff / 60% upgrade per extra bundle item
```

The bundle roll exists twice: `MainScene.ts` (offline) and `WaveService.collect_upgrade_bundle` / `_pick_bundle_buff` (online). Change both.

**Backend file:** Varies — mostly informational. Anti-cheat validation (`backend/app/services/wave_service.py`) may need updates if:
- Upgrade calculation changes (e.g., modifier formula)
- New effect types are added
- Curse handling changes

**What to update:** Comments and documentation in anti-cheat logic to reflect new rules.

---

## Sync Process

### Step 1: Identify Changes

```bash
# Find what changed since last sync
git log --oneline -20 -- frontend/src/game/upgrades/ frontend/src/game/entities/enemies/ frontend/src/game/systems/

# Show diffs for specific files
git diff <last-sync-commit> HEAD -- frontend/src/game/upgrades/stat_modifiers/dash_speed_1.ts
git diff <last-sync-commit> HEAD -- frontend/src/game/entities/enemies/Octogon.ts
git diff <last-sync-commit> HEAD -- frontend/src/game/systems/difficulty/Normal.ts
```

### Step 2: Create Sync Work List

Generate a detailed list of all changes (see `BACKEND_SYNC_WORK.md` for example format):

- Upgrades changed (with old/new values)
- Upgrades added (with complete definition)
- Upgrades removed (with reason)
- Enemies changed (stats, colors, behavior)
- Difficulty changes (weights, spawn rules)

### Step 3: Update Backend Files

Open the relevant backend file and apply changes:

**Most common:** `backend/app/core/upgrade_data.py`

```python
# UPDATE: Existing upgrade
"damage_2": {
  ...
  "value": 0.008,  # ← Change this
  ...
}

# ADD: New upgrade
"new_curse": {
  "id": "new_curse",
  "name": "New Curse",
  "description": "...",
  "rarity": "rare",
  "type": "stat_modifier",
  "target": "attack",
  "stat": "damage",
  "value": -0.01,
  "isMultiplier": True,
  "stackable": True,
  "maxStacks": 99999,
  "cost": 0,
  "curse": True  # ← Mark curses
},

# REMOVE: Old upgrade
# "removed_upgrade": {...},  # ← Comment out or delete
```

### Step 4: Validate Structure

Ensure all backend changes match frontend definitions:

- IDs are identical (case-sensitive)
- Types match (stat_modifier, effect, variant, ability, visual_effect)
- Targets match (attack, bullet, player, laser, etc.)
- Rarity values are valid (common, uncommon, rare, epic, legendary)
- Effect IDs reference effects the frontend actually implements (either an
  upgrade-class hook or a polled `UpgradeEffectSystem` counter like `shield`)
- Dependencies resolve to valid upgrade IDs

**Script to help validate:**

```bash
# Effect IDs the backend catalog references
grep -o '"effect": "[^"]*"' backend/app/core/data/upgrades.json | sort -u
# Effect IDs the frontend defs declare
grep -rho 'effect: "[^"]*"' frontend/src/game/upgrades | sort -u
```

### Step 5: Run Backend Tests (if available)

```bash
# Start MongoDB
docker-compose up -d

# Install dependencies
pip install -r backend/requirements.txt

# Run any upgrade validation tests
python -m pytest backend/tests/ -k upgrade -v  # (if tests exist)

# Or manually test:
python -c "from app.core.upgrade_data import UPGRADES; print(f'Total upgrades: {len(UPGRADES)}')"
```

### Step 6: Test Frontend ↔ Backend Communication

Start a game and verify:

1. **Wave Start:** Client receives expected upgrade pool for the wave (with new upgrades)
2. **Upgrade Selection:** Client can select new upgrades without 422 (validation) errors
3. **Wave Complete:** Anti-cheat accepts new upgrade IDs in `upgrades_used` array
4. **Stat Application:** New upgrade values affect gameplay (test damage, health, etc.)

### Step 7: Commit and Deploy

```bash
# Commit backend changes
git add backend/app/core/upgrade_data.py backend/app/core/enemy_data.py
git commit -m "Sync backend with frontend (commit <hash>): Updated <N> upgrades, added <M> curses, etc."

# Push and deploy
git push origin <branch>
```

---

## File-by-File Mapping

### Frontend ↔ Backend Data Map

| Frontend File | Backend File | What to Sync |
|---|---|---|
| `frontend/src/game/upgrades/<category>/*.ts` (the `UpgradeDef` exports) | `backend/app/core/data/upgrades.json` | All upgrade/curse definitions |
| `frontend/src/game/entities/enemies/*.ts` | `backend/app/core/enemy_data.py` | Health, damage, wave eligibility |
| `frontend/src/game/systems/difficulty/Normal.ts` | `backend/app/core/upgrade_data.py` | Rarity weights, spawn rules |
| `frontend/src/game/buffs/{positive,debuffs}/*.ts` (the `BuffDef` exports) + `buffs/bundleDrops.ts` | `backend/app/core/data/buffs.json` (generated by `scripts/buff_defs_sync.py --write`) | Buff defs (minus `icon`/`color`/`tintStrength`/`hidden`, including `dotOnHit` for the DoT ceiling), the bundle whitelist and duration ranges |
| `buffs/bundleDrops.ts` entries with a `roll` | `backend/app/core/buff_rolls.py` → `ROLLS` | Hand-ported roll logic. `sync-check.sh` fails if a `roll` has no port, but can't tell if a port is wrong |

---

## Validation Checklist

Before deploying backend changes, use this checklist:

### Data Integrity

- [ ] All upgrade IDs in `UPGRADES` are unique
- [ ] All rarity values are one of: common, uncommon, rare, epic, legendary
- [ ] All type values are one of: stat_modifier, effect, variant, ability, visual_effect
- [ ] All effect IDs reference effects the frontend implements (upgrade-class hooks or polled counters)
- [ ] All dependencies (`dependentOn`) reference valid upgrade IDs
- [ ] All incompatibilities (`incompatibleWith`, `replaces`) reference valid upgrade IDs
- [ ] No numeric values are null or missing (should be 0 or actual number)

### Enemy Data

- [ ] All enemy types match those used in spawn rules
- [ ] Health values are positive integers
- [ ] Minimum wave eligibility makes sense (wave 1 exists before wave 10)
- [ ] Boss-only enemies are in `BOSS_ONLY_ENEMIES` set
- [ ] Wave multiplier formula matches frontend (`Math.exp(wave / 8)`)

### Rarity Weights

- [ ] Each wave's rarity weights sum to 1.0 (or very close, e.g., 0.9999 due to floating point)
- [ ] Weights are non-negative
- [ ] Early waves favor common over epic/legendary
- [ ] Later waves (20+) include all rarities

### Syntax

- [ ] No Python syntax errors: `python -m py_compile backend/app/core/upgrade_data.py`
- [ ] JSON/dict structures are valid (matching fields, no trailing commas)
- [ ] No unmatched quotes or parentheses

---

## Testing

### Unit Tests (if available)

```bash
# Run upgrade validation
python -c "
from app.core.upgrade_data import UPGRADES
from app.services.wave_service import WaveValidationService

# Check all upgrades load
assert len(UPGRADES) > 0, 'No upgrades loaded'

# Check rarity distribution
for wave in range(1, 31):
    weights = get_rarity_weights(wave)
    total = sum(weights.values())
    assert 0.99 < total < 1.01, f'Wave {wave} weights sum to {total}, expected 1.0'
"
```

### Integration Tests

1. **Start a wave:**
   ```bash
   POST /api/waves/start
   {
     "wave_number": 1,
     "seed": 12345
   }
   ```
   Verify response includes new upgrades in `offered_upgrades`.

2. **Complete a wave with new upgrades:**
   ```bash
   POST /api/waves/complete
   {
     "token": "...",
     "wave": 1,
     "upgrades_used": ["new_damage_upgrade", "new_curse_1"],
     ...
   }
   ```
   Verify 200 OK (not 422 validation error).

3. **Check anti-cheat validation:**
   - Submit with invalid upgrade ID → expect 422
   - Submit with duplicate curse IDs → expect valid (curses can stack)
   - Submit with cursed + blessed same stat → expect valid (modifiers stack)

### Manual Testing (Recommended)

1. **Start a fresh game locally:**
   - Backend running (`uvicorn app.main:app --reload`)
   - Frontend running (`npm start`)
   - MongoDB running (`docker-compose up -d`)

2. **Play through wave 1:**
   - Verify bundle contains at least one new upgrade/curse
   - Select new upgrade, verify it applies without errors

3. **Play through wave 5–10:**
   - Verify new upgrades appear with correct rarity
   - Select multiple instances of stackable upgrade
   - Verify numeric values (damage, health, etc.) are applied correctly

4. **Play through wave 20+ (if new epic/legendary upgrades):**
   - Verify high-rarity upgrades appear

5. **Check anti-cheat logs:**
   - Complete waves with new upgrades
   - Verify no "unknown upgrade" warnings in backend logs
   - Check `flagged_waves` collection for spurious flags

---

## Common Pitfalls

### 1. Effect ID Mismatch

**Problem:** Frontend uses `"protection"` but backend has `"armor"`.

**Result:** Anti-cheat doesn't recognize the upgrade as valid.

**Prevention:** After updating effect names in frontend, search backend for old effect ID and replace everywhere.

```bash
grep -r "armor" backend/app/core/upgrade_data.py
# Replace all instances with "protection"
```

### 2. Rarity Weights Don't Sum to 1.0

**Problem:** After editing rarity weights, row sums to 0.98 or 1.02.

**Result:** Upgrade rolling is biased; some rarity brackets are under/over-represented.

**Prevention:** After changing weights, verify they sum to 1.0:

```python
for wave, weights in RARITY_WEIGHTS_BY_WAVE.items():
    total = sum(weights.values())
    if not 0.9999 < total < 1.0001:
        print(f"Wave {wave}: {total}")
```

### 3. Forgetting Dependencies

**Problem:** Add upgrade `"triple_dash"` but forget to mark `dependentOn: ["double_dash"]`.

**Result:** Players can get triple dash without double dash first.

**Prevention:** Cross-check frontend JSON for all `dependentOn` fields before copying to backend.

### 4. Numeric Type Mismatch

**Problem:** Frontend has `"value": 0.008` (float) but backend has `"value": 8` (int).

**Result:** Validation passes but upgrade effect is wrong (100× or 0.01× multiplier).

**Prevention:** Always match the exact numeric value and type (int vs float) from frontend.

```python
# ✅ Correct
"damage_2": {"value": 0.008, "isMultiplier": True},

# ❌ Wrong
"damage_2": {"value": 8, "isMultiplier": True},  # 800x multiplier instead of 0.8%
```

### 5. Case Sensitivity in IDs

**Problem:** Frontend has `"id": "Double_Dash"` (PascalCase), backend has `"double_dash"` (snake_case).

**Result:** Anti-cheat rejects valid waves with "unknown upgrade" error.

**Prevention:** Always use `snake_case` for upgrade IDs. `sync-check.sh` catches this (an id mismatch shows up as one def "missing in backend" and one "missing in frontend"), or check by hand:

```bash
grep -rho 'id: "[^"]*"' frontend/src/game/upgrades | sort -u
grep -o '"id": "[^"]*"' backend/app/core/data/upgrades.json | sort -u
```

### 6. Missing Curse Flag

**Problem:** Add a curse definition but forget `"curse": True`.

**Result:** Curse appears in regular upgrade pool, not curse pool (30% vs 70% chance).

**Prevention:** Always include `"curse": True` and `"cost": 0` for all curse upgrades.

### 7. Enemies Added to Spawn Pool But Not `ENEMY_BASE_HEALTH`

**Problem:** Frontend adds new enemy type to `SPAWN_WEIGHTS` but backend doesn't have `ENEMY_BASE_HEALTH["new_enemy"]`.

**Result:** Anti-cheat crashes or fails validation when new enemy spawns.

**Prevention:** If a new enemy is added, immediately add entries to:
- `ENEMY_BASE_HEALTH`
- `ENEMY_BASE_DAMAGE`
- `ENEMY_MIN_WAVE`

---

## Quick Reference

### Minimal Sync (Single Upgrade Change)

1. Edit the `UpgradeDef` under `frontend/src/game/upgrades/<category>/<id>.ts`
2. Regenerate: `python3 scripts/upgrade_defs_sync.py --write`
3. Verify: `python -c "from app.core.upgrade_data import UPGRADES; print(UPGRADES['changed_id'])"`
4. Test: Start a game, select the upgrade, verify effect

### Full Sync (Multiple Changes)

1. Identify all changed files: `git log --oneline -10 -- frontend/src/game/upgrades/ frontend/src/game/entities/ frontend/src/game/systems/`
2. For each file, run: `git diff <last-commit> HEAD -- <file>`
3. Create `BACKEND_SYNC_WORK.md` with all changes listed
4. Regenerate upgrades: `python3 scripts/upgrade_defs_sync.py --write`; hand-sync `backend/app/core/enemy_data.py` for enemy/difficulty changes
5. Run validation: `python backend/tests/validate_upgrades.py` (if exists)
6. Manual test: Play through waves 1, 5, 20
7. Commit with message: `Sync backend with frontend (commit <hash>): <summary>`

---

## Automated Sync Workflow

To keep frontend and backend in sync with minimal effort, use the `sync-check.sh` script in the repo root.

### Setup (One Time)

The script and git hook are already in place. No setup needed! Just start using them.

### Workflow

#### 1. Make Frontend Changes
Edit/add an `UpgradeDef` under `frontend/src/game/upgrades/<category>/` and commit:
```bash
git add frontend/src/game/upgrades/stat_modifiers/dash_speed_1.ts
git commit -m "Nerf dash upgrades"
```

The **pre-commit hook** will remind you:
```
⚠️  Frontend data files detected in this commit:
Upgrades:
  • frontend/src/game/upgrades/stat_modifiers/dash_speed_1.ts

Reminder: Don't forget to sync the backend!
Run: ./sync-check.sh to see what needs updating
```

#### 2. Check What Needs Syncing
```bash
./sync-check.sh
```

**Output:** a value-parity diff against `backend/app/core/data/upgrades.json`:
```
Found 1 mismatch(es) between frontend defs and backend upgrades.json:
  - dash_speed_1.value: frontend=0.15 backend=0.4

Next steps:
  1. If the frontend defs are correct, regenerate the backend copy:
       python3 scripts/upgrade_defs_sync.py --write
  2. If a mismatch is unintentional, fix the source (usually the frontend def)
     and re-run this script.
```

#### 3. Regenerate the Backend Copy
```bash
python3 scripts/upgrade_defs_sync.py --write
```
Overwrites `backend/app/core/data/upgrades.json` from the frontend defs — no manual field-by-field editing for upgrade data. (Rarity weights, enemy stats, and wave scaling live in separate files and are still synced by hand — see the sections above.)

#### 4. Mark as Synced
```bash
./sync-check.sh --mark
```

This updates the `.sync-marker` file to the current commit.

### Script Reference

```bash
# Value-parity check against backend/app/core/data/upgrades.json
./sync-check.sh

# Regenerate backend/app/core/data/upgrades.json from the frontend defs
python3 scripts/upgrade_defs_sync.py --write

# Update marker after syncing backend
./sync-check.sh --mark
```

**Files created:**
- `.sync-marker` — Tracks the commit hash of the last backend sync

**Pre-commit hook:** `.git/hooks/pre-commit`
- Runs before every commit
- Warns if you're committing frontend data changes
- Non-blocking (doesn't prevent commits)

---

## Questions?

If data is out of sync, check:

1. **Frontend:** `frontend/src/game/upgrades/**/*.ts` (`UpgradeDef` exports) and `frontend/src/game/entities/enemies/*.ts`
2. **Backend:** `backend/app/core/upgrade_data.py` and `backend/app/core/enemy_data.py`
3. **Logs:** Check backend validation logs (`flagged_waves` collection) for hint about which field is mismatched
4. **Git history:** `git log -- <file>` to find when it was last changed
