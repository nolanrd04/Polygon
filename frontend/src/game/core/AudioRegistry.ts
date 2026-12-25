import Phaser from 'phaser'
import { SETTINGS } from './SettingsStorage'

export interface AudioDefinition {
  key: string
  path: string
  defaultVolume?: number
  loop?: boolean // If true, the sound will loop automatically
}

export const AUDIO_REGISTRY: AudioDefinition[] = [
  { key: 'bullet_shot', path: 'assets/sounds/bullet_shot.mp3', defaultVolume: 1 },
  { key: 'explosion',   path: 'assets/sounds/explosion.mp3',   defaultVolume: 0.6 },
  { key: 'select_upgrade', path: 'assets/sounds/upgrade_select.mp3', defaultVolume: 1 },
  { key: 'bullet_tileCollide', path: 'assets/sounds/bullet_tileCollide.mp3', defaultVolume: 0.5 },
  { key: 'player_hurt', path: 'assets/sounds/player_hurt.mp3', defaultVolume: 1 },
  { key: 'enemy_hurt', path: 'assets/sounds/enemy_hurt.mp3', defaultVolume: 1 },
  { key: 'enemy_killed', path: 'assets/sounds/enemy_killed.mp3', defaultVolume: 1 },
  { key: 'player_dash', path: 'assets/sounds/player_dash.mp3', defaultVolume: 1.2 },
  { key: 'upgrade_reroll', path: 'assets/sounds/upgrade_reroll.mp3', defaultVolume: 1 },
  { key: 'buckshot', path: 'assets/sounds/buckshot.mp3', defaultVolume: .7 },
  { key: 'boss_dash', path: 'assets/sounds/boss_dash.mp3', defaultVolume: 1 },
  { key: 'boss_shoot_1', path: 'assets/sounds/boss_shoot_1.mp3', defaultVolume: 1 },
  { key: 'enemy_shoot_1', path: 'assets/sounds/enemy_shoot_1.mp3', defaultVolume: 1 },
  { key: 'enemy_shoot_2', path: 'assets/sounds/enemy_shoot_2.mp3', defaultVolume: 1 },
  { key: 'acid_bullet_explosion', path: 'assets/sounds/acid_bullet_explosion.mp3', defaultVolume: 1 },
  { key: 'player_shield_up', path: 'assets/sounds/player_shield_up.mp3', defaultVolume: 1 },
  { key: 'detonation_warning', path: 'assets/sounds/detonation_warning.mp3', defaultVolume: 1 },
  { key: 'player_heal', path: 'assets/sounds/player_heal.mp3', defaultVolume: 1 },
  { key: 'laser_shot', path: 'assets/sounds/laser_shot.mp3', defaultVolume: 1 },
  { key: 'pentagon_missle', path: 'assets/sounds/pentagon_missle.mp3', defaultVolume: 1 },
  { key: 'hexagon_laser', path: 'assets/sounds/hexagon_laser.mp3', defaultVolume: 1 },
  { key: 'arrowhead_laser_shot', path: 'assets/sounds/arrowhead_laser_shot.mp3', defaultVolume: 1 },
  { key: 'arrowhead_laser_bounce', path: 'assets/sounds/arrowhead_laser_bounce.mp3', defaultVolume: 1 },
  { key: 'arrowhead_move', path: 'assets/sounds/arrowhead_move.mp3', defaultVolume: 1 },
  { key: 'laser_bounce', path: 'assets/sounds/laser_bounce.mp3', defaultVolume: 1 },

  // Soundtrack (add your music file here)
  { key: 'background_music', path: 'assets/sounds/background_music.mp3', defaultVolume: 0.75, loop: true }

]

const defaultVolumeByKey: Map<string, number> = new Map(
  AUDIO_REGISTRY.filter(a => a.defaultVolume !== undefined).map(a => [a.key, a.defaultVolume!])
)

export function preloadAllAudio(scene: Phaser.Scene): void {
  for (const audio of AUDIO_REGISTRY) {
    scene.load.audio(audio.key, audio.path)
  }
}

export function getDefaultVolume(key: string): number {
  const baseVolume = defaultVolumeByKey.get(key) ?? 1
  const userScale = key === 'background_music' ? SETTINGS.musicVolume : SETTINGS.sfxVolume
  return baseVolume * userScale
}

/**
 * Plays the background music loop
 * @param scene The Phaser scene
 * @param autoplay Whether to start playing immediately
 * @param volume Optional volume override (0-1)
 */
export function playBackgroundMusic(
  scene: Phaser.Scene,
  volume?: number
): void {
  const bgmVolume = volume ?? getDefaultVolume('background_music')
  const bgm = scene.sound.get('background_music')
  if (bgm) {
    bgm.play({ volume: bgmVolume})
  }
}

/**
 * Gets the background music sound object
 * @param scene The Phaser scene
 * @returns The background music sound object or undefined
 */
export function getBackgroundMusic(scene: Phaser.Scene): Phaser.Sound.BaseSound | undefined {
  return scene.sound.get('background_music')
}

/**
 * Pauses the background music by stopping and re-enabling the sound
 * @param scene The Phaser scene
 */
export function pauseBackgroundMusic(scene: Phaser.Scene): void {
  // Get the sound object from the manager
  const bgm = scene.sound.get('background_music')
  if (bgm) {
    bgm.pause()
  }
}

/**
 * Stops the background music
 * @param scene The Phaser scene
 */
export function stopBackgroundMusic(scene: Phaser.Scene): void {
  const bgm = scene.sound.get('background_music')
  if (bgm) {
    bgm.stop()
  }
}

/**
 * Resumes paused background music from where it left off
 * @param scene The Phaser scene
 */
export function resumeBackgroundMusic(scene: Phaser.Scene): void {
  const bgm = scene.sound.get('background_music')
  if (bgm) {
    bgm.resume()
  }
}

/**
 * Toggles background music playback
 * @param scene The Phaser scene
 */
export function toggleBackgroundMusic(scene: Phaser.Scene): void {
  const bgm = scene.sound.get('background_music')
  if (bgm) {
    if (bgm.isPlaying) {
      // It's playing, stop it
      bgm.stop()
    } else {
      // Not playing, start it
      playBackgroundMusic(scene)
    }
  }
}