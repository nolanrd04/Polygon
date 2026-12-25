import Phaser from 'phaser'
import { Projectile } from '../Projectile'
import type { Enemy } from '../../enemies'
import { COLORS, WORLD_WIDTH, WORLD_HEIGHT } from '../../../core/GameConfig'
import { LightingSystem } from '../../../systems/LightingSystem'
import { UpgradeEffectSystem } from '../../../systems/upgrades'
import { LightingIntensityID, UpgradeEffectID, SoundID } from '../../../data/ID'
import { Particle } from '../../particles/Particle'
import { SparkParticle } from '../../particles/BasicParticles'
import type { MainScene } from '../../../scenes/MainScene'
import { getDefaultVolume } from '../../../../game/core/AudioRegistry'

/** One straight run of beam, in world coords, fading on its own clock. */
interface BeamSegment {
  x1: number
  y1: number
  x2: number
  y2: number
  bornAt: number
  // Only the muzzle segment draws/lights the tail behind the player; index
  // can't be used for that once earlier segments have faded out and dropped.
  fromMuzzle: boolean
}

/**
 * Laser projectile - instant hitscan beam.
 *
 * Doesn't travel. Each cast shoots one ray from the current origin, clipped at
 * the first obstacle, and immediately damages everything the beam touches
 * (nearest-first). With the ricochet effect (Reflection I/II) the beam pauses
 * bounceDelay ms at the obstacle, reflects, and casts again - up to the owned
 * Reflection stacks' total bounces. Enemy hits and obstacle touches draw from
 * ONE shared pierce budget (the terminating obstacle touch costs one too),
 * and all segments share the total range.
 * Each segment fades to 0 and despawns on its own clock; the container keeps
 * the fire angle (the tail seam trick needs it), so segments store world
 * coords and Draw() converts them to local space.
 *
 * The body is disabled, so the arcade overlap path never fires for this
 * container - hits are resolved geometrically and run through
 * scene.collisionManager.applyProjectileHit() to get the same
 * upgrade/buff/wave-validation pipeline as moving projectiles. Pierce
 * bookkeeping is done here by hand: _recordHit() auto-destroys the projectile
 * when pierce is spent, which would pop the beam mid-fade instead of letting
 * the final segment play out.
 */
export class Laser extends Projectile {
  /** How far the laser reaches (total path length shared across segments) */
  range: number = 1600

  /** Thickness of the beam (hit area is widened by half this too) */
  thickness: number = 3

  // Drawn line widths as multiples of thickness. The red core is also the hit
  // width, so what visibly touches the beam gets hit.
  private glowWidthMult: number = 2.5
  private coreWidthMult: number = 1.5
  private whiteWidthMult: number = 0.5

  // The beam is drawn from this far *behind* the muzzle (local -x, toward the
  // polygon center) so the player's shape covers the start and the beam reads
  // as growing out of the ship instead of a flat cut at the corner. Scaled
  // with thickness so the widest Wide Lens still covers the corner: the
  // narrowest shape is the triangle (vertex half-angle 30 deg), so the widest
  // glow half-width needs glowHalf / tan(30) ~ 1.73 * glowHalf of depth.
  // Clamped so the tail never pokes out the far side of the polygon.
  private tailDepthForThickness(): number {
    const glowHalf = (this.thickness * this.glowWidthMult) / 2
    return Math.min(glowHalf * 3.5, 20)
  }

  // Light along the beam: one point light every lightSpacing px, at
  // lightIntensity, fading with the beam. Lights merge by max, so overlap
  // doesn't stack - spacing only needs to be tight enough to read as a line.
  private lightSpacing: number = 24
  private lightIntensity: number = LightingIntensityID.Projectile

  // Distance at which damage has fully fallen to minDamage; enemies past this
  // all take the same minDamage fraction (no further falloff toward `range`).
  private damageRange: number = 400

  // Fraction of full damage left at damageRange (0.3 = 30%).
  private minDamage: number = 0.3

  // Fraction of damage lost per enemy already pierced; multiplicative, so
  // enemy i takes (1 - this)^i (100%, 80%, 64%, ...).
  private pierceDamageReduction: number = 0.2

  // Stop hitting once the pierce multiplier drops below this (0.05 = 5%).
  private minPierceMultiplier: number = 0.05

  // Each segment fades from full alpha to 0 over this, then despawns on its
  // own (removed from the segments list); the projectile's total lifetime is
  // derived from it in OnSpawn() and outlives the last segment silently.
  private segmentFade: number = 250

  // Pause at an obstacle before reflecting, so the bounce reads as the beam
  // charging rather than stalling.
  private bounceDelay: number = 50

