import Phaser from 'phaser'
import { EventBus, type DamagePopupPayload } from '../core/EventBus'
import { SETTINGS } from '../core/SettingsStorage'
import { getRenderScale } from '../core/RenderResolution'
import { formatCompactNumber } from '../entities/enemies/Enemy'

const POOL_SIZE = 32
const POPUP_DEPTH = 10000
const FLOAT_DISTANCE = 46
const FLOAT_MS = 750
// DoT lands every fixed step; sum per entity over a window so it reads as one
// small number instead of a firehose of "1"s.
const DOT_FLUSH_MS = 500
// Flush a partial total once the entity has gone quiet this long.
const DOT_STALE_MS = 1500
// Random spawn offset so burst hits don't stack perfectly on one spot.
const JITTER_X = 10
const JITTER_Y = 6

const NORMAL = { fontSize: '12px', strokeThickness: 4, alpha: 1, float: 1, duration: 1 }
const DOT = { fontSize: '12px', strokeThickness: 3, alpha: 0.6, float: 0.7, duration: 0.8 }

const COLORS = { enemy: '#ffffff', player: '#ff5555' }

interface Popup {
  text: Phaser.GameObjects.Text
  tween: Phaser.Tweens.Tween | null
}

interface DotAccumulator {
  amount: number
  target: 'player' | 'enemy'
  entity: { x: number; y: number; radius: number; scale: number }
  lastHit: number
}

/**
 * Floating damage numbers over the hit entity. A fixed pool: during a burst the
 * oldest popup is reused, so lasers and AoE can't pile up text objects.
 * Normal hits pop fully opaque; DoT ticks accumulate per entity and flush as a
 * smaller, semi-transparent total every DOT_FLUSH_MS.
 */
export class DamagePopups {
  private scene: Phaser.Scene
  private pool: Popup[] = []
  private next: number = 0
  private dotTotals: Map<DotAccumulator['entity'], DotAccumulator> = new Map()
  private flushTimer: Phaser.Time.TimerEvent

  private onDamage = (data: DamagePopupPayload) => {
    // Live getter, so the Settings toggle applies mid-game. Checked before the
    // DoT accumulator too: totals must not build up while the feature is off.
    if (!SETTINGS.showDamageNumbers) return
    if (!data.dot || !data.entity) {
      this.show(data.x, data.y, data.amount, false, data.target)
      return
    }
    const acc = this.dotTotals.get(data.entity)
    if (acc) {
      acc.amount += data.amount
      acc.lastHit = this.scene.time.now
    } else {
      this.dotTotals.set(data.entity, {
        amount: data.amount,
        target: data.target,
        entity: data.entity,
        lastHit: this.scene.time.now,
      })
    }
  }

  private flush = () => {
    if (!SETTINGS.showDamageNumbers) {
      this.dotTotals.clear()
      return
    }
    const now = this.scene.time.now
    for (const [entity, acc] of this.dotTotals) {
      if (acc.amount < 1 && now - acc.lastHit < DOT_STALE_MS) continue
      const top = entity.y - entity.radius * entity.scale - 4
      this.show(entity.x, top, acc.amount, true, acc.target)
      this.dotTotals.delete(entity)
    }
  }

  constructor(scene: Phaser.Scene) {
    this.scene = scene
    for (let i = 0; i < POOL_SIZE; i++) {
      const text = scene.add
        .text(0, 0, '', {
          fontFamily: 'Orbitron',
          fontSize: NORMAL.fontSize,
          color: COLORS.enemy,
          stroke: '#000000',
          strokeThickness: NORMAL.strokeThickness,
        })
        .setOrigin(0.5, 1)
        .setDepth(POPUP_DEPTH)
        .setVisible(false)
      this.pool.push({ text, tween: null })
    }
    this.flushTimer = scene.time.addEvent({ delay: DOT_FLUSH_MS, loop: true, callback: this.flush })
    EventBus.on('damage-popup', this.onDamage)
  }

  private show(
    x: number,
    y: number,
    amount: number,
    dot: boolean,
    target: 'player' | 'enemy'
  ): void {
    const popup = this.pool[this.next]
    this.next = (this.next + 1) % POOL_SIZE
    popup.tween?.stop()

    const style = dot ? DOT : NORMAL
    const label = popup.text
    // Pooled labels can outlive a quality change
    if (label.style.resolution !== getRenderScale()) label.setResolution(getRenderScale())
    label.setStyle({ fontSize: style.fontSize, strokeThickness: style.strokeThickness })
    label.setColor(COLORS[target])
    label.setText(formatCompactNumber(amount))
    const startX = x + Phaser.Math.FloatBetween(-JITTER_X, JITTER_X)
    const startY = y + Phaser.Math.FloatBetween(-JITTER_Y, JITTER_Y)
    label.setPosition(startX, startY)
    label.setAlpha(style.alpha).setVisible(true)

    popup.tween = this.scene.tweens.add({
      targets: label,
      y: startY - FLOAT_DISTANCE * style.float,
      alpha: 0,
      duration: FLOAT_MS * style.duration,
      ease: 'Cubic.easeOut',
      onComplete: () => label.setVisible(false),
    })
  }

  destroy(): void {
    EventBus.off('damage-popup', this.onDamage)
    this.flushTimer.remove()
    this.dotTotals.clear()
    for (const popup of this.pool) {
      popup.tween?.stop()
      popup.text.destroy()
    }
    this.pool = []
  }
}
