import Phaser from 'phaser'
import { DEV_SETTINGS, FIXED_STEP_MS } from '../../core/GameConfig'
import { BuffHostID, BuffStatID, type BuffID } from '../../data/ID'
import type { AddBuffOptions, BuffHost } from '../../buffs/Buff'
import type { Player } from '../Player'
import { BuffContainer } from '../../buffs/BuffContainer'
import { BuffStats } from '../../buffs/BuffStats'
import { TextureGenerator } from '../../utils/TextureGenerator'
import { getRenderScale } from '../../core/RenderResolution'
import { EventBus } from '../../core/EventBus'
import { getDefaultVolume } from '../../core/AudioRegistry'
import { Particle } from '../particles/Particle'
import { PolygonParticle } from '../particles/PolygonParticle'
import type { FragmentCounts } from '../../systems/FragmentBudget'

/**
 * Compress a number down to its largest place value with a single decimal digit.
 * 1100 -> "1.1K", 1050 -> "1.0K", 2_500_000 -> "2.5M", 940 -> "940"
 *
 * The decimal is truncated (not rounded) so the displayed value never reads
 * higher than the real one.
 */
export function formatCompactNumber(value: number): string {
  const rounded = Math.ceil(value)

  const units: Array<{ threshold: number; suffix: string }> = [
    { threshold: 1000000000, suffix: 'B' },
    { threshold: 1000000, suffix: 'M' },
    { threshold: 1000, suffix: 'K' }
  ]

  for (const { threshold, suffix } of units) {
    if (rounded >= threshold) {
      // Integer math first to avoid float drift (e.g. 1.1 * 10 = 11.000000000000002)
      const tenths = Math.floor((rounded * 10) / threshold)
      return `${(tenths / 10).toFixed(1)}${suffix}`
    }
  }

  return `${rounded}`
}

/**
 * Base class for all enemies.
 *
 * ============================================================================
 * PERFORMANCE OPTIMIZATION - SPRITE RENDERING
 * ============================================================================
 *
 * This class uses GPU-accelerated sprites instead of CPU-intensive graphics
 * drawing. This provides 50-100x better performance.
 *
 * HOW IT WORKS:
 * - Textures are pre-generated once at game startup (TextureGenerator)
 * - Each enemy uses a sprite that references the cached texture
 * - Color changes use sprite.setTint() (instant, no redraw)
 * - Size changes use sprite.setScale() (instant, no redraw)
 * - Rotation is handled automatically by container
 *
 * CUSTOMIZATION:
 * - Most enemies automatically use sprites (no code changes needed)
 * - For special effects (trails, custom shapes), set:
 *   ```typescript
 *   usesCustomRendering = true
 *   ```
 *   Then override Draw() and it will work like before with Graphics
 *
 * ============================================================================
 * HOW TO CREATE A NEW ENEMY
 * ============================================================================
 *
 * To create a new enemy type, extend this class and override:
 * - SetDefaults() - Define stats like health, speed, damage, sides, color
 * - AI() - Define behavior each frame (optional, default moves toward player)
 * - PreAI() - Run before AI, return false to skip AI (optional)
 * - OnHit() - What happens when taking damage (optional)
 * - OnHitPlayer() - What happens when contact damage lands on the player (optional)
 * - OnDeath() - What happens when killed (optional)
 *
 * DYNAMIC COLOR CHANGES:
 * ```typescript
 * this.color = 0xff0000 // Updates sprite tint automatically
 * ```
 *
 * CUSTOM RENDERING (opt-in for special effects):
 * ```typescript
 * usesCustomRendering = true // Forces Graphics rendering
 * Draw(): void {
 *   this.graphics.clear()
 *   // Your custom drawing code
 * }
 * ```
 */
export abstract class Enemy implements BuffHost {
  /** Share of a wave's fragments vs other classes. Static: the spawn list is planned before enemies exist. */
  static fragmentWeight: number = 1

