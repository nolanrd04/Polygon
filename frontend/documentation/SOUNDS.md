# Sounds

**Registry:** `frontend/src/game/core/AudioRegistry.ts`
**IDs:** `SoundID` / `SoundtrackID` in `frontend/src/game/data/ID.ts`
**Files:** `frontend/public/assets/sounds/*.mp3`
**User volume:** `frontend/src/game/core/SettingsStorage.ts` (`SETTINGS.sfxVolume` / `SETTINGS.musicVolume`)

---

## Overview

There is no custom audio manager. Sounds are plain Phaser `scene.sound` calls. The pieces around them are:

1. **A registry** (`AUDIO_REGISTRY`) listing every file, its key and its base volume.
2. **A preload step** that loads the whole registry up front.
3. **`getDefaultVolume(key)`**, which every play call uses to get the final volume. It combines the registry volume with the player's volume settings.
4. **A "stop before play" convention** to stop rapid-fire sounds from stacking.
5. **Background music**, a looping track started by `MainScene` and paused or resumed with the game.

```
AUDIO_REGISTRY ──preloadAllAudio()──► Phaser sound cache (BootScene + MainScene)
                                              │
caller:  scene.sound.play(key, { volume: getDefaultVolume(key) })
                                              │
                  getDefaultVolume = registry defaultVolume × SETTINGS.sfxVolume
                                     (music: × SETTINGS.musicVolume)
```

---

## AudioRegistry

```typescript
export interface AudioDefinition {
  key: string            // Phaser cache key, also the SoundID value
  path: string           // relative to /public, e.g. 'assets/sounds/bullet_shot.mp3'
  defaultVolume?: number // base volume before user settings (defaults to 1)
  loop?: boolean         // declared on the definition, see "Music" below
}
```

| Export | Purpose |
|--------|---------|
| `AUDIO_REGISTRY` | Array of every `AudioDefinition`. The single source of truth for what gets loaded. |
| `preloadAllAudio(scene)` | Calls `scene.load.audio(key, path)` for each entry. Called from `BootScene.preload()` and `MainScene.preload()`. |
| `getDefaultVolume(key)` | `defaultVolume (or 1) × user scale`. The user scale is `SETTINGS.musicVolume` for `'background_music'` and `SETTINGS.sfxVolume` for everything else. |
| `playBackgroundMusic` / `pauseBackgroundMusic` / `resumeBackgroundMusic` / `stopBackgroundMusic` / `toggleBackgroundMusic` / `getBackgroundMusic` | Thin wrappers over `scene.sound.get('background_music')`. |

### Volume

Final volume = **registry `defaultVolume`** × **user slider** (0–1, stored as 0–100 in localStorage under `gameSettings`).

- `defaultVolume` is the per-sound mix level. Loud sounds go below 1 (`explosion` 0.6, `bullet_tileCollide` 0.5). Quiet ones go above (`player_dash` 1.2).
- The user sliders are *Music Volume* and *SFX Volume* in the settings panel (`SettingsPanel.tsx`).
- The setting is read **at the moment a sound starts**. Moving a slider affects the next sound played. It does not re-scale a sound that is already playing, so the looping music keeps its old volume until it restarts.
- A call site can still scale locally for a one-off tweak, e.g. `getDefaultVolume(SoundID.Explosion) * 1.2` in `SuperPentagonExplosionDetonation`. Prefer changing the registry value if the change should apply everywhere.

---

## Sound IDs

`SoundID` (a `const enum` in `ID.ts`) holds the string keys for sound effects. `SoundtrackID` holds `BackgroundMusic`. The enum values **must equal the registry `key`**. Phaser looks sounds up by that string, and a mismatch fails silently or logs a missing-key warning.