  // Reflection charge pool, read from the Ricochet effect total at spawn
  // (each Reflection I/II stack adds its effectValue). The shared pierce
  // budget caps bouncing from the other side; actual bounces = min of the
  // two.
  private bouncesRemaining: number = 0

  private segments: BeamSegment[] = []
  private hasMuzzleSegment: boolean = false
  private dirX: number = 0
  private dirY: number = 0
  private originX: number = 0
  private originY: number = 0
  private pathUsed: number = 0
  private phase: 'casting' | 'waiting' | 'done' = 'done'
  private bounceAt: number = 0
  private pendingObstacleX: number = 0
  private pendingObstacleY: number = 0
  private pendingHitX: number = 0
  private pendingHitY: number = 0

  SetDefaults(): void {
    this.damage = 15
    this.speed = 0 // Instant, doesn't move
    this.size = 3
    this.pierce = 4
    this.color = COLORS.laser
    this.timeLeft = 250 // Overwritten in OnSpawn; segmentFade drives the visuals
    this.cooldown = 750
    this.usesCustomRendering = true // Beam drawn with Graphics, sprite hidden
    this.knockback = 3
    this.spawnSound = SoundID.LaserShot
  }

  OnSpawn(): void {
    // A static hitbox at the muzzle would overlap any enemy standing next to
    // it and deal free damage every cooldown tick. Disable it; the ray below
    // is the collision.
    this.body.enable = false

    this.dirX = Math.cos(this.rotation)
    this.dirY = Math.sin(this.rotation)
    this.originX = this.positionX
    this.originY = this.positionY
    this.segments = []
    this.hasMuzzleSegment = false
    this.pathUsed = 0
    this.currentPierceCount = 0

    this.bouncesRemaining = UpgradeEffectSystem.getEffectValue(UpgradeEffectID.Ricochet)

    // Worst case: every pierce point spent on a bounce, then the final
    // segment fades for segmentFade.
    this.timeLeft = this.segmentFade + (this.bouncesRemaining > 0 ? this.bounceDelay * this.pierce : 0)

    this.phase = 'casting'
    this.castBeam()
  }