  // ============ STATS (set these in SetDefaults) ============
  health: number = 50
  maxHealth: number = 50
  speed: number = 60
  damage: number = 10
  defense: number = 0 // how much damage (int) is reduced when hit (see takeDamage's penetration)
  sides: number = 4
  radius: number = 20
  color: number = 0xff0000
  fragments: FragmentCounts | null = null  // Paid on a player kill. Only planned wave spawns hold any (see WaveManager)
  planIndex: number | null = null  // This enemy's slot in the wave plan, reported to the server when it pays
  bundleDropChance: number = 0  // 0 = use difficulty default; override per enemy type
  canDropBundle: boolean = true  // false = never drop bundles, regardless of bundleDropChance
  bundleDropMin: number = 1  // Minimum bundles to drop on death
  bundleDropMax: number = 1  // Maximum bundles to drop on death
  speedCap: number = 2  // Maximum speed multiplier (default 2x)
  scale: number = 1.0  // Visual scale multiplier (0.8 = 80%, 1.0 = 100%, 1.2 = 120%)
  hitboxSize: number = 1.0  // Collision radius multiplier relative to visual radius (0.8 = 80%, 1.0 = 100%)
  knockbackResistance: number = 0  // Knockback resistance (0 = none, 1 = immune)
  /**
   * When true, this enemy shoves OTHER ENEMIES aside on contact, knocking them
   * away along its own velocity, instead of just separating from them.
   *
   * Opt-in, so normal enemies keep bumping and separating as before. The
   * target's own `knockbackResistance` still applies, so a fully resistant
   * enemy (resistance 1) is immune to being barged.
   *
   * Enemy-vs-enemy only - this does nothing to the player.
   */
  knockbackEnemies: boolean = false
  /** Multiplier on the shove velocity when `knockbackEnemies` is true. 1 = shove at exactly this enemy's own speed. */
  knockbackEnemiesStrength: number = 1
  /**
   * When false, this enemy passes straight through other enemies - no
   * separation, and no barge from `knockbackEnemies` in either direction.
   *
   * One side opting out is enough: the pair is skipped if EITHER enemy has
   * this false, since a pass-through enemy cannot be half-solid.
   *
   * Enemy-vs-enemy only - the player and obstacles are unaffected.
   */
  collideWithEnemies: boolean = true
  barWidth: number = 20  // Health bar width
  barHeight: number = 4  // Health bar height
  buffImmune: BuffID[] = []  // Buffs this enemy ignores (e.g. a boss immune to slows)

  // ============ BUFFS (see BUFFS.md) ============
  readonly buffHostKind = BuffHostID.Enemy
  readonly buffs: BuffContainer = new BuffContainer(this)
  readonly buffStats: BuffStats = new BuffStats()

  // ============ RUNTIME STATE ============
  protected scene!: Phaser.Scene
  protected container!: Phaser.GameObjects.Container

  /** Scene access for upgrade hooks (e.g. spawning an explosion on kill). */
  getScene(): Phaser.Scene {
    return this.scene
  }

  /**
   * Main sprite for rendering.
   * ALL enemies use sprites (no Graphics).
   * Override Draw() to customize rendering (multiple sprites, effects, etc.)
   */
  protected sprite!: Phaser.GameObjects.Sprite

  protected healthBar!: Phaser.GameObjects.Graphics
  protected healthText!: Phaser.GameObjects.Text
  /**
   * Health values the label was last built from. Rebuilding the string every
   * tick allocated garbage, and each actual setText() change re-rasterizes the
   * Text's canvas and re-uploads it to the GPU - per enemy, per tick, under
   * constant damage. Compare numbers first (no allocation), then the formatted
   * label, so "7.6K" taking chip damage never touches the texture.
   */
  private labelHealth = NaN
  private labelMaxHealth = NaN
  private labelText = ''
  protected body!: Phaser.Physics.Arcade.Body

  /** Tracks the current color to detect changes for sprite tinting */
  private _previousColor: number = 0

  x: number = 0
  y: number = 0
  

  /** old position and velocity history arrays */
  doOldPositionTracking: boolean = false
  doOldVelocityTracking: boolean = false
  doOldRotationTracking: boolean = false  // NEW: Track rotation for trails

  oldPositionX: number[] = []
  oldPositionY: number[] = []
  oldVelocityX: number[] = []
  oldVelocityY: number[] = []
  oldRotations: number[] = []  // NEW: Store rotation history

  /* old position tracking: count and interval */
  oldTrackingCounter: number = 10 // number of positions to store
  oldTrackingInterval: number = 500 // milliseconds between recordings
  oldTrackingLastTime: number = 0
  velocityX: number = 0
  velocityY: number = 0
  rotation: number = 0

