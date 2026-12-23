import Phaser from 'phaser'
import { Player } from '../entities/Player'
import { Enemy } from '../entities/enemies/Enemy'
import { EnemyManager } from './EnemyManager'
import { UpgradeSystem, UpgradeModifierSystem } from './upgrades'
import { EventBus } from '../core/EventBus'
import { UpgradeTargetID, UpgradeStatID, BuffStatID } from '../data/ID'
import { awardPlayerKill } from './KillRewards'
import { dispatchProjectileHit } from '../buffs'

export class CollisionManager {
  private scene: Phaser.Scene
  private player: Player
  private enemyManager: EnemyManager
  private obstacles: Phaser.GameObjects.Group | null = null
  private playerDamageCooldown: number = 500 // milliseconds - per-enemy cooldown for melee hits
  private lastProjectileDamageByProjectileId: Map<number, number> = new Map() // Per-projectile cooldown to prevent hitting same enemy multiple times

  constructor(
    scene: Phaser.Scene,
    player: Player,
    enemyManager: EnemyManager,
    obstacles?: Phaser.GameObjects.Group
  ) {
    this.scene = scene
    this.player = player
    this.enemyManager = enemyManager
    this.obstacles = obstacles || null

    this.setupCollisions()
  }

  private setupCollisions(): void {
    // Player Projectile vs Enemy
    this.scene.physics.add.overlap(
      this.player.getProjectileGroup(),
      this.enemyManager.getGroup(),
      this.handleProjectileEnemyCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback
    )

    // Enemy Projectile vs Player
    this.scene.physics.add.overlap(
      this.enemyManager.getEnemyProjectileGroup(),
      this.player,
      this.handleEnemyProjectilePlayerCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback
    )

    // Player vs Enemy (damage overlap)
    this.scene.physics.add.overlap(
      this.player,
      this.enemyManager.getGroup(),
      this.handlePlayerEnemyCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback
    )

    // Player vs Enemy (solid collision - prevents passing through)
    this.scene.physics.add.collider(this.player, this.enemyManager.getGroup())

    // Setup obstacle collisions if obstacles exist
    if (this.obstacles) {
      // Player vs Obstacles
      this.scene.physics.add.collider(this.player, this.obstacles)

      // Player Projectiles vs Obstacles
      this.scene.physics.add.collider(
        this.player.getProjectileGroup(),
        this.obstacles,
        this.handleProjectileObstacleCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback,
        this.processProjectileObstacleCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback
      )

      // Enemy Projectiles vs Obstacles
      this.scene.physics.add.collider(
        this.enemyManager.getEnemyProjectileGroup(),
        this.obstacles,
        this.handleProjectileObstacleCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback,
        this.processProjectileObstacleCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback
      )

      // Enemies vs Obstacles (bosses pass through)
      this.scene.physics.add.collider(
        this.enemyManager.getGroup(),
        this.obstacles,
        undefined,
        this.processEnemyObstacleCollision.bind(this) as Phaser.Types.Physics.Arcade.ArcadePhysicsCallback
      )
    }
  }

  private handleProjectileEnemyCollision(
    projectileContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody,
    enemyContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody
  ): void {
    // Get the actual Projectile and Enemy instances from the containers
    const projContainer = projectileContainer as Phaser.GameObjects.Container
    const enemyContainerObj = enemyContainer as Phaser.GameObjects.Container

    if (!projContainer.active || !enemyContainerObj.active) return

    const projectile = projContainer.getData('projectileInstance') as import('../entities/projectiles/Projectile').Projectile | undefined
    const enemy = enemyContainerObj.getData('enemyInstance') as Enemy

    if (!projectile || !enemy || projectile.isDestroyed || enemy.isDestroyed) return

    // Check if this projectile already hit this enemy (for pierce)
    if (!projectile._canHitEnemy(enemy.id)) return

    this.applyProjectileHit(projectile, enemy)

    // Record hit (handles pierce logic and may destroy projectile)
    projectile._recordHit(enemy.id)
  }