  /**
   * Casts one segment from the current origin: clips against obstacles,
   * damages every enemy touching the beam (nearest-first, from the shared
   * pierce budget), then resolves the beam's fate - done, or waiting to
   * bounce. Kept separate from OnSpawn() so both the bounce timer and a
   * future "sustained beam" variant can re-cast from AI() on a tick.
   */
  protected castBeam(): void {
    const scene = this.scene as MainScene

    let beamLength = Math.min(
      this.range - this.pathUsed,
      this.distanceToRectEdge(this.originX, this.originY, this.dirX, this.dirY)
    )
    if (beamLength <= 0 || this.currentPierceCount >= this.pierce) {
      this.phase = 'done'
      return
    }

    const line = new Phaser.Geom.Line(
      this.originX, this.originY,
      this.originX + this.dirX * beamLength,
      this.originY + this.dirY * beamLength
    )

    // Clip at the nearest obstacle the beam touches, remembering which one so
    // a bounce can reflect off it. The obstacle group holds invisible circle
    // hitboxes (static arcade bodies) next to the drawn graphics, which have
    // no body - skip those. Group children lose their concrete type
    // (Graphics | Arc); both carry Transform.
    type ObstacleChild = Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.Transform
    let hitObstacle = false
    let clipX = 0
    let clipY = 0
    for (const obj of scene.mapManager.getObstacles().getChildren() as ObstacleChild[]) {
      const body = obj.body
      if (!(body instanceof Phaser.Physics.Arcade.Body || body instanceof Phaser.Physics.Arcade.StaticBody)) continue
      const radius = body.width / 2 // Body.setCircle makes width = diameter

      const circle = new Phaser.Geom.Circle(obj.x, obj.y, radius)
      if (!Phaser.Geom.Intersects.LineToCircle(line, circle)) continue

      const points = Phaser.Geom.Intersects.GetLineToCircle(line, circle) ?? []
      for (const p of points) {
        const dist = (p.x - this.originX) * this.dirX + (p.y - this.originY) * this.dirY
        if (dist >= 0 && dist < beamLength) {
          beamLength = dist
          hitObstacle = true
          clipX = obj.x
          clipY = obj.y
        }
      }
    }

    line.x2 = this.originX + this.dirX * beamLength
    line.y2 = this.originY + this.dirY * beamLength

    // Everything touching the finished beam gets hit, nearest-first. Enemy
    // hit circles are inflated by half the beam thickness so the hit area
    // matches the drawn beam width. An enemy already hit by an earlier
    // segment can be hit again here; the pierce budget and the compounded
    // pierce reduction below make that re-hit cost a charge and land weaker,
    // so no per-enemy dedup is needed.
    const hits: { enemy: Enemy; dist: number }[] = []
    for (const enemy of scene.enemyManager.getEnemies()) {
      const hitRadius = enemy.radius * enemy.scale * enemy.hitboxSize + (this.thickness * this.coreWidthMult) / 2
      if (!Phaser.Geom.Intersects.LineToCircle(line, new Phaser.Geom.Circle(enemy.x, enemy.y, hitRadius))) continue
      hits.push({
        enemy,
        dist: (enemy.x - this.originX) * this.dirX + (enemy.y - this.originY) * this.dirY,
      })
    }

    hits.sort((a, b) => a.dist - b.dist)
    // Damage is scaled from baseDamage each hit (not from this.damage, which
    // would compound) and restored afterwards. The pierce multiplier runs off
    // the global count, so it keeps compounding across bounced segments.
    // Damage falloff measures cumulative path length - the beam doesn't regain
    // energy at a bounce.
    const baseDamage = this.damage
    const budget = this.pierce - this.currentPierceCount
    let hitCount = 0
    let lastEnd = 0
    for (const { enemy, dist } of hits.slice(0, budget)) {
      const pierceMult = Math.pow(1 - this.pierceDamageReduction, this.currentPierceCount)
      if (pierceMult < this.minPierceMultiplier) break
      const falloff = 1 - (1 - this.minDamage) * Math.min(1, (this.pathUsed + dist) / this.damageRange)
      this.damage = baseDamage * falloff * pierceMult
      scene.collisionManager.applyProjectileHit(this, enemy)
      this.currentPierceCount++
      hitCount++
      lastEnd = dist + enemy.radius * enemy.scale * enemy.hitboxSize
    }
    this.damage = baseDamage

    // Pierce spent with more enemies still in line: the beam ends at the last
    // one it hit instead of drawing on through the rest.
    let endDist = beamLength
    const trimmedByEnemies = hitCount < hits.length
    if (trimmedByEnemies) endDist = Math.min(endDist, lastEnd)

    this.segments.push({
      x1: this.originX,
      y1: this.originY,
      x2: this.originX + this.dirX * endDist,
      y2: this.originY + this.dirY * endDist,
      bornAt: scene.time.now,
      fromMuzzle: !this.hasMuzzleSegment,
    })
    this.hasMuzzleSegment = true
    this.pathUsed += endDist

    // Bounce only when the beam actually reached the obstacle (not trimmed by
    // enemies), a reflection charge is left, and pierce is. The obstacle
    // touch itself costs one pierce, including the one that ends the beam; a
    // touch that ends the beam is not a reflection, so it spends no charge.
    if (
      !trimmedByEnemies &&
      hitObstacle &&
      this.bouncesRemaining > 0 &&
      this.currentPierceCount < this.pierce
    ) {
      this.currentPierceCount++
      this.pendingObstacleX = clipX
      this.pendingObstacleY = clipY
      this.pendingHitX = this.originX + this.dirX * endDist
      this.pendingHitY = this.originY + this.dirY * endDist

      Particle.Burst(SparkParticle, this.pendingHitX, this.pendingHitY, Phaser.Math.Between(3, 5), {
        randomAngle: true,
        speed: 120,
        speedVariance: 0.2,
        color: this.color,
        timeLeft: 300,
        scale: 1,
        radius: 1.5,
      })

      if (this.scene.sound.isPlaying(SoundID.LaserBounce))
      {
        this.scene.sound.stopByKey(SoundID.LaserBounce)
      }
                
      this.scene.sound.play(SoundID.LaserBounce, { volume:  getDefaultVolume(SoundID.LaserBounce) })

      if (this.currentPierceCount >= this.pierce) {
        this.phase = 'done'
        return
      }
      this.bouncesRemaining--
      this.bounceAt = scene.time.now + this.bounceDelay
      this.phase = 'waiting'
      return
    }

    this.phase = 'done'
  }

  /** Reflects the heading off the pending obstacle and casts the next segment. */
  private bounce(): void {
    // Surface normal at the hit point (obstacles are circles). Same math as
    // Projectile.ricochet(), but on a direction vector - the laser has no
    // velocity to reflect.
    const dx = this.pendingHitX - this.pendingObstacleX
    const dy = this.pendingHitY - this.pendingObstacleY
    const len = Math.hypot(dx, dy)
    if (len === 0) {
      this.phase = 'done'
      return
    }
    const nx = dx / len
    const ny = dy / len
    const dot = this.dirX * nx + this.dirY * ny
    this.dirX -= 2 * dot * nx
    this.dirY -= 2 * dot * ny
    // Start 1px off the surface so the new segment doesn't re-clip the circle
    // it just bounced from.
    this.originX = this.pendingHitX + nx
    this.originY = this.pendingHitY + ny
    this.castBeam()
  }