  private _isDestroyed: boolean = false
  private _id: number = 0
  /** Registry id this enemy was spawned as (e.g. 'super_triangle') - set by EnemyManager.spawnEnemy, used for wave-validation death reporting. */
  typeId: string = ''
  isBoss: boolean = false
  private knockbackEndTime: number = 0 // When knockback effect expires
  lastHitPlayerTime: number = 0 // When this enemy last hit the player (for per-enemy damage cooldown)

  // sounds
  hitSound: string = 'enemy_hurt'
  deathSound: string = 'enemy_killed'

  // ============ LIFECYCLE HOOKS (override these) ============

  /**
   * Set the enemy's base stats here.
   *
   * Example:
   * ```
   * SetDefaults() {
   *   this.health = 100
   *   this.speed = 80
   *   this.sides = 5
   *   this.color = 0xff00ff
   * }
   * ```
   */
  abstract SetDefaults(): void

  /**
   * ========================================================================
   * TMODLOADER-STYLE RENDERING HOOKS
   * ========================================================================
   *
   * PreDraw(): Called before Draw(). Return false to skip default rendering.
   * Draw(): Renders the main sprite. Override to customize.
   * PostDraw(): Called after Draw(). Use for trails, effects, outlines.
   */

  /**
   * Called before Draw().
   * Return FALSE to skip the default Draw() call.
   * Use for completely custom rendering or conditional rendering.
   *
   * @example
   * PreDraw(): boolean {
   *   if (this.isInvisible) return false // Don't draw
   *   return true // Continue with Draw()
   * }
   */
  PreDraw(): boolean {
    return true // Always draw by default
  }

  /**
   * Renders the enemy's sprite.
   * Default: Draws sprite with texture based on this.sides, tinted to this.color.
   *
   * Override to customize rendering (multiple sprites, special textures, etc.)
   *
   * @example
   * Draw(): void {
   *   // Draw outline sprite
   *   const outlineKey = TextureGenerator.getPolygonTextureKey(this.sides, false)
   *   const outlineSprite = this.scene.add.sprite(0, 0, `${outlineKey}_outline`)
   *   outlineSprite.setTint(0xffffff)
   *   this.container.add(outlineSprite)
   *
   *   // Call default to draw main sprite
   *   super.Draw()
   * }
   */
  Draw(): void {
    // Default implementation: Update sprite tint if changed
    // Sprite is already created in _spawn, just update it here
    const tint = this.displayColor()
    if (tint !== this._previousColor) {
      this.sprite.setTint(tint)
      this._previousColor = tint
    }

    // Do NOT add outline sprite here - only Super variants get the extra outline
  }

  /**
   * Called after Draw().
   * Use for rendering effects on top: trails, particles, outlines, etc.
   *
   * @example
   * PostDraw(): void {
   *   // Render trail sprites at old positions
   *   TrailRenderer.renderTrail(this.scene, {
   *     positions: this.oldPositionX.map((x, i) => ({ x, y: this.oldPositionY[i] })),
   *     textureKey: 'circle_5',
   *     tint: this.color,
   *     maxAlpha: 0.3
   *   })
   * }
   */
  PostDraw(): void {
    // Default: no post-draw effects
  }

  /**
   * Override this to use a custom outline texture (e.g., for Diamond enemy).
   * Default uses polygon outline based on sides.
   */
  protected getOutlineTextureKey(): string {
    const textureKey = TextureGenerator.getPolygonTextureKey(this.sides, false)
    return `${textureKey}_outline`
  }

  /**
   * Draw the health bar below the enemy.
   */
  private drawHealthBar(_barWidth?: number, _barHeight?: number): void {
    if (this.healthBar) {
      this.healthBar.clear()

      const barWidth = _barWidth ?? this.barWidth
      const barHeight = _barHeight ?? this.barHeight
      
      // Position bar below enemy in world space (not relative to container)
      const barX = this.x - barWidth / 2
      const barY = this.y + this.radius + 10

      // Background (opacity)
      this.healthBar.fillStyle(0xff0000, 0)
      this.healthBar.fillRect(barX, barY, barWidth, barHeight)

      // Health (red)
      const healthPercent = Math.max(0, this.health / this.maxHealth)
      this.healthBar.fillStyle(0xff0000, 1)
      this.healthBar.fillRect(barX, barY, barWidth * healthPercent, barHeight)

      // Border
      this.healthBar.lineStyle(1, 0xffffff, 1)
      this.healthBar.strokeRect(barX, barY, barWidth, barHeight)
    }

    // Update health text position
    if (this.healthText) {
      // Position every tick (cheap transform) so the label follows the enemy;
      // text only when the displayed value changes (see labelHealth).
      this.healthText.setPosition(this.x - 30, this.y + this.radius + 10)
      if (this.health !== this.labelHealth || this.maxHealth !== this.labelMaxHealth) {
        this.labelHealth = this.health
        this.labelMaxHealth = this.maxHealth
        const label = `${formatCompactNumber(this.health)}/${formatCompactNumber(this.maxHealth)}`
        if (label !== this.labelText) {
          this.labelText = label
          this.healthText.setText(label)
        }
      }
    }
  }

