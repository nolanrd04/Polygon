import Phaser from 'phaser'
import { GameManager } from '../core/GameManager'
import { COLORS, WORLD_WIDTH, WORLD_HEIGHT, FIXED_STEP_MS } from '../core/GameConfig'
import { Projectile } from './projectiles/Projectile'
import { Bullet, HomingBullet, ExplosiveBullet, BuckshotBullet } from './projectiles/player_projectiles/Bullet'
import { Laser } from './projectiles/player_projectiles/Laser'
import { Zapper } from './projectiles/player_projectiles/Zapper'
import { Flame } from './projectiles/player_projectiles/Flame'
import { Spinner } from './projectiles/player_projectiles/Spinner'
import { AttackType } from '../data/attackTypes'
import { UpgradeSystem, UpgradeEffectSystem, UpgradeModifierSystem } from '../systems/upgrades'
import { UpgradeTargetID, UpgradeStatID, LightingIntensityID, BuffHostID, BuffStatID, type BuffID } from '../data/ID'
import type { AddBuffOptions, BuffHost } from '../buffs/Buff'
import { BuffContainer } from '../buffs/BuffContainer'
import { BuffStats } from '../buffs/BuffStats'
import type { Enemy } from './enemies/Enemy'
import { TextureGenerator } from '../utils/TextureGenerator'
import { LightingSystem } from '../systems/LightingSystem'
import { waveValidation } from '../services/WaveValidation'
import { getDefaultVolume } from '../core/AudioRegistry'
import { EventBus } from '../core/EventBus'

/**
 * The player character - a polygon that can move and shoot projectiles.
 */
export class Player extends Phaser.GameObjects.Container implements BuffHost {
  // ============================================================
  // STATS - Player attributes
  // ============================================================

  /** Number of sides on the player's polygon (3 = triangle, 4 = square, etc.) */
  sides: number = 3

  /** Size of the player in pixels (radius of the polygon) */
  radius: number = 25

  /** The type of projectile this player shoots */
  attackType: AttackType

  /**
   * Collision radius multiplier relative to visual radius.
   * Scales from 0.65 (3 sides) to 1.0 (8+ sides)
   */
  get hitboxSize(): number {
    const minSides = 3
    const maxSides = 8
    const minHitbox = 0.65
    const maxHitbox = 1.0

    // Clamp sides to range
    const clampedSides = Math.max(minSides, Math.min(maxSides, this.sides))

    // Linear interpolation from 0.65 to 1.0
    const t = (clampedSides - minSides) / (maxSides - minSides)
    return minHitbox + t * (maxHitbox - minHitbox)
  }

  // ============================================================
  // POSITION & MOVEMENT - Updated automatically each frame
  // ============================================================

  /** Current X position on screen (pixels from left edge) */
  positionX: number = 0

  /** Current Y position on screen (pixels from top edge) */
  positionY: number = 0

  /** old position and velocity values */
  oldPositionX: number = 0
  oldPositionY: number = 0
  oldVelocityX: number = 0
  oldVelocityY: number = 0

  /* old position tracking frequency */
  oldTrackingInterval: number = 30 // frames
  oldTrackingCounter: number = 0

  // ============================================================
  // INTERNAL - Used by the game engine
  // ============================================================

  /** The Phaser physics body for collision and movement */
  declare public body: Phaser.Physics.Arcade.Body

  /** The sprite for the player polygon */
  private sprite: Phaser.GameObjects.Sprite

  /** The head indicator sprite (front vertex marker) */
  private headIndicator: Phaser.GameObjects.Sprite

  /** Buff tint currently on the sprite. The texture holds the real color, so no tint is 0xffffff. */
  private appliedTint: number = 0xffffff

  /** All active projectiles fired by this player */
  private projectiles: Projectile[] = []

  /** Phaser group containing all projectile containers (for collision detection) */
  private projectileGroup: Phaser.GameObjects.Group

  /** Timestamp of the last shot (for cooldown tracking) */
  private lastFireTime: number = 0

