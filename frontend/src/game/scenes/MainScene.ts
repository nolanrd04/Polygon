import Phaser from 'phaser'
import { Player } from '../entities/Player'
import { EnemyManager } from '../systems/EnemyManager'
import { WaveManager } from '../systems/WaveManager'
import { CollisionManager } from '../systems/CollisionManager'
import { MapManager } from '../systems/MapManager'
import { LightingSystem } from '../systems/LightingSystem'
import { PerfStats, recordPeaks } from '../core/PerfStats'
import { EventBus } from '../core/EventBus'
import { GameManager } from '../core/GameManager'
import { WORLD_WIDTH, WORLD_HEIGHT, resolveCameraZoom, FIXED_STEP_MS, MAX_CATCHUP_STEPS } from '../core/GameConfig'
import { AttackType } from '../data/attackTypes'
import { Projectile } from '../entities/projectiles/Projectile'
import { Particle } from '../entities/particles/Particle'
import { UpgradeSystem } from '../systems/upgrades'
import { validateStatModifierDefs } from '../systems/upgrades/UpgradeDefValidation'
import { TextureGenerator } from '../utils/TextureGenerator'
import { bindRenderResolution, getRenderScale, screenSize } from '../core/RenderResolution'
import { waveValidation } from '../services/WaveValidation'
import { SaveManager } from '../services/SaveManager'
import { getDefaultVolume, pauseBackgroundMusic, resumeBackgroundMusic, preloadAllAudio } from '../core/AudioRegistry'
import { TouchControlManager } from '../systems/TouchControlManager'
import { ScreenSpaceLayer } from '../utils/ScreenSpaceLayer'
import { AbilitySystem } from '../systems/AbilitySystem'
import { DroppedUpgradeBundle } from '../entities/upgrades/DroppedUpgradeBundle'
import type { RarityWeights } from '../systems/difficulty/Difficulty'
import { NormalDifficulty } from '../systems/difficulty/Normal'
import { getAllUpgrades, getUpgrade, getUpgradeEntry } from '../upgrades'
import { RarityID, UpgradeTypeID, BuffStatID, BuffHostID, type BuffID } from '../data/ID'
import { getBuffEntry } from '../buffs'
import { BUNDLE_BUFF_DROPS, rollDrop, type BundleBuffDrop, type BundleBuffRoll, type BundleBuffRollContext } from '../buffs/bundleDrops'
import { awardPlayerKill } from '../systems/KillRewards'
import { FragmentPopups } from '../systems/FragmentPopups'
import { DamagePopups } from '../systems/DamagePopups'
import { planPayment, rollStartingFragments, totalFragments } from '../systems/FragmentBudget'
import { SETTINGS } from '../core/SettingsStorage'
import { MoveAction, getBoundKeys } from '../core/Keybinds'

/**
 * Ambient light level the game is AUTHORED at - the look every light intensity
 * in the codebase was tuned against, and the 100% point of the Brightness
 * setting's multiplier. Changing it rebalances every light at once; the player's
 * Brightness slider is the knob to move instead.
 */
const BASE_AMBIENT = 0.10

export class MainScene extends Phaser.Scene {
  player!: Player
  enemyManager!: EnemyManager
  waveManager!: WaveManager
  collisionManager!: CollisionManager
  mapManager!: MapManager

  /** Phaser keys per movement action, rebuilt by bindMoveKeys() whenever keybinds change. */
  private moveKeys: Record<string, Phaser.Input.Keyboard.Key[]> = {}
  private debugGraphics!: Phaser.GameObjects.Graphics
  private showCollisionBoxes: boolean = false
  private upgradeMenuOpen: boolean = false
  private touchControls!: TouchControlManager
  private fragmentPopups!: FragmentPopups
  private damagePopups!: DamagePopups

  /** Screen-pixel layer for scene-owned HUD text (currently the death message). */
  private screenUI!: ScreenSpaceLayer

  private bundleGroup!: Phaser.GameObjects.Group
  /** Bundle buffs picked up between waves, applied on the next wave-start. */
  private pendingBundleBuffs: BundleBuffRoll[] = []
  private activeBundles: DroppedUpgradeBundle[] = []

  /** Unspent real time owed to the fixed logic step. See FIXED_STEP_MS. */
  private logicAccumulator: number = 0

  constructor() {
    super({ key: 'MainScene' })
  }