  /**
   * Called once after spawn, after position, container, physics body and the
   * first render frame are all set up. Use for spawn-time state like initial
   * distances, spawn effects, or choosing an initial heading.
   */
  OnSpawn(): void {}

  /**
   * Called before AI each frame.
   * Return false to skip the AI() call this frame.
   */
  PreAI(): boolean {
    return true
  }

  /**
   * Called every frame. Define movement/behavior here.
   * Default moves towards player.
   */
  AI(_playerX: number, _playerY: number): void {
    // Default: move towards player (set in update)
  }

  /**
   * Called when this enemy takes damage.
   * Return false to prevent the damage.
   */
  OnHit(_damage: number, _source: any): boolean 
  {
    // all sound calls should have this check to prevent "sound stacking"
    //
    if (this.scene.sound.isPlaying(this.hitSound))
    {
      this.scene.sound.stopByKey(this.hitSound)
    }
    this.scene.sound.play(this.hitSound, { volume: getDefaultVolume(this.hitSound) })
    //
    return true
  }

  /**
   * Called after this enemy's contact damage lands on the player.
   * Use to apply debuffs, e.g. `player.AddBuff(BuffID.OnFire1, 3000)`.
   */
  OnHitPlayer(_player: Player): void {}

  /**
   * Called when this enemy dies.
   * Use for death effects, drops, splitting, etc.
   */
  OnDeath(): void
  {
    // all sound calls should have this check to prevent "sound stacking"
    //
    if (this.scene.sound.isPlaying(this.deathSound))
    {
      this.scene.sound.stopByKey(this.deathSound)
    }
    this.scene.sound.play(this.deathSound, { volume: getDefaultVolume(this.deathSound) })
    //

    for (let i = 0; i < Phaser.Math.Between(this.sides, this.sides + 2); i++) {
      let speed = new Phaser.Math.Vector2(Phaser.Math.Between(150, 250), 0)
      speed.rotate(Phaser.Math.FloatBetween(0, Math.PI * 2))

      Particle.NewParticle(PolygonParticle, this.x, this.y, speed.x, speed.y, {
        color: this.color,
        sides: Phaser.Math.Between(3, this.sides),
        scale: (this.radius / 20) * Phaser.Math.FloatBetween(0.4, 0.6),
      })
    }

  }

  /**
   * Spawns a single upgrade bundle at this enemy's position.
   * @param forcedRarity  0–4 to guarantee a specific rarity tier; omit for a normal random roll.
   * @param offsetX       Optional X offset from the enemy's position.
   * @param offsetY       Optional Y offset from the enemy's position.
   */
  protected dropBundle(forcedRarity?: number, offsetX = 0, offsetY = 0): void {
    EventBus.emit('upgrade-bundle', {
      x: this.x + offsetX,
      y: this.y + offsetY,
      bundleDropChance: this.bundleDropChance,
      forcedRarity,
    })
  }

  /**
   * Called on death to drop upgrade bundles. Override to customize count and rarities.
   * Default: drops bundleDropMin..bundleDropMax bundles, scattered when count > 1.
   */
  DropBundles(): void {
    if (!this.canDropBundle) return

    const count = Phaser.Math.Between(this.bundleDropMin, this.bundleDropMax)
    for (let i = 0; i < count; i++) {
      const offsetX = count > 1 ? (Math.random() - 0.5) * 40 : 0
      const offsetY = count > 1 ? (Math.random() - 0.5) * 40 : 0
      this.dropBundle(undefined, offsetX, offsetY)
    }
  }

  // ============ PUBLIC METHODS ============

