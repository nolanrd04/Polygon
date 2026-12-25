import { TextureGenerator } from '../../utils/TextureGenerator'
import { SuperPentagonExplosionDetonation } from '../projectiles/enemy_projectiles/SuperPentagonExplosionDetonation'
import { Enemy } from './Enemy'
import { FIXED_STEP_MS } from '../../core/GameConfig'
import { LightingSystem } from '../../systems/LightingSystem'
import { PentagonRocket } from '../projectiles/enemy_projectiles/PentagonRocket'
import { SoundID, LightingIntensityID } from '../../data/ID'
import { getDefaultVolume } from '../../core/AudioRegistry'
import { Particle, SparkParticle } from '../particles'

export class SuperPentagon extends Enemy {
  static fragmentWeight = 2

  // -------- OLD -------- //
  /*
  private teleportX: number = 0
  private teleportY: number = 0
  private hasTeleportLocation: boolean = false
  private minTeleportDistance: number = 50
  private maxTeleportDistance: number = 250
  private teleportTimer: number = 900 // milliseconds
  private teleportWindUpDuration: number = 100 // milliseconds
  private teleportWindDownDuration: number = 100 // milliseconds
  private teleportStartScale = 0.7
  private isTeleporting: boolean = false
  private teleportStartTime: number = 0
  */
  private hasOutline: boolean = false
  private nearSpeed: number = 250 // close to player? CHARGE! set on spawn
  // private farSpeed: number = 100 // set on spawn
  private static readonly CHARGE_PULSE_COLOR = 0xfcb674
  private chargeBaseColor: number = 0 // SetDefaults color, captured on spawn so the pulse can restore it
  private fireTimer: number = 0
  private fireCooldown: number = 1500 // milliseconds
  private particleCooldown: number = 250
  private lastParticleTime: number = 0
  private inRangeToCharge: number = 250
  private halfLife: number = 1234567890

  SetDefaults(): void {
    this.health = 300
    this.speed = 55
    this.damage = 75
    this.sides = 5
    this.radius = 20
    this.color = 0xff8b1f
    this.speedCap = 2.25
    this.knockbackResistance = 0.5
    this.bundleDropChance = 0.0 // use difficulty drop chance
  }

  OnSpawn(): void {
    // this.farSpeed = this.speed
    this.nearSpeed = this.speed * 2.2
    this.chargeBaseColor = this.color
    this.halfLife = this.health / 2
  }

  AI(_playerX: number, _playerY: number): void 
  {
    const now = this.scene.time.now
    const distance = Phaser.Math.Distance.Between(this.x, this.y, _playerX, _playerY)
    // const now = this.scene.time.now
    if (distance < this.inRangeToCharge || this.health < this.halfLife)
    {
      // Charge at player when close - no shooting while charging
      const angle = Phaser.Math.Angle.Between(this.x, this.y, _playerX, _playerY)
      this.velocityX = Math.cos(angle) * this.nearSpeed
      this.velocityY = Math.sin(angle) * this.nearSpeed

      // Pulse base -> CHARGE_PULSE_COLOR -> base as the charge tell. Drives the
      // sprite tint, the glow and the sparks, so restore it when not charging.
      const pulse = (Math.sin(now * 0.008) + 1) / 2 // ~0.8s round trip
      this.color = SuperPentagon.mixColor(this.chargeBaseColor, SuperPentagon.CHARGE_PULSE_COLOR, pulse)
      this.color = this.chargeBaseColor

      
    }
    else
    {
      // Always move towards player
      this.moveTowards(_playerX, _playerY)

      // Shoot at any distance beyond 200 (Pentagon only fires within 400);
      // the timer only ticks while outside charge range.
      this.fireTimer -= FIXED_STEP_MS
      if (this.fireTimer <= 0) {
        this.fireTimer = this.fireCooldown

        const projectile = new PentagonRocket()
        projectile.SetDefaults()
        // Scale damage based on the enemy's damage stat
        projectile.damage = this.damage * 0.25

        const scene = this.scene as Phaser.Scene & { spawnProjectile: Function }
        scene.spawnProjectile(projectile, this.x, this.y, _playerX, _playerY, 'enemy', this.id)

        // all sound calls should have this check to prevent "sound stacking"
        //
        if (this.scene.sound.isPlaying(SoundID.PentagonMissle))
        {
          this.scene.sound.stopByKey(SoundID.PentagonMissle)
        }
        this.scene.sound.play(SoundID.PentagonMissle, { volume: getDefaultVolume(SoundID.PentagonMissle) })
        //
      }
    }

    // animate some particles
    if (now - this.lastParticleTime >= this.particleCooldown) {
      this.lastParticleTime = now
      Particle.NewParticle(SparkParticle,
        this.x + Phaser.Math.Between(-10, 10),
        this.y + Phaser.Math.Between(-10, 10),
        0,
        -30, // always up
        {
          radius: Phaser.Math.Between(1, 3),
          color: this.color,
          additive: true,
          alpha: Phaser.Math.FloatBetween(0.3, 0.9),
        }
        )
    }
  }
  /** Linear channel blend of two 0xRRGGBB colors, t in 0..1. Allocation-free per tick. */
  private static mixColor(from: number, to: number, t: number): number {
    const r = Math.round(Phaser.Math.Linear((from >> 16) & 0xff, (to >> 16) & 0xff, t))
    const g = Math.round(Phaser.Math.Linear((from >> 8) & 0xff, (to >> 8) & 0xff, t))
    const b = Math.round(Phaser.Math.Linear(from & 0xff, to & 0xff, t))
    return (r << 16) | (g << 8) | b
  }

