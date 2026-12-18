import { Buff, type BuffDef, type BuffHost } from '../Buff'
import { BuffHostID, BuffID, BuffStatID, RarityID, IconID } from '../../data/ID'
import { TextureGenerator } from '../../utils/TextureGenerator'
import type { Enemy } from '../../entities/enemies/Enemy'

export const SupportShieldDef: BuffDef = {
  id: BuffID.SupportShield,
  name: 'Support Shield',
  description: '-80% damage taken',
  appliesTo: [BuffHostID.Enemy],
  isDebuff: false,
  stacking: false, // two SuperHexagons refresh one slot; values never stack to -96%
  rarity: RarityID.Rare,
  color: 0x00ffff,
  icon: IconID.Shield,
  stats: [{ stat: BuffStatID.DamageTaken, value: -0.8, isMultiplier: true }],
}

/**
 * Heartbeat buff granted by SuperHexagon's support aura: it re-applies this every
 * scan with a duration slightly longer than the scan interval, so the shield simply
 * expires when the aura is lost (target walks out of range, hex dies) — stopping
 * the refresh IS the release path. The ring lives on the host's container, so it
 * follows without per-frame placement.
 */
export class SupportShield extends Buff {
  private ring: Phaser.GameObjects.Sprite | null = null

  onApply(host: BuffHost): void {
    if (host.buffHostKind !== BuffHostID.Enemy) return
    const enemy = host as Enemy
    // scene/container are protected on Enemy; no public accessor exists for buff visuals yet.
    const { scene, container } = enemy as unknown as {
      scene: Phaser.Scene
      container: Phaser.GameObjects.Container
    }

    const key = TextureGenerator.getOrCreateCircle(scene, {
      radius: enemy.radius + 8,
      fillColor: 0x00ffff,
      fillAlpha: 0.08,
      strokeWidth: 2,
      strokeColor: 0x00ffff,
      strokeAlpha: 0.9,
    })
    this.ring = scene.add.sprite(0, 0, key)
    this.ring.setScale(TextureGenerator.getDisplayScale())
    container.add(this.ring)
  }

  onRemove(_host: BuffHost): void {
    // The host's container may already be gone (death destroys buffs and container
    // in sequence); an inactive sprite is already cleaned up by that destroy.
    if (this.ring?.active) this.ring.destroy()
    this.ring = null
  }
}