  /** Reference to active spinner projectile (only one can exist at a time) */
  private activeSpinner: Spinner | null = null

  /** Reference to active flame projectile (continuous effect) */
  private activeFlame: Flame | null = null

  /** Tracks whether the fire sound has already played for the current shoot() call */
  private firedSoundThisShot: boolean = false

  /** Shield state */
  private shielded: boolean = false
  private shieldSprite: Phaser.GameObjects.Sprite | null = null

  /** Dash burst state. Charges, cooldown and the keybind live in
   *  AbilitySystem; what's left here is the movement it drives. */
  private isDashing: boolean = false
  private dashEndTime: number = 0
  private dashSpeed: number = 500
  private dashDuration: number = 200 // milliseconds
  private dashDirection: { x: number; y: number } = { x: 0, y: 0 }

  // ============================================================
  // BUFFS - see BUFFS.md
  // ============================================================

  readonly buffHostKind = BuffHostID.Player
  readonly buffs: BuffContainer = new BuffContainer(this)
  readonly buffStats: BuffStats = new BuffStats()

  // ============================================================
  // CONSTRUCTOR
  // ============================================================

  constructor(scene: Phaser.Scene, x: number, y: number, attackType: AttackType = 'bullet') {
    super(scene, x, y)

    this.attackType = attackType
    this.positionX = x
    this.positionY = y

    // Create initial sprites (will be replaced in Draw())
    const stats = GameManager.getPlayerStats()
    this.sides = stats.polygonSides

    // Generate polygon texture with actual player color (no tinting needed)
    const polygonTexture = TextureGenerator.getOrCreatePolygon(scene, {
      sides: this.sides,
      radius: this.radius,
      fillColor: COLORS.player,  // Use actual player color
      fillAlpha: 1.0,
      strokeWidth: 3,
      strokeColor: 0xffffff,  // White stroke
      strokeAlpha: 1.0,
      rotation: -Math.PI / 2  // Rotate to point upward
    })

    this.sprite = scene.add.sprite(0, 0, polygonTexture)
    this.sprite.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture
    // Don't use setTint - texture already has correct colors
    this.add(this.sprite)

    // Create head indicator (white circle at front vertex)
    const headTexture = TextureGenerator.getOrCreateCircle(scene, {
      radius: 6,
      fillColor: 0xffffff,
      fillAlpha: 1.0
    })
    this.headIndicator = scene.add.sprite(0, -this.radius, headTexture)  // Position at top (front vertex)
    this.headIndicator.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture
    this.add(this.headIndicator)

    this.projectileGroup = scene.add.group()

    scene.add.existing(this)
    scene.physics.add.existing(this)

    this.body = this.body as Phaser.Physics.Arcade.Body
    const hitboxRadius = this.radius * this.hitboxSize
    this.body.setCircle(hitboxRadius)
    this.body.setOffset(-hitboxRadius, -hitboxRadius)
    this.body.setCollideWorldBounds(true)

    // Render player above enemies and projectiles
    this.setDepth(100)
  }

  // ============================================================
  // DRAWING - How the player looks
  // ============================================================

  /**
   * Draw the player's polygon shape.
   * Called automatically when the player is created or updated.
   */
  Draw(): void {
    const stats = GameManager.getPlayerStats()
    const newSides = stats.polygonSides

    // Only regenerate sprite if sides changed
    if (newSides !== this.sides) {
      this.sides = newSides

      // Generate new polygon texture with actual player color
      const polygonTexture = TextureGenerator.getOrCreatePolygon(this.scene, {
        sides: this.sides,
        radius: this.radius,
        fillColor: COLORS.player,  // Use actual player color
        fillAlpha: 1.0,
        strokeWidth: 3,
        strokeColor: 0xffffff,  // White stroke
        strokeAlpha: 1.0,
        rotation: -Math.PI / 2
      })

      // Replace the sprite
      const oldSprite = this.sprite
      this.sprite = this.scene.add.sprite(0, 0, polygonTexture)
      this.sprite.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture
      // Don't use setTint - texture already has correct colors (buff tint is carried over)
      this.sprite.setTint(this.appliedTint)
      this.add(this.sprite)
      oldSprite.destroy()

      // Update hitbox for new sides
      const hitboxRadius = this.radius * this.hitboxSize
      this.body.setCircle(hitboxRadius)
      this.body.setOffset(-hitboxRadius, -hitboxRadius)
    }
  }