  /**
   * Move towards a target position with smooth interpolation.
   */
  moveTowards(targetX: number, targetY: number): void {
    const angle = Phaser.Math.Angle.Between(this.x, this.y, targetX, targetY)
    const targetVelX = Math.cos(angle) * this.speed
    const targetVelY = Math.sin(angle) * this.speed

    // Lerp velocity for smooth movement (0.15 = smoothing factor)
    const smoothing = 0.15
    this.velocityX = Phaser.Math.Linear(this.velocityX, targetVelX, smoothing)
    this.velocityY = Phaser.Math.Linear(this.velocityY, targetVelY, smoothing)

    // Lerp rotation for smooth turning
    this.rotation = Phaser.Math.Angle.RotateTo(this.rotation, angle + Math.PI / 2, 0.1)
  }

  /**
   * Apply knockback to this enemy.
   */
  applyKnockback(velocityX: number, velocityY: number): void {
    // Skip knockback entirely if immune
    if (this.knockbackResistance >= 1) {
      return
    }

    // Apply knockback resistance
    const knockbackMultiplier = 1 - this.knockbackResistance
    this.velocityX = velocityX * knockbackMultiplier
    this.velocityY = velocityY * knockbackMultiplier
    // Prevent AI from immediately overwriting knockback velocity for 100ms
    this.knockbackEndTime = this.scene.time.now + 100
  }

  /**
   * This enemy's armor after a hit's penetration is applied. Never negative,
   * so penetration beyond `defense` is wasted rather than turning into damage.
   */
  effectiveDefense(penetration: number = 0): number {
    return Math.max(0, this.buffStat(BuffStatID.Defense, this.defense) - penetration)
  }

  /*this.velocityX = velocityX * knockbackMultiplier
    this.velocityY = velocityY * knockbackMultiplier
    // Prevent AI from immediately overwriting knockback velocity for 100ms
    this.knockbackEndTime = this.scene.time.now + 100
   */
  /**
   * @param penetration How much of this enemy's `defense` the hit ignores. Armor
   *   is floored at 0, so excess penetration never becomes bonus damage.
   */
  takeDamage(amount: number, source?: any, penetration: number = 0): boolean {
    if (this._isDestroyed) return false
    if (!this.OnHit(amount, source)) {
      return false
    }

    const damage = { amount }
    this.buffTarget.buffs.dispatchModifyEnemyHurt(this, damage)
    const afterArmor = damage.amount - this.effectiveDefense(penetration)
    const effectiveAmount = Math.max(1, afterArmor * this.buffStat(BuffStatID.DamageTaken, 1))
    this.health -= effectiveAmount
    this.drawHealthBar()
    EventBus.emit('damage-popup', {
      amount: effectiveAmount,
      target: 'enemy',
      dot: false,
      x: this.x,
      y: this.y - this.radius * this.scale - 6,
    })

    // Flash white using sprite tint
    this.sprite.setTint(0xffffff)
    this.scene.time.delayedCall(50, () => {
      if (!this._isDestroyed) {
        const tint = this.displayColor()
        this.sprite.setTint(tint)
        this._previousColor = tint // Update tracking
      }
    })

    if (this.health <= 0) {
      this._die()
      return true
    }
    return false
  }

  // ============ BUFFS ============

  /**
   * The enemy buffs actually land on. Multi-part enemies with a shared health
   * pool redirect to the pool's owner (see ArrowHeadPart).
   */
  get buffTarget(): Enemy {
    return this
  }

  /**
   * Apply a buff for `ms` milliseconds. False if refused (wrong host, immune, unknown id).
   * `options` override the def's stacking rule and stat values for this one application.
   */
  AddBuff(id: BuffID, ms: number, options?: AddBuffOptions): boolean {
    return this.buffTarget.buffs.add(id, ms, options)
  }

  HasBuff(id: BuffID): boolean {
    return this.buffTarget.buffs.has(id)
  }

  ClearBuff(id: BuffID): boolean {
    return this.buffTarget.buffs.remove(id)
  }

  /** Remaining time in ms, 0 if not active. */
  GetBuffTime(id: BuffID): number {
    return this.buffTarget.buffs.getTimeLeft(id)
  }

  /** `color` with active buff tints blended in. Never written back to `color`. */
  displayColor(): number {
    return this.buffTarget.buffs.tint(this.color)
  }

  /** A stat after buffs, read from `buffTarget` so worm segments use the head's buffs. */
  buffStat(stat: BuffStatID, base: number): number {
    return this.buffTarget.buffStats.apply(stat, base)
  }