  create(): void {

    // -------- INITIALIZATION -------- //
    // Load audio assets
    preloadAllAudio(this)

    // Generate common sprite textures (MUST be done before creating entities)
    TextureGenerator.generateCommonTextures(this)

    // Bind the particle pool to this scene (MUST be after texture generation)
    Particle.Initialize(this)

    // Initialize debug graphics (such as hitbox visuals)
    this.debugGraphics = this.add.graphics()
    this.debugGraphics.setDepth(1000) // Render on top

    // Set up world bounds (larger than camera view for scrolling)
    this.physics.world.setBounds(0, 0, WORLD_WIDTH, WORLD_HEIGHT)
    this.cameras.main.setBounds(0, 0, WORLD_WIDTH, WORLD_HEIGHT)

    // Tile light map. MUST come BEFORE generateMap(), which bakes the map's
    // occluders and self-illumination into it (and Initialize clears both).
    // Tuning lives here: `ambient` is the global light floor - low on purpose,
    // since it is the glowing grid rather than ambient that makes dark areas
    // legible; `airDecay` sets how far lights reach; `exposure` how hard bright
    // centres roll off.
    //
    // `brightness` is the player's Brightness setting, expressed as a multiplier
    // over the authored look: the slider picks an AMBIENT it wants (5%-100%),
    // and dividing by BASE_AMBIENT turns that into the factor that scales
    // ambient and every light in the game together. Handing the slider straight
    // to `ambient` instead would raise the floor without moving the lights and
    // flatten the whole image - see BRIGHTNESS IS NOT AMBIENT in LightingSystem.
    LightingSystem.Initialize(this, {
      ambient: BASE_AMBIENT,
      exposure: 1.0,
      brightness: SETTINGS.brightness / BASE_AMBIENT
    })

    // Initialize map (registers occluders + emissive grid with the light map)
    this.mapManager = new MapManager(this)
    this.mapManager.generateMap()

    // Get selected attack from sessionStorage (set by AttackSelectPage)
    const selectedAttack = (sessionStorage.getItem('selectedAttack') as AttackType) || 'bullet'

    // Initialize player at center with selected attack
    this.player = new Player(this, WORLD_WIDTH / 2, WORLD_HEIGHT / 2, selectedAttack)

    // Bind every ability's key before the ledger is replayed, so charge
    // upgrades (double_dash, ...) have queues to retune during onApply.
    AbilitySystem.bind(this)

    // Engine surfaces handed to every upgrade hook (onApply, updatePlayer, ...)
    UpgradeSystem.setContext({
      gameManager: GameManager,
      player: this.player,
      scene: this,
      abilities: AbilitySystem,
    })

    // Load-time guard for stat_modifier defs with bad field names
    validateStatModifierDefs()

    // Make camera follow player smoothly with pixel rounding to prevent jitter
    // roundPixels: true forces full pixel rounding to eliminate sub-pixel jitter
    // Higher lerp values (0.5) = tighter follow
    this.cameras.main.startFollow(this.player, true, 0.5, 0.5)
    this.cameras.main.roundPixels = true

    // Desktop stays at exactly 1.0; mobile pulls back so a phone sees a useful
    // slice of the world instead of the ~390px-wide keyhole a portrait viewport
    // gives at zoom 1. See resolveCameraZoom() for the policy and its ceiling.
    // Render at the screen's pixel density (before the other resize listeners)
    const resolution = bindRenderResolution(this.scale)
    EventBus.on('render-quality-changed', resolution.apply)
    this.events.once('shutdown', () => {
      EventBus.off('render-quality-changed', resolution.apply)
      resolution.unbind()
    })
    this.applyCameraZoom()
    this.scale.on('resize', this.applyCameraZoom, this)

    // Scene-owned HUD text. Must exist before any zoom-dependent layout reads it.
    this.screenUI = new ScreenSpaceLayer(this, 10000)

    // Disable right-click context menu to prevent movement getting stuck
    this.input.mouse!.disableContextMenu()

    // Initialize managers
    this.enemyManager = new EnemyManager(this, NormalDifficulty)
    this.waveManager = new WaveManager(this, this.enemyManager, NormalDifficulty)
    this.fragmentPopups = new FragmentPopups(this)
    this.damagePopups = new DamagePopups(this)
    this.collisionManager = new CollisionManager(
      this,
      this.player,
      this.enemyManager,
      this.mapManager.getObstacles() // Pass obstacles for collision detection
    )
    
    // -------- -------- -------- //

    // -------- UPGRADE BUNDLES -------- //
    // Upgrade Bundle group and player-bundle overlap
    this.bundleGroup = this.add.group()

    this.physics.add.overlap(
      this.player,
      this.bundleGroup,
      (_player, bundleContainer) => {
        const bundle = (bundleContainer as Phaser.GameObjects.Container).getData('bundleInstance') as DroppedUpgradeBundle
        if (!bundle || bundle.isDestroyed) return

        const { x, y } = bundle.getContainer()
        const upgradeValue = bundle.upgradeValue

        const rarityOrder: RarityID[] = [RarityID.Common, RarityID.Uncommon, RarityID.Rare, RarityID.Epic, RarityID.Legendary]
        const applyPickedUpgrades = (pickedIds: string[]) => {
          pickedIds.forEach((upgradeId, i) => {
            this.applyUpgrade(upgradeId, true, false)

            const def = getUpgrade(upgradeId)
            if (def) {
              const rarityIndex = rarityOrder.indexOf(def.rarity)
              this.showBundlePickupText(x, y, def.name, rarityIndex, def.curse, i * 220)
            }
          })
        }
        // Pickup text continues after the upgrades' (textOffset of them).
        // Between waves the buff is held until the next wave starts, so it
        // doesn't run out in the shop (see BUFFS.md → Bundle drops).
        const applyRolledBuffs = (rolls: BundleBuffRoll[], textOffset: number) => {
          const betweenWaves = !GameManager.getState().isWaveActive
          rolls.forEach((rolled, i) => {
            const def = getBuffEntry(rolled.buff)?.def
            if (!def) return
            if (betweenWaves) {
              this.pendingBundleBuffs.push(rolled)
            } else {
              this.player.AddBuff(rolled.buff, rolled.duration, { stats: rolled.stats })
            }
            const delay = (textOffset + i) * 220
            const label = betweenWaves ? `${def.name} (next wave)` : def.name
            this.showBundlePickupText(x, y, label, rarityOrder.indexOf(def.rarity as RarityID), def.isDebuff, delay)
          })
        }

        // Online: the backend rolls the bundle's tier and contents itself
        // and grants them for free (see WaveValidation.collectBundle) - it
        // can't trust a client-rolled result for what free upgrades to hand
        // out. Offline/sandbox has no backend to roll against, so it keeps
        // the old fully-local roll.
        // The bundle only leaves the world once the server accepts the grant:
        // a refused pickup (this wave's grant cap is spent, or no wave is in
        // progress to grant against) leaves it on the ground to retry under
        // the next wave's token instead of silently eating it.
        if (localStorage.getItem('token')) {
          const waveToken = waveValidation.getWaveToken()
          if (!waveToken || !bundle.canRequestPickup(waveToken)) return

          bundle.beginPickup()
          const currentWave = GameManager.getState().wave
          waveValidation.collectBundle(currentWave, upgradeValue).then(result => {
            if (!result.success) {
              bundle.rejectPickup(waveToken)
              return
            }
            bundle.destroy()
            this.sound.play('select_upgrade', { volume: getDefaultVolume('select_upgrade') })
            const upgradeIds = result.upgradeIds ?? []
            applyPickedUpgrades(upgradeIds)
            applyRolledBuffs(result.buffs ?? [], upgradeIds.length)
          })
          return
        }

        bundle.destroy()
        this.sound.play('select_upgrade', { volume: getDefaultVolume('select_upgrade') })

        // Roll how many upgrades/curses this bundle contains (1–4).
        // All upgrades are picked now so canApply() reflects current state.
        const count = Math.floor(Math.random() * 4) + 1

        // Build rarity weights capped at the bundle's tier and re-normalized.
        // e.g. a rare bundle on wave 25 strips epic+legendary then rescales common/uncommon/rare to sum to 1.
        const rawWeights = this.waveManager.getRarityWeights()
        let weightSum = 0
        for (let tier = 0; tier <= upgradeValue; tier++) weightSum += rawWeights[rarityOrder[tier]]
        const rollItemRarity = (): number => {
          let roll = Math.random() * weightSum
          for (let tier = 0; tier <= upgradeValue; tier++) {
            roll -= rawWeights[rarityOrder[tier]]
            if (roll <= 0) return tier
          }
          return 0
        }

        const pickedIds: string[] = []
        // Seeded with whatever is still unbought in this wave's upgrade offer:
        // that offer was rolled back at wave completion, before the player
        // walked over the bundles still on the ground, so a bundle handing out
        // one of those ids would duplicate a pick the shop is about to sell —
        // and on a one-stack upgrade it leaves a card in the modal that can
        // never be bought. See WaveValidation.getPendingOfferIds; the online
        // path applies the same exclusion server-side in
        // wave_service.collect_upgrade_bundle. Grows with each pick so one
        // bundle never rolls the same id twice either.
        const exclude: string[] = waveValidation.getPendingOfferIds()

        // First slot is always a regular upgrade at the bundle's rarity — guarantees
        // at least one matching-tier item per bundle. Falls back to lower tiers only
        // if the pool at that tier is exhausted.
        const firstId = this.pickRegularUpgrade(upgradeValue, exclude)
        if (firstId) {
          pickedIds.push(firstId)
          exclude.push(firstId)
        }

        // Remaining slots (if any): 25% curse / 15% buff / 60% regular, no duplicates.
        // A buff slot is 50/50 positive or debuff. Mirrors collect_upgrade_bundle,
        // which holds offensive buffs back online until their validation exists.
        const pickedBuffs: BundleBuffDrop[] = []
        for (let i = 1; i < count; i++) {
          const roll = Math.random()
          if (roll >= 0.25 && roll < 0.4) {
            const drop = this.pickBundleBuff(rollItemRarity(), Math.random() < 0.5, pickedBuffs)
            if (drop) pickedBuffs.push(drop)
            continue
          }
          const id = roll < 0.25
            ? this.pickCurse(rollItemRarity(), exclude)
            : this.pickRegularUpgrade(rollItemRarity(), exclude)
          if (id) {
            pickedIds.push(id)
            exclude.push(id)
          }
        }

        applyPickedUpgrades(pickedIds)
        const rollCtx: BundleBuffRollContext = {
          wave: GameManager.getState().wave,
          difficultyId: NormalDifficulty.id,
          upgrades: [...GameManager.getState().appliedUpgrades],
        }
        applyRolledBuffs(pickedBuffs.map(drop => rollDrop(drop, rollCtx)), pickedIds.length)
      }
    )
    // -------- -------- -------- //

    // -------- CONTROLS -------- //
    // Set up input
    this.bindMoveKeys()
    // Settings can be changed from the pause menu mid-run
    EventBus.on('keybinds-changed', () => {
      this.bindMoveKeys()
      AbilitySystem.rebindKeys()
    })

    // Pause on ESC - NOW HANDLED AT DOM LEVEL IN GamePage.tsx
    // (DOM handler works even when scene is paused, scene handler doesn't)
    // this.input.keyboard!.on('keydown-ESC', () => {
    //   const state = GameManager.getState()
    //   if (state.isPaused) {
    //     GameManager.resume()
    //   } else {
    //     GameManager.pause()
    //   }
    // })

    // Ability keys (SPACE dash, E shield, ...) are bound by AbilitySystem from
    // each upgrade's `activation` def — nothing per-ability belongs here.

    // -------- -------- -------- //

    // -------- EVENTS -------- //
    // Listen for events
    EventBus.on('game-pause', () => {
      this.scene.pause()
      // Pause background music when game is paused
      pauseBackgroundMusic(this)
    })
    EventBus.on('game-resume', () => {
      this.scene.resume()
      resumeBackgroundMusic(this)
    })
    EventBus.on('start-next-wave', () => {
      this.upgradeMenuOpen = false
      this.input.activePointer.reset()
      // Intermission shots weren't recorded for validation, so none may land in the wave.
      this.player.clearProjectiles()
      this.waveManager.startNextWave()
    })
    EventBus.on('wave-start', () => {
      for (const rolled of this.pendingBundleBuffs) {
        this.player.AddBuff(rolled.buff, rolled.duration, { stats: rolled.stats })
      }
      this.pendingBundleBuffs = []
    })
    EventBus.on('upgrade-selected', (upgradeId) => {
      this.applyUpgrade(upgradeId)
    })
    EventBus.on('upgrade-rerolled', () => {
      this.sound.play('upgrade_reroll', { volume: getDefaultVolume('upgrade_reroll') })
    })
    EventBus.on('show-upgrades', () => {
      this.upgradeMenuOpen = true
    })
    EventBus.on('hide-upgrades', () => {
      this.upgradeMenuOpen = false
      this.input.activePointer.reset()
    })
    EventBus.on('dev-apply-upgrade', (upgradeId) => {
      this.applyUpgrade(upgradeId, true) // Skip cost check for dev tools
    })
    EventBus.on('dev-remove-upgrade' as any, (upgradeId: string) => {
      UpgradeSystem.removeOne(upgradeId)
    })
    EventBus.on('dev-apply-buff', ({ buffId, target, ms }) => {
      if (target === 'player') {
        this.player.AddBuff(buffId as BuffID, ms)
      } else {
        for (const enemy of this.enemyManager.getEnemies()) enemy.AddBuff(buffId as BuffID, ms)
      }
    })
    EventBus.on('dev-clear-buff', (buffId) => {
      this.player.ClearBuff(buffId as BuffID)
      for (const enemy of this.enemyManager.getEnemies()) enemy.ClearBuff(buffId as BuffID)
    })
    EventBus.on('evolution-milestone', () => {
      this.applyUpgrade('polygon_upgrade', true) // Apply Evolution upgrade for free
    })
    EventBus.on('toggle-collision-boxes' as any, (show: boolean) => {
      this.showCollisionBoxes = show
    })
    EventBus.on('set-wave' as any, (wave: number) => {
      this.enemyManager.clear()
      this.waveManager.setWave(wave)
    })
    EventBus.on('enemy-explode', (data: { x: number; y: number; radius: number; damage: number }) => {
      // Create explosion visual with a reddish color
      const explosion = this.add.graphics()
      explosion.fillStyle(0xff6b6b, 0.3)
      explosion.fillCircle(data.x, data.y, data.radius)

      // Fade out
      this.tweens.add({
        targets: explosion,
        alpha: 0,
        duration: 200,
        onComplete: () => explosion.destroy()
      })

      // Only enemy self-detonations (ExplodeAbility) emit enemy-explode now —
      // player-owned explosions (ExplosiveBullet, Chain Reaction) are real
      // BulletExplosion projectiles that damage through CollisionManager.
      this.events.emit('explosion-damage', data)
    })
    EventBus.on('player-death', () => {
      this.player.buffs.clear()
      this.pendingBundleBuffs = []

      // Display death message, 20px in from the real bottom-left of the viewport.
      // The viewport height, not GAME_HEIGHT: the canvas follows the device, so
      // the old 720 constant floated the text mid-screen on taller phones.
      const deathText = this.add.text(
        20,
        screenSize(this.scale).height - 20,
        'YOU DIED\nHealth reached 0',
        {
          resolution: getRenderScale(),
          fontSize: '24px',
          color: '#ffffff',
          align: 'left',
          fontStyle: 'bold'
        }
      )
      deathText.setOrigin(0, 1) // Anchor from bottom-left corner
      deathText.setScrollFactor(0) // Ignore camera scroll; the layer handles zoom
      this.screenUI.add(deathText) // Keeps it screen-sized however far the camera is zoomed out
    })

    // Clear projectiles at end of wave
    this.events.on('clear-projectiles', () => {
      this.player.clearProjectiles()
      Particle.Clear()
    })

    // Handle explosion damage
    this.events.on('explosion-damage', (data: { x: number; y: number; radius: number; damage: number }) => {
      const enemies = this.enemyManager.getEnemies()
      for (const enemy of enemies) {
        const dist = Phaser.Math.Distance.Between(data.x, data.y, enemy.x, enemy.y)
        // Check if explosion radius overlaps with enemy hitbox
        // Damage is dealt if: distance <= explosion_radius + enemy_radius
        if (dist <= data.radius + enemy.radius) {
          enemy.takeDamage(data.damage)
        }
      }
    })

    // Handle ability state requests from UI
    EventBus.on('request-ability-state', () => {
      EventBus.emit('ability-state-update', {
        slots: AbilitySystem.getSlots(),
        bindingCount: AbilitySystem.getBindings().length,
      })
    })

    EventBus.on('request-buff-state', () => {
      const pending = this.pendingBundleBuffs.map(rolled => ({
        id: rolled.buff,
        msLeft: rolled.duration,
        stats: (getBuffEntry(rolled.buff)?.def.stats ?? []).map(effect => ({
          ...effect,
          value: rolled.stats?.[effect.stat] ?? effect.value,
        })),
        pending: true,
      }))
      EventBus.emit('buff-state-update', [...this.player.buffs.snapshot(), ...pending])
    })

    // Mobile fires abilities by tapping their HUD card — there are no separate
    // on-canvas ability buttons. AbilitySystem.activate() applies the same
    // ownership and charge guards the keyboard path goes through.
    EventBus.on('activate-ability', (abilityId: string) => {
      AbilitySystem.activate(abilityId)
    })

    // Handle dev enemy spawning
    EventBus.on('dev-spawn-enemy' as any, (enemyType: string) => {
      // Spawn near player with some random offset
      const offsetX = Phaser.Math.Between(-200, 200)
      const offsetY = Phaser.Math.Between(-200, 200)
      const spawnX = this.player.x + offsetX
      const spawnY = this.player.y + offsetY

      this.enemyManager.spawnEnemy(enemyType, spawnX, spawnY)
    })

    // Handle enemy splitting on death
    EventBus.on('enemy-split' as any, (data: { x: number; y: number; spawnType?: string; count?: number }) => {
      const spawnType = data.spawnType || 'triangle'
      const count = data.count || 2
      for (let i = 0; i < count; i++) {
        this.enemyManager.spawnEnemy(spawnType, data.x, data.y)
      }
    })

    // Upgrade bundle drop rolls
    EventBus.on('upgrade-bundle', (data: { x: number; y: number; bundleDropChance: number; forcedRarity?: number }) => {
      // forcedRarity bypasses drop chance and rarity roll — always spawns at the given tier
      if (data.forcedRarity !== undefined) {
        const bundle = new DroppedUpgradeBundle(this, data.x, data.y, data.forcedRarity)
        this.activeBundles.push(bundle)
        this.bundleGroup.add(bundle.getContainer())
        return
      }

      const dropChance = data.bundleDropChance > 0
        ? data.bundleDropChance
        : this.waveManager.getBundleDropChance()

      if (Math.random() > dropChance) return

      const rarityWeights = this.waveManager.getBundleRarityWeights()
      const upgradeValue = this.rollBundleRarity(rarityWeights)

      const bundle = new DroppedUpgradeBundle(this, data.x, data.y, upgradeValue)
      this.activeBundles.push(bundle)
      this.bundleGroup.add(bundle.getContainer())
    })

    // WAVE VALIDATION: Track enemy deaths
    EventBus.on('enemy-killed', (data: { type: string; x: number; y: number }) => {
      waveValidation.recordEnemyDeath(data.type, data.x, data.y)
    })

    // WAVE VALIDATION: Track damage dealt
    EventBus.on('damage-dealt', ({ amount, source, signature }) => {
      waveValidation.recordDamage(amount, source, signature)
    })

    // -------- -------- -------- //

    // -------- TOUCH CONTROLS -------- //

    // Enable multi-touch (allow 4 simultaneous pointers for both joysticks + 2 ability buttons)
    this.input.addPointer(3)

    // Initialize touch controls (mobile). Their own ScreenSpaceLayer cancels the
    // camera zoom applied above, so everything below stays in screen pixels.
    this.touchControls = new TouchControlManager(this, this.player)

    // Clean up touch controls on shutdown
    this.events.on('shutdown', () => {
      if (this.touchControls) {
        this.touchControls.destroy()
      }
      this.scale.off('resize', this.applyCameraZoom, this)
      this.screenUI?.destroy()
      this.fragmentPopups?.destroy()
      this.damagePopups?.destroy()
      AbilitySystem.unbind()
    })

    // -------- -------- -------- //

    // -------- GAME START -------- //
    // Start with initial upgrade phase
    this.time.delayedCall(500, async () => {
      const currentState = GameManager.getState()

      console.log('MainScene initializing - Current GameManager state:', {
        wave: currentState.wave,
        fragments: currentState.playerStats.fragments,
        seed: currentState.seed
      })

      // Determine wave number
      const waveNumber = currentState.wave || 1

      // CRITICAL: ALWAYS sync WaveManager with GameManager's wave
      // This ensures the correct wave is used regardless of how the game was loaded
      // WaveManager defaults to wave 1, so we must explicitly set it
      this.waveManager.setWave(waveNumber)
      console.log('Synced WaveManager to wave:', waveNumber)

      // Check if this is a loaded game by checking if GameManager already has fragments
      // SaveGameService restores the wallet BEFORE MainScene runs, so a non-empty wallet means a loaded game
      // Also check for wave > 1 or existing upgrades as fallback
      const hasFragments = totalFragments(currentState.playerStats.fragments) > 0
      const hasUpgrades = currentState.appliedUpgrades && currentState.appliedUpgrades.length > 0
      const hasProgressedWaves = currentState.wave > 1
      const isLoadedGame = hasFragments || hasUpgrades || hasProgressedWaves

      // Only give starting fragments if this is a new game (empty wallet)
      // If loading a saved game, the wallet is already restored by SaveManager
      if (!isLoadedGame) {
        console.log('New game detected - resetting GameManager and rolling starting fragments')
        // CRITICAL: Reset GameManager state for new game
        // This clears isDead flag, kills, fragments, etc. from previous sessions
        GameManager.reset()
        // Clear the upgrade ledger too — the engine singletons outlive scene
        // restarts, so a second run in the same browser session would
        // otherwise inherit the previous run's upgrades
        UpgradeSystem.reset()
        GameManager.addFragments(rollStartingFragments(NormalDifficulty))
      } else {
        console.log('Loaded game detected (fragments:', hasFragments, ', upgrades:', hasUpgrades, ', wave:', hasProgressedWaves, ') - keeping existing wallet:', currentState.playerStats.fragments)

        // CRITICAL: Restore SaveManager state for loaded games
        // Convert the flat upgrade list to UpgradeEntry format for SaveManager
        const savedUpgrades = currentState.appliedUpgrades || []
        const upgradeHistory = savedUpgrades.map((upgradeId, index) => ({
          upgradeId,
          purchasedAt: Date.now() - (savedUpgrades.length - index) * 1000, // Preserve relative order
          waveNumber: 1 // Unknown, use placeholder
        }))
        SaveManager.restoreFromLoad(upgradeHistory)

        // RE-APPLY SAVED UPGRADES
        // Rebuild the owned-instance ledger from the saved id list and replay
        // it against base stats — the same code path as removal and reset.
        // Current health is preserved by the replay, so loading never
        // double-applies maxHealth upgrades.
        if (savedUpgrades.length > 0) {
          console.log(`Restoring ${savedUpgrades.length} saved upgrades:`, savedUpgrades)
          const entries = savedUpgrades
            .map(upgradeId => {
              const entry = getUpgradeEntry(upgradeId)
              if (!entry) console.error(`Saved upgrade not found in registry: ${upgradeId}`)
              return entry
            })
            .filter(entry => entry !== undefined)
          UpgradeSystem.restore(entries)
        } else {
          console.warn('WARNING: No saved upgrades to re-apply! This will lose effect state like shield charges.')
        }
      }

      // Permanent, never-offered abilities (heal). Runs for both branches: a
      // new run has none yet, and a save written before a starting ability
      // existed won't carry it either. Already-owned ones are skipped, so a
      // normal load is a no-op.
      const grantedStarting = UpgradeSystem.grantStartingUpgrades()
      for (const upgradeId of grantedStarting) {
        SaveManager.recordUpgradePurchase(upgradeId, GameManager.getState().wave)
      }
      if (grantedStarting.length > 0) {
        console.log('Granted starting upgrades:', grantedStarting)
      }

      // Pre-load upgrades from backend using saved wave number
      const seed = currentState.seed || Math.floor(Math.random() * 1000000)

      console.log('Starting wave from MainScene:', waveNumber, 'with seed:', seed)
      // Online, wave_service.start_wave()'s wave-1 branch creates the backend
      // save with its own starting fragments roll, and startWave replaces the
      // local roll above with that wallet.
      await waveValidation.startWave(waveNumber, seed)
      // A reload keeps bundle buffs picked up between waves (the save holds them).
      this.pendingBundleBuffs.push(...waveValidation.takePendingBuffs())

      // Play looping background music
      // Start with volume at 75%
      this.time.delayedCall(10, () => {
        // Play the background music with volume and loop
        this.sound.play('background_music', { volume: getDefaultVolume('background_music'), loop: true })
      })

      // The token above is loaded, so Start Wave is safe to offer
      EventBus.emit('intermission-start')
    })

    // -------- -------- -------- //
  }