  /**
   * Draw the player with a temporary color (used for damage flash).
   */
  private DrawWithColor(color: number): void {
    // Create temporary texture with the flash color
    const tempTexture = TextureGenerator.getOrCreatePolygon(this.scene, {
      sides: this.sides,
      radius: this.radius,
      fillColor: color,  // Flash color (e.g., red for damage)
      fillAlpha: 1.0,
      strokeWidth: 3,
      strokeColor: 0xffffff,  // Keep white stroke
      strokeAlpha: 1.0,
      rotation: -Math.PI / 2
    })
    this.sprite.setTexture(tempTexture)
  }

  // ============================================================
  // MOVEMENT - How the player moves
  // ============================================================

  /**
   * Move the player in a direction.
   * @param velocityX Horizontal direction (-1 = left, 0 = none, 1 = right)
   * @param velocityY Vertical direction (-1 = up, 0 = none, 1 = down)
   */
  move(velocityX: number, velocityY: number): void {
    const stats = GameManager.getPlayerStats()
    const speed = stats.speed * this.buffStats.apply(BuffStatID.MoveSpeed, 1)

    const magnitude = Math.hypot(velocityX, velocityY)
    if (magnitude > 0) {
      this.body.setVelocity((velocityX / magnitude) * speed, (velocityY / magnitude) * speed)
    } else {
      this.body.setVelocity(0, 0)
    }
  }

  /**
   * Rotate the player to face a target position (usually the mouse cursor).
   * @param targetX X position to face
   * @param targetY Y position to face
   */
  rotateTowards(targetX: number, targetY: number): void {
    const angle = Phaser.Math.Angle.Between(this.x, this.y, targetX, targetY)
    this.rotation = angle + Math.PI / 2
  }

  // ============================================================
  // SHOOTING - How the player attacks
  // ============================================================

  /**
   * Attempt to shoot a projectile towards a target.
   * Respects cooldown - won't fire if cooldown hasn't elapsed.
   * @param targetX X position to shoot towards
   * @param targetY Y position to shoot towards
   */
  shoot(_targetX: number, _targetY: number): void {
    const now = this.scene.time.now

    // Cooldown lives on the projectile class itself (set in SetDefaults()), not on Player,
    // so each variant (e.g. a bullet variant) can define its own fire rate.
    const ProjectileClass = this.getActiveProjectileClass()
    const cooldownProbe = new ProjectileClass()
    cooldownProbe.SetDefaults()
    // The probe takes modifiers too, so cooldown-targeting upgrades (e.g.
    // fast_flash) gate firing — no live projectile exists at this point.
    this.applyUpgradeModifiers(cooldownProbe)
    const fireRate = this.buffStats.apply(BuffStatID.FireRate, 1)
    if (now - this.lastFireTime < cooldownProbe.cooldown / Math.max(0.1, fireRate)) return

    this.lastFireTime = now
    this.firedSoundThisShot = false
    // WAVE VALIDATION: one event per cooldown-gated discharge, distinct from
    // hits.primary (which counts enemies hit - up to sides*pellets*pierce per
    // discharge, not 1:1 with shots fired).
    waveValidation.recordShotFired()

    // Calculate all polygon vertices with their facing angles
    const vertices: { x: number; y: number; angle: number }[] = []
    const angleStep = (Math.PI * 2) / this.sides

    for (let i = 0; i < this.sides; i++) {
      const angle = angleStep * i + this.rotation - Math.PI / 2
      vertices.push({
        x: this.x + Math.cos(angle) * this.radius,
        y: this.y + Math.sin(angle) * this.radius,
        angle: angle // The direction this corner is facing
      })
    }

    // Check for multishot effect
    const multishotCount = 1 + (UpgradeEffectSystem.getEffectValue('multishot') || 0)

    // Spawn projectiles from each vertex
    for (const vertex of vertices) {
      for (let i = 0; i < multishotCount; i++) {
        // Calculate spread angle for multishot
        const spreadAngle = multishotCount > 1 ? ((i - (multishotCount - 1) / 2) * 0.3) : 0

        // Shoot in the direction the corner is facing (not towards mouse)
        const shootAngle = vertex.angle + spreadAngle
        const adjustedTargetX = vertex.x + Math.cos(shootAngle) * 100
        const adjustedTargetY = vertex.y + Math.sin(shootAngle) * 100

        this.spawnProjectile(vertex.x, vertex.y, adjustedTargetX, adjustedTargetY)
      }
    }
  }