  /**
   * Damage from a debuff. Skips armor, OnHit and the hit flash/sound, which
   * would otherwise fire every tick. Reported as player damage: every enemy
   * DoT today comes from the player's bullets.
   */
  protected takeBuffDamage(amount: number): boolean {
    this.health -= amount
    EventBus.emit('damage-dealt', { amount, source: 'dot', signature: '' })
    EventBus.emit('damage-popup', { amount, target: 'enemy', dot: true, x: this.x, y: this.y, entity: this })
    if (this.health <= 0) {
      this._die()
      return true
    }
    return false
  }

  // ============ INTERNAL METHODS ============

  /**
   * @internal Ticks this enemy's buffs, then applies their life regen.
   * Returns true if buff damage killed it, so the caller can award the kill.
   */
  _updateBuffs(): boolean {
    if (this._isDestroyed) return false
    this.buffs.update()

    const perTick = this.buffStats.apply(BuffStatID.LifeRegen) * (FIXED_STEP_MS / 1000)
    if (perTick > 0) {
      this.health = Math.min(this.maxHealth, this.health + perTick)
    } else if (perTick < 0) {
      return this.takeBuffDamage(-perTick)
    }
    return false
  }

  /** @internal */
  _spawn(scene: Phaser.Scene, x: number, y: number, id: number): Phaser.GameObjects.Container {
    this.scene = scene
    this.x = x
    this.y = y
    this._id = id
    this.maxHealth = this.health  // Set maxHealth AFTER all stat modifications
    this.oldTrackingLastTime = scene.time.now
    this._previousColor = this.color // Track initial color for tint updates

    // Initialize old position/velocity/rotation arrays
    if (this.doOldPositionTracking)
    {
      this.oldPositionX = new Array(this.oldTrackingCounter).fill(x)
      this.oldPositionY = new Array(this.oldTrackingCounter).fill(y)
    }
    if (this.doOldVelocityTracking)
    {
      this.oldVelocityX = new Array(this.oldTrackingCounter).fill(0)
      this.oldVelocityY = new Array(this.oldTrackingCounter).fill(0)
    }
    if (this.doOldRotationTracking)
    {
      this.oldRotations = new Array(this.oldTrackingCounter).fill(0)
    }

    this.container = scene.add.container(x, y)
    this.container.setData('isEnemy', true)
    this.container.setData('enemyInstance', this)

    // ============ CREATE SPRITE (Always) ============
    // All enemies use sprites - generate texture on-demand
    const textureKey = TextureGenerator.getOrCreatePolygon(scene, {
      sides: this.sides,
      radius: this.radius,
      fillColor: 0xd9d9d9,  // Light gray for visible stroke when tinted
      fillAlpha: 1.0,
      strokeWidth: 3,
      strokeColor: 0xffffff,
      strokeAlpha: 1.0
    })
    this.sprite = scene.add.sprite(0, 0, textureKey)
    this.sprite.setTint(this.color) // Apply color via tint
    this.sprite.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture

    this.container.add(this.sprite)

    // Create health bar if enabled in dev settings (added to scene, not container, so it doesn't rotate)
    if (DEV_SETTINGS.showEnemyHealthBar) {
      this.healthBar = scene.add.graphics()
      this.healthBar.setDepth(this.container.depth + 1)  // Render above the enemy
    }

    // Create health text if enabled in dev settings (added to scene, not container, so it doesn't rotate)
    if (DEV_SETTINGS.showEnemyHealthNumber) {
      const healthText = `${formatCompactNumber(this.health)}/${formatCompactNumber(this.maxHealth)}`

      this.healthText = scene.add.text(this.x - 20, this.y + this.radius + 10, healthText, {
        resolution: getRenderScale(),
        fontSize: '12px',
        color: '#ffffff',
        align: 'center'
      })
      this.healthText.setOrigin(0.5, 0.5)
      this.healthText.setDepth(this.container.depth + 1)  // Render above the enemy
    }

    scene.add.existing(this.container)
    scene.physics.add.existing(this.container)

    // Apply scale to container
    this.container.setScale(this.scale)

    this.body = this.container.body as Phaser.Physics.Arcade.Body
    const hitboxRadius = this.radius * this.scale * this.hitboxSize
    this.body.setCircle(hitboxRadius)
    this.body.setOffset(-hitboxRadius, -hitboxRadius)

    // Initial draw (calls PreDraw/Draw/PostDraw)
    this._renderFrame()
    this.drawHealthBar()

    // Everything (position, container, body, first frame) is set up: fire the
    // one-time spawn hook. Mirrors Projectile._spawn -> OnSpawn().
    this.OnSpawn()

    return this.container
  }

