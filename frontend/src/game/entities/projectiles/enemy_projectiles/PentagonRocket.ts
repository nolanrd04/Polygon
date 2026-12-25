import { Projectile } from '../Projectile'
import { SoundID, LightingIntensityID } from '../../../data/ID'
import { TextureGenerator } from '../../../utils/TextureGenerator'
import { getDefaultVolume } from '../../../core/AudioRegistry'
import { Particle } from '../../particles/Particle'
import { SparkParticle, SmokeParticle } from '../../particles/BasicParticles'
import { LightingSystem } from '../../../systems/LightingSystem'

/**
 * Enemy rocket fired by the Pentagon. Deals its damage on direct hit, then
 * spawns a RocketExplosion at the impact point for AOE damage. Ported from
 * the player's ExplosiveBullet (player_projectiles/Bullet.ts), with the
 * player-only pieces removed: no ricochet upgrade check, no explosion
 * upgrade hooks, and the explosion spawns with owner 'enemy'.
 */
export class PentagonRocket extends Projectile {
  private particleTimer: number = 0
  /** Tick of the last explosion, used to collapse collide+death into one. */
  private lastExplosionTime: number = -1
  private glowSprite1?: Phaser.GameObjects.Sprite
  private glowSprite2?: Phaser.GameObjects.Sprite
  private whiteCoreSprite?: Phaser.GameObjects.Sprite

  SetDefaults(): void {
    this.damage = 10
    this.speed = 600
    this.size = 7
    this.pierce = 1
    this.color = 0xff7d03
    this.knockback = 75
    this.hitEnemyCooldown = 250
    this.cooldown = 300
    this.timeLeft = 1250
    // this.spawnSound = SoundID.PentagonMissle
  }

  AI(): void {
    if (this.particleTimer % 4 === 0) {
      let color: number = this.color
      let colorNum = Phaser.Math.Between(0, 2)
      if (colorNum === 0)
      {
        color = 0xffff00
      }

      Particle.NewParticle(SparkParticle, this.positionX + Phaser.Math.Between(-10, 10), this.positionY + Phaser.Math.Between(-10, 10), 0, 0, {
        timeLeft: 300,
        color: color,
        rotation: this.rotation,
        radius: 1.5,
      })
    }
    if (this.particleTimer % 8 === 0) {
      Particle.NewParticle(SmokeParticle, this.positionX, this.positionY, this.velocityX * 0.5, this.velocityY * 0.5, {
        timeLeft: 400,
        color: 0x555555,
        rotation: this.rotation,
        radius: 5.5,
      })
    }

    this.particleTimer++
  }

  /**
   * Spawns the explosion, at most once per tick. A collision that kills the
   * rocket runs its hit hook and then _destroy() -> OnKill() in the same
   * frame, so without this guard that single event would explode twice.
   * Deaths on a later tick (timeLeft expiry, off-screen) still get their own
   * explosion.
   */
  private spawnExplosion(): void {
    if (this.scene.time.now === this.lastExplosionTime) return
    this.lastExplosionTime = this.scene.time.now

    const scene = this.scene as Phaser.Scene & { spawnProjectile: Function }
    const explosion = new RocketExplosion()
    explosion.SetDefaults()
    // Scale explosion damage to match the rocket's scaled damage.
    explosion.damage = this.damage

    // all sound calls should have this check to prevent "sound stacking"
    //
    if (this.scene.sound.isPlaying(SoundID.Explosion))
    {
      this.scene.sound.stopByKey(SoundID.Explosion)
    }
    this.scene.sound.play(SoundID.Explosion, { volume: getDefaultVolume(SoundID.Explosion) })
    //

    scene.spawnProjectile(explosion, this.positionX, this.positionY, this.positionX, this.positionY, 'enemy', this.ownerId)
  }

  // Direct hits on the player are applied by CollisionManager automatically;
  // the pierce count then destroys the rocket, and OnKill covers the explosion
  // for player hits, obstacle hits, timeout and despawn alike.
  OnKill(): void {
    this.spawnExplosion()
  }

  OnObstacleCollide(_obstacle?: Phaser.GameObjects.GameObject): boolean {
    this.spawnExplosion()
    return true
  }

  PreDraw(): boolean {
    this.swapToCustomCircle({ fillAlpha: 0.5, radius: this.size * 1.5 })

    if (!this.glowSprite1)
    {
      const circle = TextureGenerator.getOrCreateCircle(this.scene, {
        radius: this.size,
        fillColor: this.color,
        fillAlpha: 1.0
      })

      this.glowSprite1 = this.scene.add.sprite(0, 0, circle)
        .setScale(TextureGenerator.getDisplayScale())
        .setAlpha(0.7)
        .setDepth(-1)
      this.container.addAt(this.glowSprite1, 0) // behind the main sprite
    }

    if (!this.glowSprite2) {
      const circle = TextureGenerator.getOrCreateCircle(this.scene, {
        radius: this.size * 0.7,
        fillColor: this.color,
        fillAlpha: 1.0
      })

      this.glowSprite2 = this.scene.add.sprite(0, 0, circle)
        .setScale(TextureGenerator.getDisplayScale())
        .setAlpha(1)
        .setDepth(-1)
      this.container.addAt(this.glowSprite2, 0) // behind the main sprite
    }

    // Small pure-white core, added last so it sits on top of the main sprite.
    if (!this.whiteCoreSprite) {
      const circle = TextureGenerator.getOrCreateCircle(this.scene, {
        radius: this.size * 0.65,
        fillColor: 0xf2dd80,
        fillAlpha: 1.0
      })

      this.whiteCoreSprite = this.scene.add.sprite(0, 0, circle)
        .setScale(TextureGenerator.getDisplayScale())
        .setAlpha(1)
      this.container.add(this.whiteCoreSprite) // on top of the main sprite
    }
    return false
  }

  PostDraw(): void {
    LightingSystem.AddLight(this.positionX, this.positionY, this.color, LightingIntensityID.Explosion * this.size / 7)
  }
}

/**
 * Stationary AOE explosion. Spawned by PentagonRocket at the impact point,
 * owned by the rocket's enemy. Hits the player once (cooldown is longer than
 * timeLeft), then fades out. Enemy-owned, so none of the player upgrade
 * hooks the player's BulletExplosion runs are applied here.
 */
export class RocketExplosion extends Projectile {
  SetDefaults(): void {
    this.damage = 10
    this.speed = 0
    this.size = 50
    this.pierce = 999999
    this.color = 0xff4400
    this.timeLeft = 200
    this.hitEnemyCooldown = 500 // longer than timeLeft so the player is only hit once
    this.canCutTiles = true
  }

  OnSpawn(): void {
    Particle.Burst(SparkParticle, this.positionX, this.positionY, Phaser.Math.Between(8, 12), {
      randomAngle: true,
      speed: 200,
      speedVariance: 0.2,
      color: this.color,
      timeLeft: 300,
      scale: 0.75,
      radius: Phaser.Math.Between(1.5, 3)
    })
  }

  PreDraw(): boolean {
    this.swapToCustomCircle({ fillAlpha: 0.4 })
    this.sprite.setBlendMode(Phaser.BlendModes.ADD)
    return true
  }

  Draw(): void {
    const elapsed = this.scene.time.now - this.spawnTime
    this.sprite.setAlpha(Math.max(0, 1 - elapsed / this.timeLeft))
  }

  PostDraw(): void {
    LightingSystem.AddLight(this.positionX, this.positionY, this.color, LightingIntensityID.Explosion * (this.size / 7) * this.sprite.alpha)
  }
}