> **Known mismatch:** `SoundID.UpgradeRoll = 'upgrade_roll'`, but the registry key (and the file's only caller in `MainScene`) is the string `'upgrade_reroll'`. Nothing uses the enum member today. Fix the enum value before using it.
>
> `SoundID.SelectUpgrade` (`'select_upgrade'`) matches the registry key even though the file is `upgrade_select.mp3`. The key is what matters, not the filename.

Several older call sites still pass raw strings (`'explosion'`, `'player_hurt'`, `'bullet_shot'`). New code should use `SoundID`.

---

## Playing a sound

### Standard one-shot

```typescript
this.scene.sound.play(SoundID.PlayerHeal, { volume: getDefaultVolume(SoundID.PlayerHeal) })
```

Always pass `getDefaultVolume(...)`, otherwise the sound ignores both the mix level and the player's SFX slider.

### Avoiding "sound stacking"

Phaser creates a new sound instance for every `play()`. Rapid events (many hits per frame, a shotgun's pellets, a chain of kills) would otherwise pile up into loud, distorted noise. The convention, used by almost every enemy, projectile and upgrade, is to stop the previous instance first:

```typescript
if (this.scene.sound.isPlaying(SoundID.EnemyShoot1)) {
  this.scene.sound.stopByKey(SoundID.EnemyShoot1)
}
this.scene.sound.play(SoundID.EnemyShoot1, { volume: getDefaultVolume(SoundID.EnemyShoot1) })
```

This is a per-key restart: the newest instance wins and at most one instance per key plays at a time. Some call sites say `// all sound calls should have this check to prevent "sound stacking"`. `ArrowHeadHead` wraps the pattern in a private `PlaySound(sound)` helper.

Exceptions that skip the check on purpose: `player_hurt`, `player_dash`, `player_shield_up` and `select_upgrade`/`upgrade_reroll`. These are low-frequency or player-triggered, and cutting one off would feel wrong.

### Per-entity sound fields

- **Enemies** (`Enemy.ts`): `hitSound` (default `'enemy_hurt'`) and `deathSound` (default `'enemy_killed'`). The base class plays them inside the hit and death paths, with the stop-before-play check. A subclass changes its sounds by overriding the field, with no need to touch the play logic.
- **Projectiles** (`Projectile.ts`): `spawnSound` (default `''`, which means silent). A projectile's constructor sets it, e.g. `this.spawnSound = SoundID.BulletShot` in `Bullet`, `SoundID.Buckshot` in the buckshot variant and `SoundID.LaserShot` in `Laser`. `Player.shoot()` plays it.
  - The sound plays **once per `shoot()` call**, guarded by `Player.firedSoundThisShot`, which resets at the start of each shot. Multishot, multi-vertex and shotgun fire all make one sound, not one per projectile.
  - Note that `Player.shoot()` does not use the stop-before-play check. It relies on the once-per-shot guard instead.
- Projectile **impact** sounds (`bullet_tileCollide`, `explosion`, `acid_bullet_explosion`) are played from the projectile's own hit/despawn code, with the stop-before-play check.

---

## Music

- The track is `background_music` (`SoundtrackID.BackgroundMusic`), registered with `defaultVolume: 0.75` and `loop: true`.
- **It is started in `MainScene`**, after the intermission setup, via a delayed call:
  `this.sound.play('background_music', { volume: getDefaultVolume('background_music'), loop: true })`.
  The `loop: true` there is what actually loops it. The `loop` flag on the registry entry is not read by `preloadAllAudio`, so it is documentation only.
- **Pause and resume** are tied to the game's pause state. `MainScene` listens for the EventBus events `game-pause` and `game-resume`, which call `pauseBackgroundMusic(this)` and `resumeBackgroundMusic(this)` next to `scene.pause()` and `scene.resume()`.
- `playBackgroundMusic()` and `toggleBackgroundMusic()` use `scene.sound.get('background_music')`. That returns the sound only if an instance was already added to the manager. `MainScene` plays the track with `sound.play(key)` directly (which creates the instance), so these helpers are not part of the normal startup path.

---

## Adding a new sound effect

1. Put the `.mp3` in `frontend/public/assets/sounds/`.
2. Add an entry to `AUDIO_REGISTRY` with a unique `key`, the `path` and a `defaultVolume`.
3. Add a matching member to `SoundID` in `data/ID.ts`. Its value must equal the registry key.
4. Play it where it happens:
   - **Enemy hit/death:** set `hitSound` / `deathSound` on the subclass.
   - **Projectile fired by the player:** set `this.spawnSound = SoundID.YourSound` in the projectile's constructor.
   - **Anything else:** use the stop-before-play snippet above, with `getDefaultVolume(...)` for the volume.
5. If it can fire many times per second (hits, kills, ticks), keep the stop-before-play check. If it is rare or player-triggered, you can leave it out.

No other file needs changing. Both `BootScene` and `MainScene` call `preloadAllAudio`, so the new sound loads automatically.

To retune loudness for every use of a sound, change its `defaultVolume` in the registry rather than scaling at call sites.

---

## Gotchas

- **Missing key:** a typo or an enum/registry mismatch means Phaser plays nothing. The key is a string, so TypeScript can't catch it when raw strings are used.
- **Volume changes aren't live:** see "Volume" above.
- **`const enum`:** `SoundID` is inlined at compile time. Only import it where the enum members are needed and never iterate over it.
- **Browser autoplay:** browsers keep audio locked until the first user gesture. Phaser queues the unlock internally, so the first sound after a click works normally.
- **Sound stacking is per key:** two *different* keys always overlap. This is by design (e.g. a hit and a death sound together).