  PostDraw(): void {
    LightingSystem.AddLight(this.x, this.y, this.color, LightingIntensityID.Entity * this.radius / 35)
  }

  OnDeath(): void {
    const projectile = new SuperPentagonExplosionDetonation()
    projectile.SetDefaults()
    // Scale damage based on enemy's damage stat
    projectile.damage = this.damage

    const scene = this.scene as Phaser.Scene & { spawnProjectile: Function }
    scene.spawnProjectile(projectile, this.x, this.y, 0, 0, 'enemy', this.id)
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


  // ---------------- OLD ----------------- //
  // --------- Changed in v 0.3.2 --------- //
  /* <---- delete this to restore old logic
  AI(_playerX: number, _playerY: number): void
  {
    const distance = Phaser.Math.Distance.Between(this.x, this.y, _playerX, _playerY)
    const now = this.scene.time.now

    // Always move towards player
    this.moveTowards(_playerX, _playerY)

    // Teleport countdown and logic
    if (distance > 200)
    {
      // get teleport location relative to player if not already set
      if (!this.hasTeleportLocation)
      {
        // get random location near the player, within visible range
        const angle = Math.random() * Math.PI * 2
        const teleportDistance = Phaser.Math.Between(this.minTeleportDistance, this.maxTeleportDistance)

        this.teleportX = _playerX + Math.cos(angle) * teleportDistance
        this.teleportY = _playerY + Math.sin(angle) * teleportDistance
        this.hasTeleportLocation = true
      }

      // visualize teleport target location with particles
      for (let i = 0; i < Phaser.Math.Between(3, 6); i++)
      {
        const particleAngle = Phaser.Math.FloatBetween(0, Math.PI * 2)
        const particleDist = this.radius * Math.sqrt(Phaser.Math.FloatBetween(0, 1))

        Particle.NewParticle(SparkParticle,
          this.teleportX + Math.cos(particleAngle) * particleDist,
          this.teleportY + Math.sin(particleAngle) * particleDist,
          0,
          0,
          {
            radius: Phaser.Math.Between(1, 3),
            color: this.color,
            additive: true,
            alpha: Phaser.Math.FloatBetween(0.3, 0.9),
          }
        )
      }

      if (!this.isTeleporting)
      {
        this.teleportTimer -= FIXED_STEP_MS
        if (this.teleportTimer <= 0)
        {
          this.isTeleporting = true
          this.teleportStartTime = now
        }
      }
    }
    else
    {
      // Reset timer when out of range
      this.teleportTimer = 1500
    }

    // Handle teleport animation
    if (this.isTeleporting)
    {
      const teleportElapsed = now - this.teleportStartTime
      const totalTeleportDuration = this.teleportWindUpDuration + this.teleportWindDownDuration

      // Wind up phase - shrink
      if (teleportElapsed < this.teleportWindUpDuration) {
        const windUpProgress = teleportElapsed / this.teleportWindUpDuration
        const targetScale = 1.0 - (windUpProgress * (1.0 - this.teleportStartScale))
        this.container.scale = targetScale
      }
      // Teleport happens at end of wind up
      else if (teleportElapsed >= this.teleportWindUpDuration && teleportElapsed < this.teleportWindUpDuration + 50) {
        this.container.x = this.teleportX
        this.container.y = this.teleportY

        // Reset velocity after teleport
        this.velocityX = 0
        this.velocityY = 0
      }
      // Wind down phase - grow back
      else if (teleportElapsed >= this.teleportWindUpDuration && teleportElapsed < totalTeleportDuration) {
        const windDownProgress = (teleportElapsed - this.teleportWindUpDuration) / this.teleportWindDownDuration
        const targetScale = this.teleportStartScale + (windDownProgress * (1.0 - this.teleportStartScale))
        this.container.scale = targetScale
      }
      // Complete teleport
      else if (teleportElapsed >= totalTeleportDuration) {
        this.container.scale = 1.0
        this.isTeleporting = false
        this.hasTeleportLocation = false
        this.teleportTimer = 1500 // Reset timer
      }
    }
    
  }
  

  /**
   * Emissive glow, sized to the enemy so bigger shapes light more of the room.
   *
   * Uses this.color, not a stored default: the damage flash tints the SPRITE and
   * leaves this.color alone (Enemy.takeDamage), so the light will not strobe white
   * on every hit.
   */
}