  /**
   * Spawn a single projectile with upgrade modifiers applied.
   */
  private spawnProjectile(startX: number, startY: number, targetX: number, targetY: number): void {
    switch (this.attackType) {
      case 'flamer':
        // Flamer is continuous - reuse existing or create new
        if (this.activeFlame && !this.activeFlame.isDestroyed) {
          this.activeFlame.getContainer().x = startX
          this.activeFlame.getContainer().y = startY
          return
        }
        {
          const flameProjectile = this.NewProjectile(Flame, startX, startY, targetX, targetY)
          this.activeFlame = flameProjectile as Flame
        }
        return

      case 'spinner':
        // Spinner is a one-shot AOE - only one can exist at a time
        if (this.activeSpinner && !this.activeSpinner.isDestroyed) {
          return
        }
        {
          const spinnerProjectile = this.NewProjectile(Spinner, startX, startY, targetX, targetY)
          ;(spinnerProjectile as Spinner).pierce = this.sides
          this.activeSpinner = spinnerProjectile as Spinner
        }
        return

      default:
        this.NewProjectile(this.getActiveProjectileClass(), startX, startY, targetX, targetY)
    }
  }

  /**
   * Resolve the projectile class for the player's current attack type (and active variant,
   * for attack types like 'bullet' that support them). Used both to spawn projectiles and,
   * in shoot(), to read the class's own fire-rate cooldown.
   */
  private getActiveProjectileClass(): new () => Projectile {
    switch (this.attackType) {
      case 'bullet': return this.getBulletVariantClass()
      case 'laser': return Laser
      case 'zapper': return Zapper
      case 'flamer': return Flame
      case 'spinner': return Spinner
      default: return Bullet
    }
  }

  /**
   * Create and spawn a projectile with all necessary setup.
   * @param ProjectileClass The projectile constructor to instantiate
   * @param startX Spawn X position
   * @param startY Spawn Y position
   * @param targetX Target X position
   * @param targetY Target Y position
   * @returns The created projectile instance
   */
  private NewProjectile(
    ProjectileClass: new () => Projectile,
    startX: number,
    startY: number,
    targetX: number,
    targetY: number
  ): Projectile {
    // Create instance
    const projectile = new ProjectileClass()

    // Set default stats
    projectile.SetDefaults()

    // play sound once per shoot() call so multishot/multi-vertex fires don't stack sounds
    if (projectile.spawnSound && !this.firedSoundThisShot) {
      this.scene.sound.play(projectile.spawnSound, { volume: getDefaultVolume(projectile.spawnSound) })
      this.firedSoundThisShot = true
    }

    // Apply upgrade modifiers (player-specific)
    this.applyUpgradeModifiers(projectile)

    // Use centralized spawn method with owner='player'. That path is what registers
    // the projectile for tracking (MainScene.spawnProjectile -> this.addProjectile),
    // so do NOT push it here as well - a projectile in the list twice gets _update()
    // called twice a frame, which doubles AI() ticks and the perf overlay's count.
    const scene = this.scene as any
    scene.spawnProjectile(projectile, startX, startY, targetX, targetY, 'player', 0)

    // console.log('Projectile damage after modifiers:', projectile.damage)

    return projectile
  }

