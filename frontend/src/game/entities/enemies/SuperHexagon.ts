import { Enemy } from './Enemy'
import { TextureGenerator } from '../../utils/TextureGenerator'
import { SuperHexagonProj } from '../projectiles/enemy_projectiles/SuperHexagonProj.ts'
import { BuffID, LightingIntensityID, SoundID } from '../../../game/data/ID.ts'
import { getDefaultVolume } from '../../../game/core/AudioRegistry.ts'
import { LightingSystem } from '../../../game/systems/LightingSystem.ts'
import { Particle, SparkParticle } from '../particles/index.ts'
import { Hexagon } from '../index.ts'

/**
 * Super Hexagon enemy - tanky enemy with shield ability. Shield breaks into close range projectiles when broken.
 * The enemy itself fluctuates in opacity then when the shield is broken it shoots projectiles
 */
export class SuperHexagon extends Enemy {
  static fragmentWeight = 2


  private slowSpeed: number = 32
  

  // Support aura: heartbeat-grants SupportShield (buffs/positive/support_shield.ts) to the
  // nearest other enemies. Re-scanning on a stagger instead of per frame is enough because
  // the buff duration outlasts one missed scan, so stopping the refresh is the whole
  // release path (target leaves range, hex dies). If more range-based abilities appear
  // (homing targeting, other auras), this loop and those should move to one shared spatial
  // hash built per frame in EnemyManager — cell size ~supportRadius, query reads 3x3 cells.
  private supportRadius: number = 300
  private supportCount: number = 6
  private supportScanInterval: number = 250
  private supportBuffDuration: number = 400 // must exceed the scan interval
  private supportScanOffset: number = Phaser.Math.Between(0, 250)
  private lastSupportScanTime: number = 0
  private supportHolders: Enemy[] = []
  private rangeRing: Phaser.GameObjects.Sprite | null = null

  private particleCooldown: number = 125
  private lastParticleTime: number = 0  
  private shielded: boolean = false
  private shieldHealth: number = 0
  private maxShieldHealth: number = 0
  private shieldRechargeDelay: number = 7000 // Time before shield can recharge after breaking
  private lastShieldBreakTime: number = 0
  private shieldSprite: Phaser.GameObjects.Sprite | null = null
  private lastFireTime: number = 0
  private fireCooldown: number = 2000
  private hasOutline: boolean = false

  SetDefaults(): void {
    this.health = 550
    this.speed = 35
    this.damage = 70
    this.sides = 6
    this.radius = 23
    this.color = 0xff00ff
    this.speedCap = 2.5
    this.knockbackResistance = 0.8
    this.bundleDropChance = 0.0 // use difficulty drop chances
  }

  PreAI(): boolean {
    // Activate shield on first spawn only (maxShieldHealth will be 0 on first spawn)
    if (!this.shielded && this.maxShieldHealth === 0) {
      this.activateShield()
    }

    // Support aura runs only while the hex's own shield stands — a broken shield
    // releases all holders instantly (deactivateShield) and stops the heartbeat.
    // PreAI runs even during knockback (AI is gated, PreAI is not), so the
    // heartbeat never stalls out.
    const now = this.scene.time.now
    if (this.shielded && now - this.lastSupportScanTime >= this.supportScanInterval + this.supportScanOffset) {
      this.lastSupportScanTime = now
      this.refreshSupportAura()
    }

    this.slowSpeed = this.speed * 0.5
    return true
  }

  private refreshSupportAura(): void {
    const scene = this.scene as any
    const enemies: Enemy[] = scene.enemyManager?.getEnemies() ?? []
    const r2 = this.supportRadius * this.supportRadius

    const candidates: { enemy: Enemy; d2: number }[] = []
    for (const e of enemies) {
      // Never SuperHexagons or Hexagons (aura can't chain hex-to-hex); already-shielded enemies stay
      // in the candidate list so the heartbeat keeps refreshing them — AddBuff on an
      // existing buff just extends its duration.
      if (e === this || e.isDestroyed || e instanceof SuperHexagon || e instanceof Hexagon) continue
      const dx = e.x - this.x
      const dy = e.y - this.y
      const d2 = dx * dx + dy * dy
      if (d2 <= r2) candidates.push({ enemy: e, d2 })
    }

    candidates.sort((a, b) => a.d2 - b.d2)
    this.supportHolders = candidates.slice(0, this.supportCount).map(c => c.enemy)
    for (const holder of this.supportHolders) {
      holder.AddBuff(BuffID.SupportShield, this.supportBuffDuration)
    }
  }