  /**
   * Set the camera zoom for the current viewport, then re-pin everything that is
   * laid out in screen pixels.
   *
   * Runs on create and on every resize/orientation change, because
   * resolveCameraZoom()'s clamp depends on the viewport: a phone that rotates
   * from portrait to landscape swaps which axis is the binding one.
   *
   * The two sync calls have to come AFTER setZoom, and doing them here rather
   * than leaving each layer's own resize listener to it removes any dependence on
   * the order Phaser happens to fire those listeners in.
   */
  /** Swap the movement keys over to the player's current keybinds. */
  private bindMoveKeys(): void {
    const keyboard = this.input.keyboard!
    for (const keys of Object.values(this.moveKeys)) {
      for (const key of keys) keyboard.removeKey(key)
    }
    this.moveKeys = {}
    for (const action of Object.values(MoveAction)) {
      this.moveKeys[action] = getBoundKeys(action).map(name => keyboard.addKey(name))
    }
  }

  private isMoveDown(action: string): boolean {
    return this.moveKeys[action]?.some(key => key.isDown) ?? false
  }

  private applyCameraZoom(): void {
    const { width, height } = screenSize(this.scale)
    this.cameras.main.setZoom(resolveCameraZoom(width, height) * getRenderScale())

    this.screenUI?.sync()
    this.touchControls?.syncToCamera()
  }

