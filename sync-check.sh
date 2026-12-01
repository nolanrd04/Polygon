#!/bin/bash
set -e

MARKER_FILE=".sync-marker"
REPO_ROOT=$(git rev-parse --show-toplevel)

# Handle --mark flag
if [ "$1" = "--mark" ]; then
    git rev-parse HEAD > "$MARKER_FILE"
    echo "✓ Sync marker updated to $(cat $MARKER_FILE)"
    exit 0
fi

# Value-parity check: parses every frontend UpgradeDef and diffs it,
# field-by-field, against the live backend/app/core/data/upgrades.json.
# See scripts/upgrade_defs_sync.py for the parser/diff logic.
STATUS=0
if ! python3 "$REPO_ROOT/scripts/upgrade_defs_sync.py"; then
    STATUS=1
fi

echo ""

# Value-parity check: parses each player-projectile's SetDefaults() and
# diffs it against backend/app/core/data/projectiles.json.
# See scripts/projectile_defs_sync.py for the parser/diff logic.
if ! python3 "$REPO_ROOT/scripts/projectile_defs_sync.py"; then
    STATUS=1
fi

echo ""

# Value-parity check: parses each enemy's SetDefaults() (health/damage/
# bundleDropChance/bundleDropMax, static fragmentWeight) and diffs against backend/app/core/data/enemies.json.
# See scripts/enemy_defs_sync.py for the parser/diff logic.
if ! python3 "$REPO_ROOT/scripts/enemy_defs_sync.py"; then
    STATUS=1
fi

echo ""

# Value-parity check: parses Normal.ts's per-wave tables (enemy counts, spawn
# weights, scheduled boss spawns, bundle rarity weights) and diffs against
# backend/app/core/data/difficulty_normal.json.
# See scripts/difficulty_defs_sync.py for the parser/diff logic.
if ! python3 "$REPO_ROOT/scripts/difficulty_defs_sync.py"; then
    STATUS=1
fi

echo ""

# Warn-only: the generated fragment value split vs the shop/bundle tables it's
# built from. A stale split can be deliberate; backend parity for it is the
# difficulty check above. See scripts/fragment_table_sync.py.
python3 "$REPO_ROOT/scripts/fragment_table_sync.py"

echo ""

# Value-parity check: parses every BuffDef plus bundleDrops.ts's whitelist and
# diffs against backend/app/core/data/buffs.json. Also fails on a bundle drop
# whose custom `roll` has no port in backend/app/core/buff_rolls.py.
# See scripts/buff_defs_sync.py for the parser/diff logic.
if ! python3 "$REPO_ROOT/scripts/buff_defs_sync.py"; then
    STATUS=1
fi

echo ""

# Validity check: every enemy has the enemies.json sections anti-cheat needs
# (min_wave is hand-maintained, see enemy_defs_sync.py), and every spawn-table
# type on both sides is a registered enemy. Nothing to --write; fix the data.
# See scripts/check_enemy_data.py.
if ! python3 "$REPO_ROOT/scripts/check_enemy_data.py"; then
    STATUS=1
fi

echo ""

# Parity check: frontend/version.json (the source of truth, inlined into the
# bundle by vite) against the backend's copy and against the one version still
# written by hand, the newest UpdateNotesPage.tsx entry.
# See scripts/version_sync.py.
if ! python3 "$REPO_ROOT/scripts/version_sync.py"; then
    STATUS=1
fi

echo ""
if [ "$STATUS" -ne 0 ]; then
    echo "Next steps:"
    echo "  1. If the frontend defs are correct, regenerate the backend copy:"
    echo "       python3 scripts/upgrade_defs_sync.py --write"
    echo "       python3 scripts/projectile_defs_sync.py --write"
    echo "       python3 scripts/enemy_defs_sync.py --write"
    echo "       python3 scripts/difficulty_defs_sync.py --write"
    echo "       python3 scripts/buff_defs_sync.py --write"
    echo "       python3 scripts/version_sync.py --write"
    echo "  2. If a mismatch is unintentional, fix the source (usually the frontend def)"
    echo "     and re-run this script."
fi

exit "$STATUS"