  /** @internal */
  _update(playerX: number, playerY: number): void {
    if (this._isDestroyed) return

    this.x = this.container.x
    this.y = this.container.y

    if ((this.doOldPositionTracking || this.doOldVelocityTracking || this.doOldRotationTracking) && this.scene.time.now - this.oldTrackingLastTime >= this.oldTrackingInterval)
    {
      this.oldTrackingLastTime = this.scene.time.now

      if (this.doOldPositionTracking)
      {
        this.oldPositionX.shift()
        this.oldPositionX.push(this.x)

        this.oldPositionY.shift()
        this.oldPositionY.push(this.y)
      }

      if (this.doOldVelocityTracking)
      {
        this.oldVelocityX.shift()
        this.oldVelocityX.push(this.velocityX)

        this.oldVelocityY.shift()
        this.oldVelocityY.push(this.velocityY)
      }

      if (this.doOldRotationTracking)
      {
        this.oldRotations.shift()
        this.oldRotations.push(this.rotation)
      }
    }

    // Only run AI if not in knockback state
    if (this.PreAI() && this.scene.time.now >= this.knockbackEndTime) {
      // Default movement towards player
      this.moveTowards(playerX, playerY)

      // Custom AI
      this.AI(playerX, playerY)
    }

    // Buff speed scales only the body, so AI that writes this.speed/velocity as state is unaffected
    const speedFactor = this.buffStat(BuffStatID.MoveSpeed, 1)
    this.body.setVelocity(this.velocityX * speedFactor, this.velocityY * speedFactor)
    this.container.rotation = this.rotation

    // ============ RENDER FRAME (PreDraw/Draw/PostDraw) ============
    this._renderFrame()

    // Update health bar position (kept upright in world space)
    this.drawHealthBar()
  }

  /**
   * @internal
   * Calls PreDraw/Draw/PostDraw hooks in sequence.
   * This is the tModLoader-style rendering pipeline.
   */
  private _renderFrame(): void {
    // PreDraw: Setup/conditional rendering
    const shouldDraw = this.PreDraw()
    if (!shouldDraw) return

    // Draw: Main sprite rendering
    this.Draw()

    // PostDraw: Effects on top (trails, particles, etc.)
    this.PostDraw()

    this.buffTarget.buffs.dispatchDrawEnemy(this)
  }


  private _die(): void {
    if (this._isDestroyed) return
    this._isDestroyed = true
    this.buffs.clear()

    // Emit event for wave validation tracking. Use the registry id
    // (e.g. 'super_triangle'), not the class name - this.constructor.name
    // ('SuperTriangle') loses the underscore once lowercased downstream in
    // WaveValidation.recordEnemyDeath, silently failing spawn validation for
    // every multi-word enemy type.
    EventBus.emit('enemy-killed', {
      type: this.typeId || this.constructor.name,
      x: this.x,
      y: this.y
    })

    this.OnDeath()

    // Destroy health bar and text
    if (this.healthBar) this.healthBar.destroy()
    if (this.healthText) this.healthText.destroy()

    this.scene.tweens.add({
      targets: this.container,
      alpha: 0,
      scale: 1.5,
      duration: 200,
      onComplete: () => {
        this.container?.destroy()
      }
    })
  }

  /** @internal */
  _destroy(): void {
    if (this._isDestroyed) return
    this._isDestroyed = true
    this.buffs.clear()

    // The bar and text live on the scene, not in the container, so destroying
    // the container alone leaves them on screen forever (_die does the same).
    if (this.healthBar) this.healthBar.destroy()
    if (this.healthText) this.healthText.destroy()

    this.container?.destroy()
  }

  get isDestroyed(): boolean {
    return this._isDestroyed
  }

  /** Who a kill's rewards come from. Parts of a multi-part enemy point at the part that actually died. */
  get rewardTarget(): Enemy {
    return this
  }

  get id(): number {
    return this._id
  }

  getContainer(): Phaser.GameObjects.Container {
    return this.container
  }
}