  update(_time: number, delta: number): void {

    // DONT UPDATE IF PAUSED
    // Accumulator is dropped so unpausing does not fire a burst of catch-up ticks.
    if (GameManager.getState().isPaused) {
      this.logicAccumulator = 0
      return
    }

    // Perf sampling. Two performance.now() calls per frame is far below the
    // resolution of anything being measured, so this stays in for release
    // builds - the overlay that reads it is what is gated.
    const perfStart = performance.now()

    // FIXED TIMESTEP: run whole 1/60s logic ticks, never a partial one, so the
    // refresh rate decides only how often we RENDER. Clamping before the loop
    // caps a slow frame at MAX_CATCHUP_STEPS ticks.
    this.logicAccumulator = Math.min(this.logicAccumulator + delta, FIXED_STEP_MS * MAX_CATCHUP_STEPS)
    while (this.logicAccumulator >= FIXED_STEP_MS) {
      this.logicAccumulator -= FIXED_STEP_MS
      this.stepLogic()
    }

    PerfStats.updateMs = performance.now() - perfStart
    PerfStats.fps = this.game.loop.actualFps
    PerfStats.frameMs = this.game.loop.delta
    PerfStats.lightGroups = LightingSystem.GroupCount
    PerfStats.lights = LightingSystem.LightCount
    PerfStats.lightsCulled = LightingSystem.CulledCount
    PerfStats.lightWindow = LightingSystem.WindowTiles / LightingSystem.TotalTiles
    PerfStats.enemies = this.enemyManager.getEnemies().length
    PerfStats.projectiles = this.player.getProjectiles().length
    recordPeaks(this.game.loop.rawDelta)
  }