  /**
   * Get the appropriate bullet variant class based on active upgrades.
   */
  private getBulletVariantClass(): new () => Projectile {
    const variant = UpgradeSystem.getVariant(UpgradeTargetID.Bullet)

    switch (variant) {
      case 'HomingBullet':
        return HomingBullet
      case 'ExplosiveBullet':
        return ExplosiveBullet
      case 'BuckshotBullet':
        return BuckshotBullet
      default:
        return Bullet
    }
  }

  /**
   * Apply all active upgrade modifiers to a projectile.
   */
  private applyUpgradeModifiers(projectile: Projectile): void {
    // AttackType strings ('bullet' | 'laser' | ...) match their UpgradeTargetID
    // values, so equipped-attack upgrades can target either name.
    const target = this.attackType as unknown as UpgradeTargetID

    // Generic: applies every modifier registered for this target whose stat
    // name is a numeric field on the projectile — new moddable fields need no
    // change here (see UpgradeModifierSystem.applyTo).
    UpgradeModifierSystem.applyTo(target, projectile)

    // Only the universal "attack"-target damage pool (damage_*) is applied
    // here; the equipped-attack pool landed in applyTo above. From here on,
    // the projectile's own damage is final from this point on. Secondary
    // projectiles a hit spawns (e.g. BulletExplosion) never go through this
    // path and never read this value; they resolve their own damage
    // entirely through their own upgrade hooks. This is what lets
    // CollisionManager treat every projectile uniformly at hit time instead
    // of needing to know which kind of projectile it's looking at.
    projectile.damage = UpgradeModifierSystem.applyModifiers(UpgradeTargetID.Attack, UpgradeStatID.Damage, projectile.damage)
  }

  // ============================================================
  // DAMAGE - How the player takes damage
  // ============================================================

  /**
   * Deal damage to the player.
   * Triggers a visual flash and updates GameManager.
   * @param amount Amount of damage to deal
   * @param source The enemy that dealt it (melee contact only) — handed to
   *   upgrade hooks like Thorns; undefined for projectile hits
   */
  takeDamage(amount: number, source?: Enemy): void {
    // Check if shielded
    if (this.shielded) {
      return // No damage when shielded
    }

    // Let owned upgrades mutate the incoming damage (armor, fragility, thorns)
    const damage = { amount }
    UpgradeSystem.dispatchModifyPlayerHurt(damage, source)
    this.buffs.dispatchModifyPlayerHurt(this, damage, source)
    const modifiedAmount = damage.amount * this.buffStats.apply(BuffStatID.DamageTaken, 1)

    GameManager.takeDamage(modifiedAmount)

    // Track damage for perfect wave detection
    waveValidation.recordDamageTaken(modifiedAmount)

    if (modifiedAmount > 0) {
      EventBus.emit('damage-popup', {
        amount: modifiedAmount,
        target: 'player',
        dot: false,
        x: this.x,
        y: this.y - this.radius * this.scale - 6,
      })
    }

    // Flash red
    this.DrawWithColor(0xff0000)
    this.scene.time.delayedCall(100, () => {
      // Restore original player color texture
      const originalTexture = TextureGenerator.getOrCreatePolygon(this.scene, {
        sides: this.sides,
        radius: this.radius,
        fillColor: COLORS.player,
        fillAlpha: 1.0,
        strokeWidth: 3,
        strokeColor: 0xffffff,
        strokeAlpha: 1.0,
        rotation: -Math.PI / 2
      })
      this.sprite.setTexture(originalTexture)
    })

    this.scene.sound.play('player_hurt', { volume: getDefaultVolume('player_hurt') })
  }

  // ============================================================
  // BUFFS
  // ============================================================

  /**
   * Apply a buff for `ms` milliseconds. False if refused (wrong host, unknown id).
   * `options` override the def's stacking rule and stat values for this one application.
   */
  AddBuff(id: BuffID, ms: number, options?: AddBuffOptions): boolean {
    return this.buffs.add(id, ms, options)
  }

  HasBuff(id: BuffID): boolean {
    return this.buffs.has(id)
  }