  /**
   * Resolves one landed hit: OnHitNPC veto, damage multiplier, upgrade/buff
   * modify-hit hooks, takeDamage with penetration, wave-validation event,
   * on-hit effects, DoT application, kill award, knockback.
   *
   * Called by the arcade overlap handler and by hitscan projectiles (see
   * Laser), which resolve collisions geometrically and never fire overlap
   * events - hit-level logic belongs here so both paths get it. Pierce
   * bookkeeping (_canHitEnemy/_recordHit) stays per-path with the caller.
   */
  applyProjectileHit(
    projectile: import('../entities/projectiles/Projectile').Projectile,
    enemy: Enemy
  ): void {
    // Check if projectile wants to handle damage
    const shouldApplyCollisionDamage = projectile.OnHitNPC(enemy)

    // Deal damage if projectile allows it
    let killed = false
    if (shouldApplyCollisionDamage) {
      // projectile.damage is already final by the time it reaches here —
      // every projectile resolves its own damage (equipped-attack-specific
      // and/or universal "attack" bonuses) at spawn time, in its own
      // SetDefaults/Player.applyUpgradeModifiers, regardless of how it was
      // spawned. So every projectile is handled uniformly here; nothing in
      // this collision handler needs to know what kind of projectile it is.
      const baseDamage = projectile.damage

      // Let owned upgrades mutate the hit before it lands
      const damage = { amount: baseDamage * projectile.damageMultiplier }
      UpgradeSystem.dispatchModifyHitEnemy(projectile, enemy, damage)
      this.player.buffs.dispatchModifyHitEnemy(projectile, enemy, damage)
      const finalDamage = Math.ceil(damage.amount)

      console.log(`Collision damage: base=${baseDamage}, final=${finalDamage}, penetration=${projectile.penetration}`)
      killed = enemy.takeDamage(finalDamage, undefined, projectile.penetration)
      // Emit damage event for wave validation, tagged with which hit produced
      // it and the buffs it was fired with, so the backend can bound each
      // hit type and buff bucket separately.
      EventBus.emit('damage-dealt', { amount: finalDamage, source: projectile.damageSource, signature: projectile.buffSignature })

      // React to the landed hit (lifesteal, etc.)
      UpgradeSystem.dispatchOnHitEnemy(projectile, enemy, finalDamage)
      this.player.buffs.dispatchOnHitEnemy(projectile, enemy, finalDamage)
      if (!killed) dispatchProjectileHit(projectile, enemy)
    } else {
      console.log('Collision damage skipped (projectile OnHitNPC returned false)')
    }

    if (killed) {
      awardPlayerKill(enemy)
    }

    // Apply knockback to enemy
    if (projectile.knockback > 0) {
      const baseKnockback = projectile.knockback
      const modifiedKnockback = UpgradeModifierSystem.applyModifiers(UpgradeTargetID.Attack, UpgradeStatID.Knockback, baseKnockback)
      const angle = Phaser.Math.Angle.Between(
        projectile.positionX,
        projectile.positionY,
        enemy.x,
        enemy.y
      )
      enemy.applyKnockback(
        Math.cos(angle) * modifiedKnockback,
        Math.sin(angle) * modifiedKnockback
      )
    }
  }

  private handleEnemyProjectilePlayerCollision(
    projectileContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody,
    _playerObj: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody
  ): void {
    // Get the actual Projectile instance from the container
    const projContainer = projectileContainer as Phaser.GameObjects.Container

    if (!projContainer.active) return

    const projectile = projContainer.getData('projectileInstance') as import('../entities/projectiles/Projectile').Projectile | undefined

    if (!projectile || projectile.isDestroyed) return

    // Check per-projectile cooldown (each projectile can only hit once per hitEnemyCooldown)
    const now = this.scene.time.now
    const lastHitTime = this.lastProjectileDamageByProjectileId.get(projectile.id) || 0
    if (now - lastHitTime < projectile.hitEnemyCooldown) return

    // Damage player
    console.log(`Enemy projectile hitting player with damage: ${projectile.damage}`)
    this.player.takeDamage(Math.ceil(projectile.damage * projectile.damageMultiplier))
    this.lastProjectileDamageByProjectileId.set(projectile.id, now)
    projectile.OnHitPlayer(this.player)
    dispatchProjectileHit(projectile, this.player)

    // Only destroy if pierce count is met (use player as enemy ID 0)
    projectile._recordHit(0)

    // Push player away
    const angle = Phaser.Math.Angle.Between(
      projectile.positionX,
      projectile.positionY,
      this.player.x,
      this.player.y
    )

    const pushForce = 150
    this.player.body.setVelocity(
      Math.cos(angle) * pushForce,
      Math.sin(angle) * pushForce
    )
  }

