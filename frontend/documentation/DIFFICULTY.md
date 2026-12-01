# Difficulty

**Interface:** `frontend/src/game/systems/difficulty/Difficulty.ts`  
**Implementation:** `frontend/src/game/systems/difficulty/Normal.ts`

---

## The `Difficulty` interface

A `Difficulty` object is the single source of truth for all wave-pacing data. `WaveManager` delegates to it for every wave-dependent decision.

```ts
interface Difficulty {
  readonly id: string
  readonly label: string
  readonly rollDiscountChance: number
  readonly rollDiscountPercent: number

  getEnemyCount(wave: number): number
  getSpawnWeights(wave: number): EnemySpawnWeight[]
  getSpawnDelay(wave: number): number
  getScheduledBossSpawns(wave: number): string[] | null
  getRarityWeights(wave: number): RarityWeights
  getFragmentValue(wave: number): number
  getFragmentValueSplit(wave: number): RarityWeights
}
```

### Methods

| Method | Returns | Description |
|--------|---------|-------------|
| `getEnemyCount(wave)` | `number` | Total enemies to spawn in this wave |
| `getSpawnWeights(wave)` | `EnemySpawnWeight[]` | Weighted list of `{ type, weight }` entries |
| `getSpawnDelay(wave)` | `number` (ms) | Milliseconds between enemy spawns |
| `getScheduledBossSpawns(wave)` | `string[] \| null` | Enemy type IDs for boss spawns, or `null` if not a boss wave |
| `getRarityWeights(wave)` | `RarityWeights` | Probability weights for each upgrade rarity tier |
| `getFragmentValue(wave)` | `number` | Total fragment value, in commons, the wave pays out (enemies and bonus together) |
| `getFragmentValueSplit(wave)` | `RarityWeights` | Each tier's share of that value (not its chance per fragment). Sums to 1 |

To add a new difficulty, create a new file that exports a `Difficulty` object and pass it to `new WaveManager(scene, enemyManager, myDifficulty)`.

---

## NormalDifficulty

**Export:** `NormalDifficulty` (constant object, not a class)

### Enemy counts

Waves 1–19 have explicit counts defined in `ENEMY_COUNTS`. From wave 20 onward, the formula is:

```
Math.floor(100 + wave × 2 + wave^1.2)
```

### Spawn delay

```
wave < 3:  max(50, 1000 − wave × 25)   ms
wave < 5:  max(50, 1000 − wave × 35)   ms
wave ≥ 5:  max(50, 1000 − wave × 50)   ms
```

Floor is 50 ms. Earlier waves use gentler scaling so the first few waves don't feel overwhelming.

### Spawn weights

Defined per wave in `SPAWN_WEIGHTS`. Each wave has an explicit array of `{ type, weight }` objects. Higher weight = more likely to appear that wave. Waves not listed use `FALLBACK_WEIGHTS` (mixed late-game enemies).

Key progressions:
- Wave 1–2: Triangles only.
- Wave 3–4: Triangles + Squares.
- Wave 5+: Super Triangles introduced.
- Wave 7+: Pentagons introduced.
- Wave 8+: Diamonds introduced.
- Wave 11+: Hexagons introduced.
- Wave 13+: Octogons introduced.
- Wave 15+: Super Squares introduced.
- Wave 18+: Super Pentagons introduced.
- Wave 22+: Super Hexagons introduced.
- Wave 25+: Super Octogons introduced.
- Wave 28+: Super Diamonds introduced.

The table is mirrored in the backend's `difficulty_normal.json`, and each type's first wave must match its `min_wave` in `enemies.json` (or anti-cheat flags honest kills). A `type` that isn't a registered enemy id silently never spawns. `./sync-check.sh` checks both (via `scripts/check_enemy_data.py`) after editing this table.

### Boss waves

Waves 10, 20, and 30 trigger boss spawns: `['hexagon', 'hexagon', 'hexagon', 'dodecahedron']`. The regular enemy pool is halved on boss waves.

### Rarity weights

Defined per wave in `RARITY_WEIGHTS_BY_WAVE`. Each entry specifies the probability of rolling each rarity tier when offering upgrades. The weights sum to 1.0.

| Wave | Common | Uncommon | Rare | Epic | Legendary |
|------|--------|----------|------|------|-----------|
| 1 | 50% | 35% | 15% | 0% | 0% |
| 10 | 37% | 38% | 19% | 5% | 1% |
| 20 | 24% | 40% | 25% | 8% | 3% |
| 30 | 20% | 31% | 33% | 11% | 5% |

After wave 30, the fallback is the wave 30 distribution. The same table is mirrored in the backend's `upgrade_data.py` so the server and client roll upgrades with identical probabilities.

---

## Fragment economy

Fragments replaced points. The wallet holds a count per tier (common, uncommon, rare, epic, legendary). The shared maths is `systems/FragmentBudget.ts`, mirrored by the backend's `app/core/fragment_budget.py`; the server's version is the authority online.

### Values and prices

| Tier | Worth (in commons) | Icon |
|------|--------------------|------|
| common | 1 | triangle |
| uncommon | 5 | square |
| rare | 25 | pentagon |
| epic | 100 | hexagon |
| legendary | 400 | septagon |

- An upgrade's `cost` is counted in fragments of its own rarity (`getUpgradePrice`).
- A roll's discount comes from the difficulty: each offered upgrade has `rollDiscountChance` (0.5 on Normal) of costing `rollDiscountPercent` (20) percent less, rounded up. One roll per upgrade id, so a stackable offered twice shows one price. Mirrors `roll_offer_discounts` in the backend's `upgrade_data.py`.
- A reroll costs `REROLL_PRICE`, 50 commons. The server uses the same fixed price.

### Conversion

Converting down loses nothing but yields whole batches (1 uncommon makes 5 commons). Converting up costs 6/5 of the target's worth, a flat 20% penalty, rounded up once on the total. **Auto-convert** (the shop toggle, off by default) covers a missing amount by breaking the closest higher tier first, then lower tiers, rarest first (`planAutoConversion`). Online, the server does the same in `plan_payment`.

### What a wave pays

Per wave, `getFragmentValue(wave)` sets the total value and `getFragmentValueSplit(wave)` how it divides across tiers. Hand-edit the value table in `Normal.ts`. The split table is generated by `scripts/fragment_table_sync.py`, so don't edit it by hand. `rollWaveBudget` turns that into counts per tier (a fraction becomes a chance, so 2.04 is 2, or 3 on a 4% roll), then gives 10% to the wave bonus and 90% to enemies. `distributeFragments` hands the enemies' share to the planned spawn list, each enemy weighted by its class's `fragmentWeight` times a random 0.8–1.2. Online, the server does this when the wave starts and the client spawns its plan (see [WAVE_MANAGER.md](WAVE_MANAGER.md#wave-plan-planwave)). A death submission pays the planned kills made but never the wave bonus.

### Starting wallet

A new run starts with 3500 commons' worth: `rollStartingFragments` draws commons, uncommons and rares using wave 1's mix until the value is exact. Online, the server rolls it when the run's first wave starts. An old save with points converts them to commons at 50 per point.

Per-enemy values live in each enemy class (`fragmentWeight`); the global knobs above live in the difficulty files, and the backend keeps its own copies (`app/core/difficulty/`), so a change to one must be made in the other.