  private releaseSupportAura(): void {
    for (const e of this.supportHolders) {
      if (!e.isDestroyed) e.ClearBuff(BuffID.SupportShield)
    }
    this.supportHolders = []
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
    if (!this.shielded && this.shieldHealth <= 0 && now - this.lastShieldBreakTime > this.shieldRechargeDelay) 
    {
      this.activateShield()
    }
    //

    // animate shield recharge particles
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
    //

    // fire projectiles
    if (now - this.lastFireTime > this.fireCooldown) 
      {
        this.lastFireTime = now

        const proj = new SuperHexagonProj()
        proj.SetDefaults()
        // Scale explosion damage to match the bullet's scaled damage
        proj.damage = this.damage

        const scene = this.scene as Phaser.Scene & { spawnProjectile: Function }
        scene.spawnProjectile(proj, this.x, this.y, _playerX, _playerY, 'enemy', this.id)

        if (this.scene.sound.isPlaying(SoundID.HexagonLaser))
        {
          this.scene.sound.stopByKey(SoundID.HexagonLaser)
        }
          
        this.scene.sound.play(SoundID.HexagonLaser, { volume:  getDefaultVolume(SoundID.HexagonLaser) })
      }
  }

  // -------- OLD --------- //
  /*
  AI(_playerX: number, _playerY: number): void {
    const now = this.scene.time.now

    // Try to recharge shield if it's broken and cooldown has passed
    if (!this.shielded && this.shieldHealth <= 0 && now - this.lastShieldBreakTime > this.shieldRechargeDelay) 
    {
      this.activateShield()
    }
    else if (!this.shielded && now - this.lastShieldBreakTime <= this.shieldRechargeDelay)
    {
      
          // projectiles OLD
          
          for (let i = 0; i < this.sides; i++) {
          // Calculate angle for this corner
          const cornerAngle = (i / this.sides) * Math.PI * 2 + this.rotation - Math.PI / 2

          // Calculate corner position
          const cornerX = this.x + this.radius * Math.cos(cornerAngle)
          const cornerY = this.y + this.radius * Math.sin(cornerAngle)

          // Calculate target point radially outward from corner
          const shootDistance = 500
          const targetCornerX = cornerX + Math.cos(cornerAngle) * shootDistance
          const targetCornerY = cornerY + Math.sin(cornerAngle) * shootDistance

          // Create and spawn projectile using centralized method
          const proj = new SuperHexagonProj()
          proj.SetDefaults()
          // Scale explosion damage to match the bullet's scaled damage
          proj.damage = this.damage

          const scene = this.scene as Phaser.Scene & { spawnProjectile: Function }
          scene.spawnProjectile(proj, cornerX, cornerY, targetCornerX, targetCornerY, 'enemy', this.id)
          }
          
          // all sound calls should have this check to prevent "sound stacking"
          //
          //
        }
  }*/

  moveTowards(targetX: number, targetY: number): void 
  {
    const now = this.scene.time.now
    if (!this.shielded && now - this.lastShieldBreakTime <= this.shieldRechargeDelay)
    {
      const angle = Phaser.Math.Angle.Between(this.x, this.y, targetX, targetY)
      const targetVelX = Math.cos(angle) * this.slowSpeed
      const targetVelY = Math.sin(angle) * this.slowSpeed

      // Lerp velocity for smooth movement (0.15 = smoothing factor)
      const smoothing = 0.15
      this.velocityX = Phaser.Math.Linear(this.velocityX, targetVelX, smoothing)
      this.velocityY = Phaser.Math.Linear(this.velocityY, targetVelY, smoothing)

      // Lerp rotation for smooth turning
      this.rotation = Phaser.Math.Angle.RotateTo(this.rotation, angle + Math.PI / 2, 0.1)
    }
    else
    {
      super.moveTowards(targetX, targetY)
      return
    }
  }