  private handlePlayerEnemyCollision(
    _playerObj: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody,
    enemyContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody
  ): void {
    const enemyContainerObj = enemyContainer as Phaser.GameObjects.Container
    const enemy = enemyContainerObj.getData('enemyInstance') as Enemy

    if (!enemy || enemy.isDestroyed) return

    // Check per-enemy damage cooldown
    const now = this.scene.time.now
    if (now - enemy.lastHitPlayerTime < this.playerDamageCooldown) return

    // Damage player (round up to nearest whole number). The enemy is passed
    // as the hit source so upgrade hooks like Thorns can react to it.
    const damageAmount = Math.ceil(enemy.buffStat(BuffStatID.Damage, enemy.damage))
    this.player.takeDamage(damageAmount, enemy)
    enemy.lastHitPlayerTime = now
    enemy.OnHitPlayer(this.player)

    // Push player away
    const angle = Phaser.Math.Angle.Between(
      enemy.x,
      enemy.y,
      this.player.x,
      this.player.y
    )

    const pushForce = 200
    this.player.body.setVelocity(
      Math.cos(angle) * pushForce,
      Math.sin(angle) * pushForce
    )
  }

  /**
   * ProcessCallback: Determines if collision should happen.
   * Return true to block projectile, false to let it pass through.
   */
  private processProjectileObstacleCollision(
    projectileContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody,
    obstacle: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody
  ): boolean {
    const container = projectileContainer as Phaser.GameObjects.Container
    const projectile = container.getData('projectileInstance') as import('../entities/projectiles/Projectile').Projectile | undefined

    if (!projectile || projectile.isDestroyed) return false

    const obstacleGO = obstacle as Phaser.GameObjects.GameObject

    // Let the projectile react/opt out first - e.g. to ricochet instead of
    // being destroyed. Returning false means it already handled the
    // collision itself, so skip the default pierce/destroy handling below.
    if (!projectile.OnObstacleCollide(obstacleGO)) {
      return false
    }

    // If projectile can cut tiles, let it pass through but count pierce
    if (projectile.canCutTiles) {
      projectile.currentPierceCount++
      if (projectile.currentPierceCount >= projectile.pierce) {
        projectile._destroy()
      }
      return false
    }

    projectile._destroy()
    return false
  }

  /**
   * CollisionCallback: Called when collision actually happens (processCallback returned true).
   * Not used anymore since we destroy in processCallback.
   */
  private handleProjectileObstacleCollision(
    _projectileContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody,
    _obstacle: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody
  ): void {
    // Not needed - destruction handled in processCallback
  }

  /**
   * ProcessCallback for enemy-obstacle collision.
   * Bosses pass through obstacles, regular enemies collide normally.
   */
  private processEnemyObstacleCollision(
    enemyContainer: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody,
    _obstacle: Phaser.Tilemaps.Tile | Phaser.Types.Physics.Arcade.GameObjectWithBody
  ): boolean {
    const enemyContainerObj = enemyContainer as Phaser.GameObjects.Container
    const enemy = enemyContainerObj.getData('enemyInstance') as Enemy

    if (!enemy) return true

    // Boss enemies pass through obstacles
    if (enemy.isBoss) return false

    // Regular enemies collide normally
    return true
  }
}
