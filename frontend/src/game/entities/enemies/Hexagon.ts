import { Enemy } from './Enemy'
import { LightingSystem } from '../../systems/LightingSystem'
import { LightingIntensityID } from '../../data/ID'
import { TextureGenerator } from '../../utils/TextureGenerator'
import { Particle, SparkParticle } from '../particles'

/**
 * Hexagon enemy - tanky boss-like enemy with shield ability.
 * Has a health-based shield that blocks damage until depleted.
 */
export class Hexagon extends Enemy {
  static fragmentWeight = 2

  private shielded: boolean = false
  private shieldHealth: number = 0
  private maxShieldHealth: number = 0
  private shieldRechargeDelay: number = 5000 // Time before shield can recharge after breaking
  private lastShieldBreakTime: number = 0
  private shieldSprite: Phaser.GameObjects.Sprite | null = null
  private particleCooldown: number = 125
  private lastParticleTime: number = 0

  SetDefaults(): void {
    this.health = 300
    this.speed = 52
    this.damage = 100
    this.sides = 6
    this.radius = 30
    this.color = 0xff00ff
    this.speedCap = 6.5
    this.knockbackResistance = 0.8
    this.bundleDropChance = 0.0 // use difficulty drop chance
  }

  PreAI(): boolean {
    // Activate shield on first spawn only (maxShieldHealth will be 0 on first spawn)
    if (!this.shielded && this.maxShieldHealth === 0) {
      this.activateShield()
    }
    return true
  }

  applyKnockback(velocityX: number, velocityY: number): void {
    // Shield blocks knockback
    if (this.shielded) {
      return
    }
    super.applyKnockback(velocityX, velocityY)
  }

  AI(_playerX: number, _playerY: number): void {
    const now = this.scene.time.now

    // Try to recharge shield if it's broken and cooldown has passed
    if (!this.shielded && this.shieldHealth <= 0 && now - this.lastShieldBreakTime > this.shieldRechargeDelay) {
      this.activateShield()
    }

    if (!this.shielded && now - this.lastParticleTime >= this.particleCooldown) 
    {
      this.lastParticleTime = now
      Particle.NewParticle(SparkParticle,
              this.x + Phaser.Math.Between(-this.radius, this.radius),
              this.y + Phaser.Math.Between(-this.radius, this.radius),
              0,
              -30, // always up
              {
                radius: Phaser.Math.Between(1, 3),
                color: 0x00ffff,
                additive: true,
                alpha: Phaser.Math.FloatBetween(0.3, 0.9),
              }
      )
    }

  }

  moveTowards(targetX: number, targetY: number): void {

    if (this.shielded) {
      return super.moveTowards(targetX, targetY)
    }
    const angle = Phaser.Math.Angle.Between(this.x, this.y, targetX, targetY)
    const targetVelX = -Math.cos(angle) * this.speed * 1.25
    const targetVelY = -Math.sin(angle) * this.speed * 1.25

    // Lerp velocity for smooth movement (0.15 = smoothing factor)
    const smoothing = 0.15
    this.velocityX = Phaser.Math.Linear(this.velocityX, targetVelX, smoothing)
    this.velocityY = Phaser.Math.Linear(this.velocityY, targetVelY, smoothing)

    // Lerp rotation for smooth turning
    this.rotation = Phaser.Math.Angle.RotateTo(this.rotation, angle + Math.PI / 2, 0.1)
  }

  OnHit(_damage: number, _source: any): boolean {
    if (this.shielded) {
      // Shield absorbs the damage
      this.shieldHealth -= _damage
      console.log(`Hexagon ${this.id} shield hit: ${_damage} damage, shield health: ${this.shieldHealth}/${this.maxShieldHealth}`)

      if (this.shieldHealth <= 0) {
        // Shield is broken
        console.log(`Hexagon ${this.id} shield broken!`)
        this.deactivateShield()
      } else {
        // Shield is still active, update the visual
        this._updateShieldVisual()
      }

      return false // Don't damage the hexagon
    }
    return true // Normal damage
  }

  private activateShield(): void {
    this.shielded = true
    this.maxShieldHealth = this.maxHealth * 0.65
    this.shieldHealth = this.maxShieldHealth
    console.log(`Hexagon ${this.id} shield activated: ${this.shieldHealth} HP`)

    // Create shield visual as sprite using cached texture
    if (!this.shieldSprite) {
      const shieldTextureKey = TextureGenerator.getOrCreateCircle(this.scene, {
        radius: this.radius + 5,
        fillColor: 0x00ffff,
        fillAlpha: 0.2,
        strokeWidth: 3,
        strokeColor: 0x00ffff,
        strokeAlpha: 1.0
      })
      this.shieldSprite = this.scene.add.sprite(0, 0, shieldTextureKey)
      this.shieldSprite.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture
      this.container.add(this.shieldSprite)
    }
    this._updateShieldVisual()
  }

  private deactivateShield(): void {
    this.shielded = false
    this.lastShieldBreakTime = this.scene.time.now

    // Remove shield visual
    if (this.shieldSprite) {
      this.shieldSprite.destroy()
      this.shieldSprite = null
    }
  }

  private _updateShieldVisual(): void {
    if (!this.shieldSprite) return

    // Shield opacity based on remaining health
    const shieldPercent = this.shieldHealth / this.maxShieldHealth
    const alpha = 0.4 + (shieldPercent * 0.4) // 0.4 to 0.8

    // Update sprite alpha (no redrawing needed!)
    this.shieldSprite.setAlpha(alpha)
  }

  /**
   * Emissive glow, sized to the enemy so bigger shapes light more of the room.
   *
   * Uses this.color, not a stored default: the damage flash tints the SPRITE and
   * leaves this.color alone (Enemy.takeDamage), so the light will not strobe white
   * on every hit.
   */
  PostDraw(): void {
    LightingSystem.AddLight(this.x, this.y, this.color, LightingIntensityID.Entity * this.radius / 35)
  }
}