  /**
   * One 1/60s slice of game logic. Everything here advances by FIXED_STEP_MS,
   * never by the frame's real delta.
   */
  private stepLogic(): void {
    // Auto fire only runs during a wave; manual shooting works at any time
    const autoFiring = SETTINGS.autoFire && GameManager.getState().isWaveActive

    // UPDATE TOUCH CONTROLS
    if (this.touchControls) {
      this.touchControls.update(!this.upgradeMenuOpen, autoFiring)
    }

    // INCREMENT FRAME COUNTER FOR WAVE VALIDATION
    waveValidation.incrementFrame()

    // SAMPLE FRAME DATA EVERY 30 FRAMES (about 2x per second at 60fps)
    if (waveValidation.getStats().frameCount % 30 === 0) {
      const playerBody = this.player.body as Phaser.Physics.Arcade.Body
      waveValidation.sampleFrame(
        this.player.x,
        this.player.y,
        playerBody.velocity.x,
        playerBody.velocity.y,
        GameManager.getPlayerStats().health
      )
    }

    // Intermission: the player can roam, shoot and collect bundles, but player
    // time stands still (no regen, buff ticks, ability cooldowns, bundle expiry).
    const betweenWaves = !GameManager.getState().isWaveActive
    AbilitySystem.setFrozen(betweenWaves)

    // Buffs tick before anything this step reads their BuffStats
    if (!betweenWaves) this.player._updateBuffs()
    for (const enemy of this.enemyManager.getEnemies()) {
      if (enemy._updateBuffs()) awardPlayerKill(enemy)
    }

    // Per-tick upgrade hooks (regeneration, etc.)
    if (!betweenWaves) UpgradeSystem.dispatchUpdatePlayer(this.player, FIXED_STEP_MS)

    // Handle movement input (skip if left joystick is active)
    if (!this.touchControls.isLeftJoystickActive()) {
      let velocityX = 0
      let velocityY = 0

      if (this.isMoveDown(MoveAction.Left)) {
        velocityX = -1
      } else if (this.isMoveDown(MoveAction.Right)) {
        velocityX = 1
      }

      if (this.isMoveDown(MoveAction.Up)) {
        velocityY = -1
      } else if (this.isMoveDown(MoveAction.Down)) {
        velocityY = 1
      }

      this.player.move(velocityX, velocityY)
    }

    // On mobile, only allow joystick input - disable direct touch control
    if (!this.touchControls.isMobile()) {
      // Update player rotation to face mouse (updates every frame)
      // Manually calculate world position from screen position to handle camera movement
      const pointer = this.input.activePointer
      const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y)

      // Skip rotation if touching joystick
      if (!this.touchControls.isTouchingJoystick(pointer)) {
        this.player.rotateTowards(worldPoint.x, worldPoint.y)
      }

      // Handle shooting (skip if touching joystick)
      if (
        (pointer.isDown || autoFiring) &&
        !this.upgradeMenuOpen &&
        !this.touchControls.isTouchingJoystick(pointer)
      ) {
        this.player.shoot(worldPoint.x, worldPoint.y)
      }
    }