  ClearBuff(id: BuffID): boolean {
    return this.buffs.remove(id)
  }

  /** Remaining time in ms, 0 if not active. */
  GetBuffTime(id: BuffID): number {
    return this.buffs.getTimeLeft(id)
  }

  /**
   * @internal Ticks buffs, then applies their life regen. Buff damage skips
   * upgrade armor, the shield and the hurt flash/sound (it lands every tick),
   * but still counts as damage taken for wave validation.
   */
  _updateBuffs(): void {
    this.buffs.update()

    const tint = this.buffs.tint(0xffffff)
    if (tint !== this.appliedTint) {
      this.sprite.setTint(tint)
      this.appliedTint = tint
    }

    const perTick = this.buffStats.apply(BuffStatID.LifeRegen) * (FIXED_STEP_MS / 1000)
    if (perTick > 0) {
      GameManager.heal(perTick)
    } else if (perTick < 0) {
      GameManager.takeDamage(-perTick)
      waveValidation.recordDamageTaken(-perTick)
      EventBus.emit('damage-popup', { amount: -perTick, target: 'player', dot: true, x: this.x, y: this.y, entity: this })
    }
  }

  /**
   * Raise the shield, consuming one charge. Returns false when it can't be
   * raised (already up, or no charges left) so AbilitySystem knows the
   * activation was declined.
   */
  activateShield(): boolean {
    if (this.shielded) return false

    // Check if we have shield charges
    const shieldCharges = UpgradeEffectSystem.getEffectValue('shield')
    if (shieldCharges <= 0) return false

    // Consume one shield charge
    UpgradeEffectSystem.addEffect('shield', -1)

    this.shielded = true

    this.scene.sound.play('player_shield_up', { volume: getDefaultVolume('player_shield_up') })

    // Create shield visual using sprite
    const shieldTexture = TextureGenerator.getOrCreateCircle(this.scene, {
      radius: this.radius + 10,
      fillColor: 0x00ffff,
      fillAlpha: 0.2,
      strokeWidth: 3,
      strokeColor: 0x00ffff,
      strokeAlpha: 0.8
    })
    this.shieldSprite = this.scene.add.sprite(0, 0, shieldTexture)
    this.shieldSprite.setScale(TextureGenerator.getDisplayScale())  // Scale down high-res texture
    this.add(this.shieldSprite)

    // Deactivate after 3 seconds
    this.scene.time.delayedCall(3000, () => {
      this.deactivateShield()
    })

    return true
  }

  /**
   * Deactivate shield.
   */
  private deactivateShield(): void {
    this.shielded = false
    if (this.shieldSprite) {
      this.shieldSprite.destroy()
      this.shieldSprite = null
    }
  }

  // ============================================================
  // UPDATE - Called every frame
  // ============================================================

  /**
   * Update the player and all projectiles.
   * Called automatically every frame by the scene.
   */
  update(): void {
    // Sync position
    this.positionX = this.x
    this.positionY = this.y

    // The player is the main light source. Brightness and reach are independent
    // knobs now: intensity is how hard the centre glows, radius how far it carries.
    LightingSystem.AddLight(this.x, this.y, COLORS.player, LightingIntensityID.Player)

    // Update dash state
    this.updateDash()

    // Update spinner to follow player position
    if (this.activeSpinner && !this.activeSpinner.isDestroyed) {
      this.activeSpinner.followPlayer(this.x, this.y)
    }

    // Update all projectiles and clean up destroyed ones
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i]