  /**
   * Emitted here rather than from AI(): Enemy gates AI() on the knockback timer,
   * and lights are immediate-mode, so a light emitted from AI() blinks out for
   * the ~6 frames of every knockback.
   */
  PostDraw(): void {
    LightingSystem.AddLight(this.x, this.y, this.color, LightingIntensityID.Entity * this.radius / 35)
  }

  OnHit(_damage: number, _source: any): boolean {
    if (this.shielded) {
      // Shield absorbs the damage
      this.shieldHealth -= _damage

      if (this.shieldHealth <= 0) {
        // Shield is broken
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

    // Create shield visual as sprite using cached texture
    if (!this.shieldSprite) {
      const shieldTextureKey = TextureGenerator.getOrCreateCircle(this.scene, {
        radius: this.radius + 10,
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

    // Aura range indicator — stroke-only circle at supportRadius, lives as long as the
    // shield does so it reads as "aura active". Container spins, circle doesn't care.
    if (!this.rangeRing) {
      const ringKey = TextureGenerator.getOrCreateCircle(this.scene, {
        radius: this.supportRadius,
        fillColor: 0x00ffff,
        fillAlpha: 0,
        strokeWidth: 2,
        strokeColor: 0x00ffff,
        strokeAlpha: 1.0
      })
      this.rangeRing = this.scene.add.sprite(0, 0, ringKey)
      this.rangeRing.setScale(TextureGenerator.getDisplayScale())
      this.container.add(this.rangeRing)
    }

    this._updateShieldVisual()
  }

  private deactivateShield(): void {
    this.shielded = false
    this.lastShieldBreakTime = this.scene.time.now
    this.releaseSupportAura()

    // Remove shield visual
    if (this.shieldSprite) {
      this.shieldSprite.destroy()
      this.shieldSprite = null
    }

    if (this.rangeRing) {
      this.rangeRing.destroy()
      this.rangeRing = null
    }
  }

  private _updateShieldVisual(): void {
    if (!this.shieldSprite) return

    // Shield opacity based on remaining health
    const shieldPercent = this.shieldHealth / this.maxShieldHealth
    const alpha = 0.3 + (shieldPercent * 0.7) // 0.3 to 1.0

    // Update sprite alpha (no redrawing needed!)
    this.shieldSprite.setAlpha(alpha)
  }

  PreDraw(): boolean {
    // Faint pulse on the aura range ring (PreDraw runs every tick, even in knockback)
    if (this.rangeRing) {
      this.rangeRing.setAlpha(0.12 + 0.08 * Math.sin(this.scene.time.now / 350))
    }

    // become less opac the closer the shield is to breaking
    if (this.shielded && this.shieldHealth > 0) 
    {
      const shieldPercent = this.shieldHealth / this.maxShieldHealth
      const alpha = 0.3 + (shieldPercent * 0.7) // 0.3 to 1.0
      this.sprite.setAlpha(alpha)
    }
    else if (!this.shielded)
    {
        this.sprite.setAlpha(0.3)
    }
    else  
    {
      this.sprite.setAlpha(1.0)
    }
    return true
  }

  Draw(): void {
      super.Draw()
  
      // Create outer outline sprite if it doesn't exist
      if (!this.hasOutline) {
        // Generate outline texture on-demand with larger radius and no fill
        const outlineKey = TextureGenerator.getOrCreatePolygon(this.scene, {
          sides: this.sides,
          radius: this.radius + 6,  // Larger radius for outline effect
          fillColor: 0x000000,
          fillAlpha: 0,  // Transparent fill
          strokeWidth: 2,
          strokeColor: 0xffffff,
          strokeAlpha: 0.8
        })
  
        const outlineSprite = this.scene.add.sprite(0, 0, outlineKey)
        outlineSprite.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture
        this.container.add(outlineSprite)
        this.hasOutline = true
      }
    }
}
