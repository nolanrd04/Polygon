import { Particle, SparkParticle } from '../particles'
import { Enemy } from './Enemy'
// import { FIXED_STEP_MS } from '../../core/GameConfig'
import { LightingSystem } from '../../systems/LightingSystem'
import { PentagonRocket } from '../projectiles/enemy_projectiles/PentagonRocket'
import { SoundID, LightingIntensityID } from '../../data/ID'
import { getDefaultVolume } from '../../core/AudioRegistry'

export class Pentagon extends Enemy {
  static fragmentWeight = 1.5

  // -------- OLD -------- //
  /*
  private teleportX: number = 0
  private teleportY: number = 0
  private hasTeleportLocation: boolean = false
  private minTeleportDistance: number = 150
  private maxTeleportDistance: number = 300
  private teleportTimer: number = 1250 // milliseconds
  private teleportWindUpDuration: number = 300 // milliseconds
  private teleportWindDownDuration: number = 300 // milliseconds
  private teleportStartScale = 0.7
  private isTeleporting: boolean = false
  private teleportStartTime: number = 0
  */
 
  private distanceToPlayer: number = 0
  private lastFireTime: number = 0
  private fireCooldown: number = 1500 // milliseconds
  private particleCooldown: number = 250
  private lastParticleTime: number = 0

  SetDefaults(): void {
    this.health = 250
    this.speed = 45
    this.damage = 80
    this.sides = 5
    this.radius = 20
    this.color = 0xff8b1f
    this.speedCap = 6.5
    this.knockbackResistance = 0.8
    this.bundleDropChance = 0.0 // use difficulty drop chance
    this.speedCap = 1.5
  }

  AI(_playerX: number, _playerY: number): void {
    const now = this.scene.time.now

    // Move Towards player when out of range.
    this.distanceToPlayer = Phaser.Math.Distance.Between(this.x, this.y, _playerX, _playerY)

    if (this.distanceToPlayer <= 450)
    {
      // In range - stop moving and shoot
      this.velocityX = 0
      this.velocityY = 0

      // Check fire cooldown
      if (now - this.lastFireTime >= this.fireCooldown) {
        this.lastFireTime = now

        // One rocket from the center (SuperTriangle fires from each corner;
        // the Pentagon has no corner-launch spread).
        const projectile = new PentagonRocket()
        projectile.SetDefaults()
        // Scale damage based on the enemy's damage stat
        projectile.damage = this.damage * 0.25

        const scene = this.scene as any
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

  // --------------- OLD ----------------- // 
  // -------- CHANGED IN V 0.3.2 --------- //
  /* <---- delete this line to restore old logic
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
      this.teleportTimer = 3000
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
        this.teleportTimer = 3000 // Reset timer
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
  
  PostDraw(): void {
    LightingSystem.AddLight(this.x, this.y, this.color, LightingIntensityID.Entity * this.radius / 35)
  }
}