      if (proj.isDestroyed || proj._isOutOfBounds(WORLD_WIDTH, WORLD_HEIGHT)) {
        if (!proj.isDestroyed) proj._destroy()
        this.projectiles.splice(i, 1)

        // Clear special projectile references
        if (proj === this.activeSpinner) this.activeSpinner = null
        if (proj === this.activeFlame) this.activeFlame = null
      } else {
        proj._update()
      }
    }

    this.buffs.dispatchDrawPlayer(this)
  }

  /**
   * Update dash state and continue dashing if active.
   */
  private updateDash(): void {
    // Check if currently dashing
    if (this.isDashing) {
      if (this.scene.time.now >= this.dashEndTime) {
        // Dash ended
        this.isDashing = false
        this.body.setVelocity(0, 0)
      } else {
        // Continue dash in the saved direction with modified speed
        const modifiedSpeed = this.getModifiedDashSpeed()
        this.body.setVelocity(
          this.dashDirection.x * modifiedSpeed,
          this.dashDirection.y * modifiedSpeed
        )
      }
    }
  }

  /**
   * Get the effective dash speed including upgrade modifiers.
   */
  private getModifiedDashSpeed(): number {
    return UpgradeModifierSystem.applyModifiers(UpgradeTargetID.Player, UpgradeStatID.DashSpeed, this.dashSpeed)
  }

  /**
   * Fire off a dash burst in the direction of travel (or of facing, when
   * standing still). Ownership and charge availability are AbilitySystem's
   * job — by the time this runs, the dash is paid for.
   */
  performDash(): boolean {
    const now = this.scene.time.now

    // play dash sound
    this.scene.sound.play('player_dash', { volume: getDefaultVolume('player_dash') })

    // Get current velocity direction or use rotation direction
    const velocityMagnitude = Phaser.Math.Distance.Between(0, 0, this.body.velocity.x, this.body.velocity.y)
    if (velocityMagnitude > 0) {
      // Dash in the direction of current movement
      this.dashDirection.x = this.body.velocity.x / velocityMagnitude
      this.dashDirection.y = this.body.velocity.y / velocityMagnitude
    } else {
      // Dash in the direction the player is facing (rotation)
      this.dashDirection.x = Math.cos(this.rotation - Math.PI / 2)
      this.dashDirection.y = Math.sin(this.rotation - Math.PI / 2)
    }

    // Start dash
    this.isDashing = true
    this.dashEndTime = now + this.dashDuration

    // Apply dash velocity with modified speed
    const modifiedSpeed = this.getModifiedDashSpeed()
    this.body.setVelocity(
      this.dashDirection.x * modifiedSpeed,
      this.dashDirection.y * modifiedSpeed
    )

    return true
  }

  // ============================================================
  // GETTERS - Access player state
  // ============================================================

  /** Get all active projectiles fired by this player */
  getProjectiles(): Projectile[] {
    return this.projectiles
  }

  /**
   * Register a projectile for update tracking. Called by MainScene.spawnProjectile for
   * every player-owned projectile - that is the single registration point, including for
   * projectiles spawned by other projectiles (BulletExplosion, buckshot pellets). Callers
   * of scene.spawnProjectile must not also push into the list themselves.
   */
  addProjectile(projectile: Projectile): void {
    this.projectiles.push(projectile)
  }

  /** Get the Phaser group containing all projectile containers (for collision detection) */
  getProjectileGroup(): Phaser.GameObjects.Group {
    return this.projectileGroup
  }

  /** Get the current attack type */
  getAttackType(): AttackType {
    return this.attackType
  }

  /** Get the player's radius in pixels */
  getRadius(): number {
    return this.radius
  }

  /** Get the number of sides on the player's polygon */
  getSides(): number {
    return this.sides
  }

  /** Clear all projectiles (called at end of round) */
  clearProjectiles(): void {
    for (const proj of this.projectiles) {
      if (!proj.isDestroyed) {
        proj._destroy()
      }
    }
    this.projectiles = []
    this.activeSpinner = null
    this.activeFlame = null
    this.projectileGroup.clear(true, true)
  }

  // ============================================================
  // UTILITY - Helper methods
  // ============================================================

  /**
   * Redraw the player polygon.
   * Call this after changing the number of sides.
   */
  updatePolygon(): void {
    this.Draw()

    // Update physics body hitbox to match new hitboxSize (which scales with sides)
    const hitboxRadius = this.radius * this.hitboxSize
    this.body.setCircle(hitboxRadius)
    this.body.setOffset(-hitboxRadius, -hitboxRadius)
  }
}