    // Update player (for attack animations like spinner/flamer)
    this.player.update()

    // Update active bundles; prune destroyed ones
    for (let i = this.activeBundles.length - 1; i >= 0; i--) {
      const bundle = this.activeBundles[i]
      if (bundle.isDestroyed) {
        this.activeBundles.splice(i, 1)
      } else {
        bundle._update(!betweenWaves)
      }
    }

    // Advance visual particles (pooled; no physics or collision)
    Particle.UpdateAll(FIXED_STEP_MS)

    // Update managers
    this.enemyManager.update(this.player.x, this.player.y)

    // Check wave completion
    if (this.waveManager.isWaveComplete()) {
      this.player.buffs.clear() // buffs never outlive their wave
      this.waveManager.completeWave()
    }

    // Draw collision boxes if enabled
    if (this.showCollisionBoxes) {
      this.drawCollisionBoxes()
    } else {
      this.debugGraphics.clear()
    }

    // Flood and upload the light map. MUST come last, and MUST stay inside the
    // tick: lights are immediate-mode, so every AddLight of this tick has to land
    // before we propagate, and a render-rate call would find the list empty on
    // frames that ran no tick.
    const lightStart = performance.now()
    LightingSystem.UpdateAll()
    PerfStats.lightingMs = performance.now() - lightStart
  }

  /**
   * Centralized projectile spawning method.
   * Can be called by both Player and Enemy to spawn projectiles.
   */
  spawnProjectile(
    projectile: Projectile,
    startX: number,
    startY: number,
    targetX: number,
    targetY: number,
    owner: 'player' | 'enemy',
    ownerId: number
  ): Projectile {
    // Set ownership
    projectile.owner = owner
    projectile.ownerId = ownerId

    // Assign unique ID from GameManager
    projectile.id = GameManager.generateProjectileId()

    // Let owned upgrades modify the projectile before it spawns
    if (owner === 'player') {
      UpgradeSystem.dispatchModifyProjectileSpawn(projectile)
    }

    // Owner's buffs, fixed at fire time. Damage goes on damageMultiplier, not
    // damage: child projectiles copy their parent's damage but never its
    // multiplier, so every projectile is buffed exactly once.
    const shooter = owner === 'player'
      ? this.player
      : this.enemyManager.getEnemyById(ownerId)?.buffTarget
    if (shooter) {
      projectile.damageMultiplier *= shooter.buffStats.apply(BuffStatID.Damage, 1)
      shooter.buffs.dispatchModifyProjectileSpawn(projectile)
    }
    if (owner === 'player') {
      projectile.buffSignature = this.player.buffs.getAll()
        .filter(b => b.def.dotOnHit || b.statValue(BuffStatID.Damage) > 0)
        .map(b => b.id)
        .sort()
        .join(',')
    }

    // Spawn the projectile
    const container = projectile._spawn(this, startX, startY, targetX, targetY)

    // Register with GameManager for tracking
    GameManager.addProjectile(projectile)

    // Add to the appropriate group based on owner
    if (owner === 'player') {
      this.player.getProjectileGroup().add(container)
      this.player.addProjectile(projectile)
    } else {
      this.enemyManager.addProjectile(projectile, container)
    }

    return projectile
  }

  private drawCollisionBoxes(): void {
    this.debugGraphics.clear()
    this.debugGraphics.lineStyle(2, 0x00ff00, 1)

    // Draw player collision box
    const playerBody = this.player.body as Phaser.Physics.Arcade.Body
    this.debugGraphics.strokeCircle(
      this.player.x,
      this.player.y,
      playerBody.radius
    )

    // Draw enemy collision boxes
    const enemies = this.enemyManager.getEnemies()
    this.debugGraphics.lineStyle(2, 0xff0000, 1)
    for (const enemy of enemies) {
      if (!enemy.isDestroyed) {
        const container = enemy.getContainer()
        const body = container.body as Phaser.Physics.Arcade.Body
        if (body) {
          this.debugGraphics.strokeCircle(
            container.x,
            container.y,
            body.radius
          )
        }
      }
    }

    // Draw projectile collision boxes (both player and enemy)
    const projectiles = GameManager.getAllProjectiles()
    for (const projectile of projectiles) {
      if (!projectile.isDestroyed) {
        const container = projectile.getContainer()
        const body = container.body as Phaser.Physics.Arcade.Body
        if (body) {
          // Cyan for player projectiles, magenta for enemy projectiles
          const color = (projectile as any).owner === 'player' ? 0x00ffff : 0xff00ff
          this.debugGraphics.lineStyle(2, color, 1)
          this.debugGraphics.strokeCircle(
            container.x,
            container.y,
            body.radius
          )
        }
      }
    }

    // Draw obstacle collision boxes
    this.debugGraphics.lineStyle(2, 0xffff00, 1) // Yellow for obstacles
    const obstacles = this.mapManager.getObstacles()
    obstacles.getChildren().forEach((obj: any) => {
      if (obj.body && obj.visible === false) { // Only draw invisible physics bodies
        const circle = obj as Phaser.GameObjects.Arc
        const body = obj.body as Phaser.Physics.Arcade.Body
        // Use the circle's position (center) and the body's actual radius
        this.debugGraphics.strokeCircle(
          circle.x,
          circle.y,
          body.radius
        )
      }
    })
  }

  // Text shown when the player picks up an upgrade bundle
  private showBundlePickupText(x: number, y: number, upgradeName: string, upgradeValue: number, curse?: boolean, delay: number = 0): void {
    const spawn = () => {
      const colors = ['#aaaaaa', '#44cc66', '#4488ff', '#cc44ff', '#ffaa00']
      let color = colors[Math.max(0, Math.min(4, upgradeValue))]
      if (curse) color = '#ff0000'

      const text = this.add.text(x, y, upgradeName, {
        resolution: getRenderScale(),
        fontFamily: 'Orbitron',
        fontSize: '17px',
        color,
        stroke: '#ffffff',
        strokeThickness: 1,
      })
      text.setOrigin(0.5, 1)
      text.setDepth(10000)

      this.tweens.add({
        targets: text,
        y: y - 60,
        alpha: 0,
        duration: 1800,
        ease: 'Cubic.easeOut',
        onComplete: () => text.destroy(),
      })
    }

    if (delay > 0) {
      this.time.delayedCall(delay, spawn)
    } else {
      spawn()
    }
  }

  /** Weighted-random rarity roll. Returns upgradeValue 0–4.  FOR BUNDLES*/
  private rollBundleRarity(weights: RarityWeights): number {
    const order: RarityID[] = [RarityID.Common, RarityID.Uncommon, RarityID.Rare, RarityID.Epic, RarityID.Legendary]
    const total = order.reduce((sum, r) => sum + weights[r], 0)
    let roll = Math.random() * total
    for (let i = 0; i < order.length; i++) {
      roll -= weights[order[i]]
      if (roll <= 0) return i
    }
    return 0
  }

  /** Picks a random curse at or below maxRarity (0–4). Falls back to lower tiers. Skips IDs in exclude. */
  private pickCurse(maxRarity: number, exclude: string[] = []): string | null {
    const rarityOrder: RarityID[] = [RarityID.Common, RarityID.Uncommon, RarityID.Rare, RarityID.Epic, RarityID.Legendary]
    for (let tier = maxRarity; tier >= 0; tier--) {
      const rarity = rarityOrder[tier]
      const candidates = getAllUpgrades().filter(
        u => u.curse && u.rarity === rarity && !exclude.includes(u.id) && UpgradeSystem.canApply(u)
      )
      if (candidates.length > 0) {
        return candidates[Math.floor(Math.random() * candidates.length)].id
      }
    }
    return null
  }

  /** Picks a random whitelisted bundle buff (or debuff) at or below maxRarity (0–4). Falls back to lower tiers. */
  private pickBundleBuff(maxRarity: number, debuff: boolean, exclude: BundleBuffDrop[]): BundleBuffDrop | null {
    const rarityOrder: RarityID[] = [RarityID.Common, RarityID.Uncommon, RarityID.Rare, RarityID.Epic, RarityID.Legendary]
    for (let tier = maxRarity; tier >= 0; tier--) {
      const candidates = BUNDLE_BUFF_DROPS.filter(drop => {
        const def = getBuffEntry(drop.buff)?.def
        if (!def || def.isDebuff !== debuff || def.rarity !== rarityOrder[tier]) return false
        if (!def.appliesTo.includes(BuffHostID.Player)) return false
        return !exclude.includes(drop)
      })
      if (candidates.length > 0) {
        return candidates[Math.floor(Math.random() * candidates.length)]
      }
    }
    return null
  }

  /** Picks a random non-curse upgrade at or below maxRarity (0–4). Falls back to lower tiers. Skips IDs in exclude. */
  private pickRegularUpgrade(maxRarity: number, exclude: string[] = []): string | null {
    const rarityOrder: RarityID[] = [RarityID.Common, RarityID.Uncommon, RarityID.Rare, RarityID.Epic, RarityID.Legendary]

    for (let tier = maxRarity; tier >= 0; tier--) {
      const rarity = rarityOrder[tier]
      const candidates = getAllUpgrades().filter(u => {
        if (u.curse) return false
        if (u.rarity !== rarity) return false
        if (exclude.includes(u.id)) return false
        // Run-start abilities are never loot — mirrors the backend's own
        // bundle pool filter in wave_service.collect_upgrade_bundle.
        if (u.starting) return false
        if (!UpgradeSystem.canApply(u)) return false
        // Variants are never bundle loot — mirrors the backend's own bundle
        // pool filter in wave_service.collect_upgrade_bundle. A bundle is a
        // silent auto-apply, and swapping the player's bullet type (or any
        // other target class) is a run-defining choice that belongs to the
        // post-wave modal, where it's deliberate.
        if (u.upgradeType === UpgradeTypeID.Variant) return false
        return true
      })
      if (candidates.length > 0) {
        return candidates[Math.floor(Math.random() * candidates.length)].id
      }
    }
    return null
  }

  private async applyUpgrade(upgradeId: string, skipCost: boolean = false, playSound: boolean = true): Promise<boolean> {
    const entry = getUpgradeEntry(upgradeId)

    if (!entry) {
      console.error(`Upgrade not found: ${upgradeId}`)
      return false
    }

    // Check if player can afford it (skip for dev tools)
    const stats = GameManager.getPlayerStats()
    const price = waveValidation.getOfferPrice(entry.def)

    if (!skipCost && !planPayment(stats.fragments, price, waveValidation.autoConvert)) {
      console.warn(`Not enough ${price.tier} fragments for ${entry.def.name}. Need ${price.amount}, have ${stats.fragments[price.tier]}`)
      return false
    }

    // Constructs a fresh instance, appends it to the owned ledger, and runs
    // its onApply hook. Refuses (stacking/dependency/incompatibility rules)
    // without side effects.
    if (!UpgradeSystem.apply(entry)) {
      return false
    }
    console.log(`Applied upgrade: ${entry.def.name}${skipCost ? ' (DEV - FREE)' : ''}`)

    if (playSound) {
      this.sound.play('select_upgrade', { volume: getDefaultVolume('select_upgrade') })
    }

    // Record the purchase in GameManager's ledger (one entry per purchase,
    // duplicates included — this is the serialized form of the owned list)
    GameManager.addAppliedUpgrade(upgradeId)

    // Record in SaveManager for ordered upgrade history
    // This maintains the order of purchase for correct stat reconstruction on load
    SaveManager.recordUpgradePurchase(upgradeId, GameManager.getState().wave)

    // VALIDATE WITH BACKEND and sync the wallet (skip for dev tools)
    if (!skipCost) {
      const currentWave = GameManager.getState().wave
      const result = await waveValidation.selectUpgrade(upgradeId, currentWave)

      if (!result.success) {
        // Roll the local apply back so an unrecorded upgrade can't linger in
        // the ledger and flag every later wave completion as unauthorized.
        console.warn('Backend rejected upgrade selection - rolling back')
        UpgradeSystem.removeOne(upgradeId)
        GameManager.removeLastAppliedUpgrade(upgradeId)
        SaveManager.unrecordUpgradePurchase(upgradeId)
        return false
      }

      // Sync the wallet from backend (authoritative source)
      if (result.fragments) {
        GameManager.updatePlayerStats({ fragments: result.fragments })
      }
    }
    // When skipCost = true (dev tools), don't deduct fragments

    return true
  }
}
