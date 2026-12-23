import type { AbilitySlotState } from '../systems/AbilitySystem'
import type { BuffSlotState } from '../buffs/Buff'
import type { FragmentCounts } from '../systems/FragmentBudget'

// Define all event types and their payloads
export interface PlayerStatsPayload {
  health: number
  maxHealth: number
  speed: number
  fragments: FragmentCounts
  polygonSides: number
  unlockedAttacks: string[]
  kills: number
}

export interface GameEvents {
  'wave-complete': { wave: number; bonus: FragmentCounts }
  'fragments-awarded': { x: number; y: number; counts: FragmentCounts }
  'wave-start': number
  'show-upgrades': void
  'hide-upgrades': void
  'intermission-start': void  // the next wave's token is loaded and Start Wave is usable
  'request-start-wave': void  // mobile Play button; GamePage decides and emits start-next-wave
  'player-stats-update': PlayerStatsPayload
  'player-death': void
  'game-pause': void
  'game-resume': void
  'start-next-wave': void
  'upgrade-selected': string
  'upgrade-applied': string
  'upgrade-rerolled': void
  'enemy-explode': { x: number; y: number; radius: number; damage: number }
  'enemy-split': { x: number; y: number; config: unknown; velocityAngle: number }
  'enemy-shoot': { x: number; y: number; targetX: number; targetY: number; damage: number; speed: number; color: number }
  'dev-apply-upgrade': string  // Dev-only: apply upgrade without cost
  'dev-apply-buff': { buffId: string; target: 'player' | 'enemies'; ms: number }  // Dev-only
  'dev-clear-buff': string  // Dev-only: clear a buff from the player and every enemy
  'evolution-milestone': number  // Emitted every 6 waves with the current wave number
  'enemy-killed': { type: string; x: number; y: number }  // Wave validation tracking
  // Wave validation tracking. `signature` is the projectile's buffSignature ('' for dot).
  'damage-dealt': { amount: number; source: 'primary' | 'explosion' | 'dot'; signature: string }
  'upgrade-bundle': { x: number; y: number; bundleDropChance: number; forcedRarity?: number }
  'request-ability-state': void  // HUD polls; MainScene answers with the slots below
  // `bindingCount` is every registered ability, not just the owned ones: the
  // mobile pads are laid out in fixed slots, so their extent has to be known
  // before the player owns them all.
  'ability-state-update': { slots: AbilitySlotState[]; bindingCount: number }
  'activate-ability': string  // HUD ability card tapped (mobile); id of the ability to fire
  'request-buff-state': void  // HUD polls; MainScene answers with the player's active buffs
  'buff-state-update': BuffSlotState[]
  'keybinds-changed': void  // Keybinds.ts wrote new bindings; MainScene rebinds keys
  'render-quality-changed': void  // SettingsPanel; MainScene resizes the canvas
  'damage-popup': DamagePopupPayload
}

// Floating damage number over the hit entity. Normal hits use x/y directly;
// DoT ticks carry `entity` so the popup can accumulate per entity and float
// from its live position when the total flushes.
export interface DamagePopupPayload {
  amount: number
  target: 'player' | 'enemy'
  dot: boolean
  x: number
  y: number
  entity?: { x: number; y: number; radius: number; scale: number }
}

type EventCallback<T = void> = T extends void ? () => void : (data: T) => void

class GameEventBus {
  private events: Map<string, Function[]> = new Map()

  on<K extends keyof GameEvents>(event: K, callback: EventCallback<GameEvents[K]>): void {
    if (!this.events.has(event)) {
      this.events.set(event, [])
    }
    this.events.get(event)!.push(callback)
  }

  off<K extends keyof GameEvents>(event: K, callback: EventCallback<GameEvents[K]>): void {
    const callbacks = this.events.get(event)
    if (callbacks) {
      const index = callbacks.indexOf(callback)
      if (index > -1) {
        callbacks.splice(index, 1)
      }
    }
  }

  emit<K extends keyof GameEvents>(event: K, ...args: GameEvents[K] extends void ? [] : [GameEvents[K]]): void {
    const callbacks = this.events.get(event)
    if (callbacks) {
      callbacks.forEach(callback => callback(...args))
    }
  }

  removeAllListeners(): void {
    this.events.clear()
  }
}

export const EventBus = new GameEventBus()