  /** Distance along (dirX, dirY) from (ox, oy) to the world edge */
  private distanceToRectEdge(ox: number, oy: number, dirX: number, dirY: number): number {
    let t = this.range
    if (dirX > 0) t = Math.min(t, (WORLD_WIDTH - ox) / dirX)
    else if (dirX < 0) t = Math.min(t, -ox / dirX)
    if (dirY > 0) t = Math.min(t, (WORLD_HEIGHT - oy) / dirY)
    else if (dirY < 0) t = Math.min(t, -oy / dirY)
    return Math.max(0, t)
  }

  AI(): void {
    // Laser doesn't move - it's instant
    this.velocityX = 0
    this.velocityY = 0

    if (this.phase === 'waiting' && this.scene.time.now >= this.bounceAt) {
      this.phase = 'casting'
      this.bounce()
    }

    // Segments despawn on their own clock: drop every one whose fade is done.
    // All fade at the same rate, so finished ones are always at the front.
    while (this.segments.length > 0 && this.scene.time.now - this.segments[0].bornAt >= this.segmentFade) {
      this.segments.shift()
    }

    // Lights are immediate-mode: re-added every frame for every live segment,
    // each fading on its own clock. Only the first segment lights the tail
    // behind the muzzle.
    for (const seg of this.segments) {
      const progress = Math.min(1, (this.scene.time.now - seg.bornAt) / this.segmentFade)
      const intensity = this.lightIntensity * (1 - progress)
      const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1)
      const ux = len > 0 ? (seg.x2 - seg.x1) / len : 0
      const uy = len > 0 ? (seg.y2 - seg.y1) / len : 0
      for (let d = seg.fromMuzzle ? -this.tailDepthForThickness() : 0; d <= len; d += this.lightSpacing) {
        LightingSystem.AddLight(seg.x1 + ux * d, seg.y1 + uy * d, this.color, intensity)
      }
    }

    // Flare at the impact point while the bounce charges, growing until the
    // reflected segment fires.
    if (this.phase === 'waiting') {
      const t = 1 - (this.bounceAt - this.scene.time.now) / this.bounceDelay
      LightingSystem.AddLight(this.pendingHitX, this.pendingHitY, this.color, this.lightIntensity * (1.5 + 1.5 * t))
    }
  }

  /**
   * Segments are stored in world coords (the container keeps the fire angle
   * so the tail seam keeps working), so convert around the muzzle here. Each
   * segment fades linearly from full alpha to 0 over its own segmentFade and
   * is dropped by AI() when done, so segments vanish independently.
   */
  Draw(): void {
    if (!this.graphics) return
    const rot = -this.rotation
    const cos = Math.cos(rot)
    const sin = Math.sin(rot)
    const tail = this.tailDepthForThickness()

    this.graphics.clear()
    for (const seg of this.segments) {
      const progress = (this.scene.time.now - seg.bornAt) / this.segmentFade
      if (progress >= 1) continue
      const alpha = 1 - progress

      const ax = seg.x1 - this.positionX
      const ay = seg.y1 - this.positionY
      const bx = seg.x2 - this.positionX
      const by = seg.y2 - this.positionY
      let x1 = ax * cos - ay * sin
      const y1 = ax * sin + ay * cos
      const x2 = bx * cos - by * sin
      const y2 = bx * sin + by * cos
      // The muzzle segment starts behind the muzzle so the player's polygon
      // hides the seam; damage/collision still measure from the muzzle.
      if (seg.fromMuzzle) x1 -= tail

      this.graphics.lineStyle(this.thickness * this.glowWidthMult, this.color, 0.65 * alpha)
      this.graphics.lineBetween(x1, y1, x2, y2)
      this.graphics.lineStyle(this.thickness * this.coreWidthMult, 0xf53838, alpha)
      this.graphics.lineBetween(x1, y1, x2, y2)
      this.graphics.lineStyle(this.thickness * this.whiteWidthMult, 0xffffff, alpha)
      this.graphics.lineBetween(x1, y1, x2, y2)

      // Dome cap: filled circles matching each stroke's width, so the line's
      // flat end reads as a rounded beam tip. Applied to every segment end -
      // bounce junctions get a bead, final ends close cleanly. The muzzle end
      // gets none: the tail trick hides it inside the player, and a cap there
      // could poke out behind thin shapes.
      this.graphics.fillStyle(this.color, 0.65 * alpha)
      this.graphics.fillCircle(x2, y2, (this.thickness * this.glowWidthMult) / 2)
      this.graphics.fillStyle(0xf53838, alpha)
      this.graphics.fillCircle(x2, y2, (this.thickness * this.coreWidthMult) / 2)
      this.graphics.fillStyle(0xffffff, alpha)
      this.graphics.fillCircle(x2, y2, (this.thickness * this.whiteWidthMult) / 2)
    }
  }
}
