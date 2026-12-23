import axios from '../../config/axios'
import { GameManager, getEquippedAttackType } from '../core/GameManager'
import { getAllUpgrades, getUpgrade } from '../upgrades'
import { UpgradeSystem } from '../systems/upgrades'
import { NormalDifficulty } from '../systems/difficulty/Normal'
import type { BundleBuffRoll } from '../buffs/bundleDrops'
import type { RarityID } from '../data/ID'
import {
  REROLL_PRICE,
  addFragmentCounts,
  canAffordFragments,
  convertFragments,
  emptyFragments,
  getRollPrice,
  payFragments,
  rollOfferDiscounts,
  spendFragments,
  type FragmentCounts,
  type FragmentPrice,
} from '../systems/FragmentBudget'

/** One enemy in a server-rolled wave plan. */
export interface PlannedEnemyData {
  type: string
  fragments: FragmentCounts
}

/** A wave the server rolled up front. A planned enemy's index is its position in spawns + bosses. */
export interface WavePlanData {
  wave: number
  spawns: PlannedEnemyData[]
  bosses: PlannedEnemyData[]
  bonus: FragmentCounts
}

// Variant pity: on the wave-start offer for VARIANT_PITY_WAVE, a player who
// owns none of their attack type's variants gets an offer made entirely of
// them, so nobody walks into the boss without the option of an attack variant.
// The pool is curated rather than derived from the upgrade defs so a future
// variant can ship without automatically becoming a pity pick.
// Mirrors VARIANT_PITY_WAVE / VARIANT_PITY_POOL in
// backend/app/services/wave_service.py — keep the two in sync.
const VARIANT_PITY_WAVE = 10
const VARIANT_PITY_POOL: Record<string, string[]> = {
  bullet: ['homing_bullets', 'explosive_bullets', 'buckshot_bullets'],
}

export interface FrameSample {
  frame: number
  timestamp: number
  player: {
    x: number
    y: number
    vx: number
    vy: number
    health: number
  }
}

/** Hits fired with one buff signature (Projectile.buffSignature). */
export interface HitBucket {
  primary: number
  explosion: number
}

export interface EnemyDeath {
  type: string
  x: number
  y: number
  frame: number
}

export class WaveValidationService {
  private waveToken: string | null = null
  private waveStartTime: number = 0
  private frameCount: number = 0
  private frameSamples: FrameSample[] = []
  private enemyDeaths: EnemyDeath[] = []
  private totalKills: number = 0
  private totalDamage: number = 0  // hit damage only; DoT is added when the wave is sent
  private hits: Record<string, HitBucket> = {}
  // Unrounded: one DoT tick is a fraction of a point, so rounding each would drop it.
  private dotDamage: number = 0
  private damageTaken: number = 0
  private fragmentsEarnedThisWave: FragmentCounts = emptyFragments()
  // Online only: the server's plan for the token's wave, and which of its
  // enemies paid out. The server pays those indices from its own copy.
  private wavePlan: WavePlanData | null = null
  private plannedKills: number[] = []
  // Between-waves bundle buffs the save already holds (restored on a reload).
  private pendingBuffs: BundleBuffRoll[] = []
  private shotsFired: number[] = []  // ms since wave start, one per cooldown-gated Player.shoot() call
  private shotFrames: number[] = []  // frame of each shotsFired entry, places it on the server's buff timeline
  // Frame the player pressed Start Wave on. The counter starts at token issue
  // (the previous wave's completion), so the intermission comes first.
  private waveStartFrame: number | null = null
  private offeredUpgrades: any[] = []
  // Which wave the cached sandbox offer above was rolled for. Sandbox mode has
  // no backend to re-roll against, so the offer is cached to keep repeat
  // startWave calls for the *same* wave from acting as a free reroll (both
  // MainScene's scene-start call and GameManager.completeWave's preload hit
  // it) - but it has to be re-rolled when the wave actually advances.
  private offeredUpgradesWave: number | null = null
  // Shop toggle: may purchases convert other tiers to cover a price? Off by
  // default so nobody spends fragments they meant to keep. Lasts the session.
  autoConvert: boolean = false

  /**
   * Offline/sandbox upgrade roll — the local mirror of the backend's
   * WaveService._roll_upgrades. Used when there's no auth token (offline) or
   * after death, where the backend no longer hands out offers.
   *
   * allowVariantPity is set by the wave-start roll only; rerolls pass false so
   * a player can always buy their way back to an ordinary offer.
   */
  private rollUpgradesOffline(wave: number, allowVariantPity: boolean): any[] {
    // Filter upgrades: exclude curses and visual_effects (matching the old JSON-era
    // offline roll, which never included visual_upgrades.json), plus incompatible,
    // dependent, and mismatched attack types
    // `starting` upgrades are granted at run start and never sold — mirrors
    // the backend's _roll_upgrades filter.
    const validUpgrades = getAllUpgrades().filter(u => !u.curse && u.upgradeType !== 'visual_effect' && !u.starting && UpgradeSystem.canApply(u))

    // Variant pity. Drawn from validUpgrades rather than every def so the
    // forced picks still clear canApply — owning none of the pool already
    // implies that today, but it stops being true the moment a variant gains a
    // dependentOn. An attack type with no pool, or one whose picks all
    // filtered out, falls through to the ordinary roll below.
    if (allowVariantPity && wave === VARIANT_PITY_WAVE) {
      const attackType = getEquippedAttackType()
      const pityPool = VARIANT_PITY_POOL[attackType] ?? []
      if (pityPool.length > 0 && !pityPool.some(id => UpgradeSystem.hasUpgrade(id))) {
        const forced = validUpgrades.filter((u: any) => pityPool.includes(u.id))
        if (forced.length > 0) {
          // Shuffle so the slot order isn't fixed, then take up to 3.
          for (let i = forced.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[forced[i], forced[j]] = [forced[j], forced[i]]
          }
          return rollOfferDiscounts(forced.slice(0, 3).map((u: any) => ({ id: u.id, purchased: false })), NormalDifficulty)
        }
      }
    }

    // Pick 3 random valid upgrades using per-wave rarity weights
    const rarityWeights = NormalDifficulty.getRarityWeights(wave)
    const selected: any[] = []
    const maxAttempts = 100

    let attemptCount = 0
    while (selected.length < 3 && validUpgrades.length > 0 && attemptCount < maxAttempts) {
      // Pick a rarity based on weights
      const rand = Math.random()
      let cumulative = 0
      let pickedRarity = 'common'
      for (const [rarity, weight] of Object.entries(rarityWeights)) {
        cumulative += weight
        if (rand < cumulative) {
          pickedRarity = rarity
          break
        }
      }

      // Find upgrades with this rarity
      const rarityUpgrades = validUpgrades.filter((u: any) => u.rarity === pickedRarity)

      if (rarityUpgrades.length > 0) {
        // Pick random upgrade from this rarity
        const randomIdx = Math.floor(Math.random() * rarityUpgrades.length)
        const upgrade = rarityUpgrades[randomIdx]

        // Avoid duplicates unless stackable
        const alreadySelected = selected.some((u: any) => u.id === upgrade.id)
        if (!alreadySelected || upgrade.stackable) {
          selected.push(upgrade)
          // Remove from valid pool to avoid duplicates in selection
          const poolIdx = validUpgrades.indexOf(upgrade)
          if (poolIdx > -1) {
            validUpgrades.splice(poolIdx, 1)
          }
        }
      }

      attemptCount++
    }

    return rollOfferDiscounts(selected.map((u: any) => ({ id: u.id, purchased: false })), NormalDifficulty)
  }

  /**
   * Start a new wave - get token and upgrades from backend
   */
  async startWave(waveNumber: number, seed: number): Promise<any[] | null> {
    // Check for offline mode (no auth token)
    const token = localStorage.getItem('token')
    const isOfflineMode = !token

    // GUARD: Don't sync wave start with backend after death or in offline mode
    // Player can keep playing locally but won't get fresh upgrades from backend
    if (GameManager.getPlayerStats().isDead || isOfflineMode) {
      console.log('[WAVE VALIDATION] Skipping wave start sync - player is dead or offline (sandbox mode)')
      // Reset local state for sandbox play
      this.waveStartTime = Date.now()
      this.frameCount = 0
      this.frameSamples = []
      this.enemyDeaths = []
      this.totalKills = 0
      this.totalDamage = 0
      this.hits = {}
      this.dotDamage = 0
      this.damageTaken = 0
      this.fragmentsEarnedThisWave = emptyFragments()
      this.wavePlan = null
      this.plannedKills = []
      this.shotsFired = []
      this.shotFrames = []
      this.waveStartFrame = null

      // Roll a fresh offer whenever this is a wave we haven't rolled for yet.
      if (this.offeredUpgrades.length === 0 || this.offeredUpgradesWave !== waveNumber) {
        this.offeredUpgrades = this.rollUpgradesOffline(waveNumber, true)
        this.offeredUpgradesWave = waveNumber
      }

      return this.offeredUpgrades // Return cached upgrades for sandbox play
    }

    try {
      if (!token) {
        console.error('No auth token found')
        return null
      }

      const response = await axios.post('/api/waves/start', {
        wave_number: waveNumber,
        seed: seed,
        attack_type: getEquippedAttackType()
      }, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })

      console.log('Full response.data from backend:', response.data)

      this.waveToken = response.data.token
      this.offeredUpgrades = response.data.offered_upgrades

      // Keep the client's attack selection aligned with the server's save: a
      // new run persists what was picked here, and a reload recovers it after
      // sessionStorage was lost with the tab.
      if (response.data.attack_type) {
        sessionStorage.setItem('selectedAttack', response.data.attack_type)
      }
      this.waveStartTime = Date.now()
      this.frameCount = 0
      this.frameSamples = []
      this.enemyDeaths = []
      this.totalKills = 0
      this.totalDamage = 0
      this.hits = {}
      this.dotDamage = 0
      this.damageTaken = 0
      this.fragmentsEarnedThisWave = emptyFragments()
      this.wavePlan = response.data.wave_plan ?? null
      this.plannedKills = []
      this.shotsFired = []
      this.shotFrames = []
      this.waveStartFrame = null

      this.pendingBuffs = response.data.pending_buffs ?? []

      // The server's wallet is authoritative (a new run's starting fragments
      // on wave 1, and a converted old points save).
      if (response.data.fragments) {
        GameManager.updatePlayerStats({ fragments: response.data.fragments })
      }

      console.log(`Wave ${waveNumber} started. Token expires in ${response.data.expires_in}s`)
      console.log('Stored offeredUpgrades:', this.offeredUpgrades)
      console.log('Type of first upgrade:', typeof this.offeredUpgrades[0])

      return this.offeredUpgrades
    } catch (error) {
      console.error('Failed to start wave:', error)
      return null
    }
  }

  /**
   * Sample current frame data (call every 30-60 frames)
   */
  sampleFrame(playerX: number, playerY: number, playerVX: number, playerVY: number, playerHealth: number) {
    const sample: FrameSample = {
      frame: this.frameCount,
      timestamp: Date.now() - this.waveStartTime,
      player: {
        x: Math.round(playerX),
        y: Math.round(playerY),
        vx: Math.round(playerVX * 10) / 10,
        vy: Math.round(playerVY * 10) / 10,
        health: playerHealth
      }
    }

    this.frameSamples.push(sample)

    // Limit frame samples to prevent excessive data
    if (this.frameSamples.length > 200) {
      // Keep every other sample
      this.frameSamples = this.frameSamples.filter((_, i) => i % 2 === 0)
    }
  }

  /**
   * Record an enemy death
   */
  recordEnemyDeath(enemyType: string, x: number, y: number) {
    // GUARD: Don't track wave stats after death
    if (GameManager.getPlayerStats().isDead) {
      return
    }

    this.enemyDeaths.push({
      type: enemyType.toLowerCase(),
      x: Math.round(x),
      y: Math.round(y),
      frame: this.frameCount
    })
    this.totalKills++
  }

  /**
   * Record damage dealt
   */
  recordDamage(damage: number, source: 'primary' | 'explosion' | 'dot', signature: string) {
    // GUARD: Don't track wave stats after death
    if (GameManager.getPlayerStats().isDead) {
      return
    }

    if (source === 'dot') {
      this.dotDamage += damage
      return
    }

    const bucket = this.hits[signature] ??= { primary: 0, explosion: 0 }
    bucket[source]++
    this.totalDamage += Math.round(damage)
  }

  /**
   * Record damage taken by player
   */
  recordDamageTaken(damage: number) {
    // GUARD: Don't track wave stats after death
    if (GameManager.getPlayerStats().isDead) {
      return
    }

    this.damageTaken += Math.round(damage)
  }

  /**
   * Record the fragments a kill paid out
   */
  recordFragmentsEarned(counts: FragmentCounts) {
    // GUARD: Don't track wave stats after death
    if (GameManager.getPlayerStats().isDead) {
      return
    }

    this.fragmentsEarnedThisWave = addFragmentCounts(this.fragmentsEarnedThisWave, counts)
  }

  getFragmentsEarned(): FragmentCounts {
    return this.fragmentsEarnedThisWave
  }

  /** Record that a planned enemy paid out, by its index in the server's plan. */
  /** Saved between-waves buffs from the last start response; empties the list. */
  takePendingBuffs(): BundleBuffRoll[] {
    const buffs = this.pendingBuffs
    this.pendingBuffs = []
    return buffs
  }

  recordPlannedKill(planIndex: number) {
    if (GameManager.getPlayerStats().isDead) {
      return
    }
    this.plannedKills.push(planIndex)
  }

  /** The server's plan for this wave, or null offline (WaveManager rolls its own). */
  getWavePlan(wave: number): WavePlanData | null {
    return this.wavePlan && this.wavePlan.wave === wave ? this.wavePlan : null
  }

  /**
   * Record a weapon discharge (one per cooldown-gated Player.shoot() call -
   * NOT one per hit; a single discharge can produce many hits at once via
   * polygon-vertex fanout, buckshot pellets, and pierce).
   */
  recordShotFired() {
    // GUARD: Don't track wave stats after death
    if (GameManager.getPlayerStats().isDead) {
      return
    }
    // Intermission shots can't hit anything (MainScene clears them on Start
    // Wave), and would only skew fire-rate checks and run accuracy analytics.
    if (this.waveStartFrame === null) {
      return
    }

    this.shotsFired.push(Date.now() - this.waveStartTime)
    this.shotFrames.push(this.frameCount)

    // Bound payload size for very long waves. Thinning (rather than
    // dropping the tail) only ever widens the gaps the backend sees between
    // consecutive entries, which can only make the per-shot cooldown check
    // MORE lenient, never flag a false positive.
    if (this.shotsFired.length > 3000) {
      this.shotsFired = this.shotsFired.filter((_, i) => i % 2 === 0)
      this.shotFrames = this.shotFrames.filter((_, i) => i % 2 === 0)
    }
  }

  /**
   * Increment frame counter
   */
  incrementFrame() {
    this.frameCount++
  }

  /**
   * The player pressed Start Wave. Queued bundle buffs start on this frame.
   * Intermission samples are dropped so they can't use up sampleFrame's cap
   * and thin out the wave's own. The last one stays as the anchor for the
   * first in-wave movement interval.
   */
  markWaveStart() {
    this.waveStartFrame = this.frameCount
    this.frameSamples = this.frameSamples.slice(-1)
  }

  /**
   * Complete wave (or submit the final partial wave on death) and submit to
   * backend for validation.
   */
  async completeWave(waveNumber: number, isDeath: boolean = false): Promise<{ success: boolean; errors?: string[] }> {
    // Check for offline mode (no auth token)
    const token = localStorage.getItem('token')
    const isOfflineMode = !token

    // GUARD: Skip in offline/sandbox mode always. Skip on a stale/non-death
    // "already dead" completion (shouldn't normally happen), but NOT when
    // this call IS the death submission itself - isDeath=true is expected to
    // fire exactly when the player is already dead.
    if (isOfflineMode || (GameManager.getPlayerStats().isDead && !isDeath)) {
      console.log('[WAVE VALIDATION] Skipping wave completion - player is dead or offline (sandbox mode)')
      return { success: true } // Return success to not block game flow
    }

    if (!this.waveToken) {
      console.error('No wave token - wave was not started properly')
      return { success: false, errors: ['No wave token'] }
    }

    try {
      if (!token) {
        console.error('No auth token found')
        return { success: false, errors: ['Not authenticated'] }
      }

      // Get currently applied upgrades (including duplicates for stackable upgrades)
      const appliedUpgrades = GameManager.getState().appliedUpgrades

      // Get current player health
      const currentHealth = GameManager.getState().playerStats.health

      const response = await axios.post('/api/waves/complete', {
        token: this.waveToken,
        wave: waveNumber,
        kills: this.totalKills,
        total_damage: this.totalDamage + Math.round(this.dotDamage),
        hits: this.hits,
        dot_damage: Math.round(this.dotDamage),
        current_health: currentHealth,
        damage_taken: this.damageTaken,
        frame_samples: this.frameSamples,
        enemy_deaths: this.enemyDeaths,
        upgrades_used: appliedUpgrades,
        planned_kills: this.plannedKills,
        fragments_earned: this.fragmentsEarnedThisWave,
        shots_fired: this.shotsFired,
        shot_frames: this.shotFrames,
        wave_start_frame: this.waveStartFrame,
        is_death: isDeath
      }, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })

      // Sync the authoritative wallet (planned kills + wave bonus) back to
      // GameManager regardless of pass/fail - the server still credits
      // fragments on non-critical validation failures.
      if (response.data.fragments) {
        GameManager.updatePlayerStats({ fragments: response.data.fragments })
      }

      if (response.data.success) {
        console.log(`Wave ${waveNumber} completed and validated`)
        return { success: true }
      } else {
        console.warn('Wave validation failed:', response.data.errors)
        return { success: false, errors: response.data.errors }
      }
    } catch (error: any) {
      console.error('Failed to complete wave:', error)
      return {
        success: false,
        errors: [error.response?.data?.detail || 'Network error']
      }
    } finally {
      // Reset for next wave
      this.waveToken = null
      this.fragmentsEarnedThisWave = emptyFragments()
      this.plannedKills = []
      this.shotsFired = []
      this.shotFrames = []
    }
  }

  /**
   * Select an upgrade (validates with backend)
   * Returns the new wallet from backend (authoritative)
   */
  async selectUpgrade(upgradeId: string, waveNumber: number): Promise<{success: boolean, fragments?: FragmentCounts}> {
    // Check for offline mode (no auth token)
    const token = localStorage.getItem('token')
    const isOfflineMode = !token

    // GUARD: Don't sync upgrades with backend after death or in offline mode
    // Player can still apply upgrades locally for fun, but deduct fragments locally
    if (GameManager.getPlayerStats().isDead || isOfflineMode) {
      console.log('[WAVE VALIDATION] Player is dead or offline - applying upgrade locally (sandbox mode)')

      const upgrade = getUpgrade(upgradeId)
      const stats = GameManager.getPlayerStats()
      const fragments = (upgrade && payFragments(stats.fragments, this.getOfferPrice(upgrade), this.autoConvert)) ?? stats.fragments
      GameManager.updatePlayerStats({ fragments })

      this.markOfferPurchased(upgradeId)

      console.log(`[WAVE VALIDATION] Local upgrade purchase: ${upgradeId}, new wallet:`, fragments)
      return { success: true, fragments }
    }

    try {
      if (!token) {
        console.error('No auth token found')
        return {success: false}
      }

      const response = await axios.post('/api/waves/select-upgrade', {
        upgrade_id: upgradeId,
        wave: waveNumber,
        // The server only converts when the shop toggle is on, same as offline.
        auto_convert: this.autoConvert
      }, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })

      if (response.data.success) {
        console.log(`Upgrade ${upgradeId} applied and validated, new wallet:`, response.data.fragments)
        this.markOfferPurchased(upgradeId)
        return {
          success: true,
          fragments: response.data.fragments
        }
      }

      return {success: false}
    } catch (error: any) {
      console.error('Failed to select upgrade:', error)
      return {success: false}
    }
  }

  /**
   * What buying this upgrade from the current offer costs, discount included.
   * Reads the same entry markOfferPurchased will mark.
   */
  getOfferPrice(upgrade: { id: string; rarity: RarityID; cost: number }): FragmentPrice {
    const entry = this.offeredUpgrades.find(
      (u: any) => u && typeof u === 'object' && u.id === upgrade.id && u.purchased !== true
    )
    return getRollPrice(upgrade, entry?.discounted === true, NormalDifficulty)
  }

  /**
   * Convert fragments between tiers. Online, the server works out the cost
   * and returns the authoritative wallet.
   */
  async convertFragments(from: RarityID, to: RarityID, amount: number): Promise<boolean> {
    const token = localStorage.getItem('token')
    const stats = GameManager.getPlayerStats()

    if (stats.isDead || !token) {
      const fragments = convertFragments(stats.fragments, from, to, amount)
      if (!fragments) return false
      GameManager.updatePlayerStats({ fragments })
      return true
    }

    try {
      const response = await axios.post('/api/waves/convert-fragments', { from_tier: from, to_tier: to, amount }, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })
      if (!response.data.success) return false
      GameManager.updatePlayerStats({ fragments: response.data.fragments })
      return true
    } catch (error: any) {
      console.error('Failed to convert fragments:', error)
      return false
    }
  }

  /**
   * Mark the offer entry bought, exactly as the backend's /select-upgrade
   * does to game_save.offered_upgrades (first unpurchased instance only,
   * so a stackable offered twice still has a second buyable card). Keeps
   * getPendingOfferIds() and a reopened shop in step with the server.
   */
  private markOfferPurchased(upgradeId: string): void {
    const offerEntry = this.offeredUpgrades.find(
      (u: any) => u && typeof u === 'object' && u.id === upgradeId && u.purchased !== true
    )
    if (offerEntry) offerEntry.purchased = true
  }

  /**
   * Collect a mid-wave upgrade bundle (online mode only - caller is
   * responsible for the offline/sandbox fallback, since there's no backend
   * to roll against). Backend rolls the bundle's tier and contents itself
   * and grants them for free; returns the granted upgrade ids to apply
   * locally.
   */
  /** The wave-validation token currently in play, or null between waves. */
  getWaveToken(): string | null {
    return this.waveToken
  }

  async collectBundle(waveNumber: number, bundleTier: number): Promise<{ success: boolean; upgradeIds?: string[]; buffs?: BundleBuffRoll[] }> {
    const token = localStorage.getItem('token')
    if (!token) return { success: false }

    // Bundle pickups must be tied to the wave-validation token currently
    // in play - (user, wave) alone isn't a unique enough key server-side
    // (see collect_upgrade_bundle), and with no token there's nothing valid
    // to grant against anyway.
    if (!this.waveToken) {
      console.error('Bundle pickup attempted with no active wave token')
      return { success: false }
    }

    try {
      const response = await axios.post('/api/waves/bundle-pickup', {
        wave: waveNumber,
        bundle_tier: bundleTier,
        token: this.waveToken,
        // Whether the wave-select offer is still buyable, which the server
        // can't work out for itself: /waves/start fires a wave early (at the
        // *previous* wave's completion) and nothing is posted when the player
        // actually presses Start Wave, so a between-waves pickup and a
        // mid-wave one are the same request server-side. Gates the offer
        // exclusion in collect_upgrade_bundle - see isOfferOpen. Only ever
        // widens the loot pool by the <=3 ids the player could simply have
        // bought, so a client lying about it gains nothing.
        offer_open: this.isOfferOpen(),
        // Ticks since this token was issued, the same clock buff timers run
        // on. The server starts any granted buff's window here.
        frame: this.frameCount
      }, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })

      return { success: !!response.data.success, upgradeIds: response.data.upgrade_ids, buffs: response.data.buffs }
    } catch (error: any) {
      console.error('Bundle pickup failed:', error)
      return { success: false }
    }
  }

  /**
   * Get offered upgrades for this wave
   */
  getOfferedUpgrades(): any[] {
    console.log('WaveValidation.getOfferedUpgrades() called, returning:', this.offeredUpgrades)
    return this.offeredUpgrades
  }

  /**
   * Whether the wave-select offer is still on the table — i.e. the player can
   * still act on those three cards.
   *
   * True exactly between a wave completing and the next one starting:
   * GameManager.completeWave() clears isWaveActive, WaveManager.startWave()
   * sets it again once the player presses Start Wave. The scene keeps running
   * behind the wave-complete screen and the modal, which is the whole reason
   * the offer and a bundle roll can collide.
   *
   * Once the wave is underway the offer is dead - there's no mid-wave reroll
   * and no way to buy from it - so it must stop constraining bundle rolls,
   * even though the ids stay cached in offeredUpgrades until the next
   * wave-completion roll replaces them. Otherwise every wave you started
   * without clearing the shop (the normal case - you usually can't afford all
   * three) would quietly hold those ids out of the loot pool for the whole
   * wave, biasing bundles away from exactly the expensive upgrades you
   * couldn't buy.
   */
  private isOfferOpen(): boolean {
    return !GameManager.getState().isWaveActive
  }

  /**
   * Ids in the current wave-select offer the player hasn't bought yet.
   *
   * Bundle rolls exclude these so loot can never hand out something the shop
   * is about to sell. The offer is rolled at wave *completion*
   * (GameManager.completeWave pre-loads the next wave), which is before the
   * player has walked over the bundles still lying on the ground and before
   * the modal is even opened - so without this, the two rolls each see the
   * upgrade as unowned and can both pick it. On a one-stack upgrade
   * (ricochet) that leaves a card in the modal that can never be bought.
   *
   * Empty once the wave is underway (see isOfferOpen) - the cached ids hang
   * around until the next wave-completion roll, but they're no longer
   * buyable, so they must stop constraining bundle rolls. Within the window,
   * an id leaves the set as soon as it's bought, or wholesale when a reroll
   * swaps the offer out (so a rerolled-away id is bundle-eligible again
   * immediately, and can be re-offered later - nothing records what was
   * rerolled past; there is no "decline").
   *
   * Entries are `{ id, purchased }` from the backend (or the offline roll),
   * but /waves/start has historically also returned bare id strings - handle
   * both, same as UpgradeModal's loader does.
   *
   * Mirrored server-side in wave_service.collect_upgrade_bundle, which gets
   * the same window from the pickup request's offer_open flag.
   */
  getPendingOfferIds(): string[] {
    if (!this.isOfferOpen()) return []

    const ids: string[] = []
    for (const entry of this.offeredUpgrades) {
      if (typeof entry === 'string') {
        ids.push(entry)
      } else if (entry && typeof entry.id === 'string' && entry.purchased !== true) {
        ids.push(entry.id)
      }
    }
    return ids
  }

  /**
   * Reroll upgrades for the current wave
   */
  async rerollUpgrades(wave: number): Promise<{ upgrades: any[], fragments?: FragmentCounts } | null> {
    // After death OR if offline (no auth token), use sandbox mode
    const token = localStorage.getItem('token')
    const isOfflineMode = !token

    if (GameManager.getPlayerStats().isDead || isOfflineMode) {
      console.log('[WAVE VALIDATION] Player is dead - using local reroll (sandbox mode)')
      // Deduct fragments locally
      const stats = GameManager.getPlayerStats()
      if (!canAffordFragments(stats.fragments, REROLL_PRICE)) {
        console.log('[WAVE VALIDATION] Not enough fragments for reroll')
        return null
      }
      const fragments = spendFragments(stats.fragments, REROLL_PRICE)
      GameManager.updatePlayerStats({ fragments })

      // A reroll never re-forces the variant pity offer — a player who doesn't
      // want the guaranteed variant paid to get out of it.
      this.offeredUpgrades = this.rollUpgradesOffline(wave, false)
      // Keep the cache keyed to this wave, so a startWave call for the same
      // wave (scene reload, completeWave preload) doesn't undo the reroll the
      // player just paid for - or re-force the pity offer they rerolled out of.
      this.offeredUpgradesWave = wave

      console.log('[WAVE VALIDATION] Local reroll - new upgrades:', this.offeredUpgrades)
      return { upgrades: this.offeredUpgrades, fragments }
    }

    try {
      const token = localStorage.getItem('token')
      if (!token) {
        console.error('No auth token found')
        return null
      }

      const response = await axios.post('/api/waves/reroll', {
        wave: wave,
        // Same reasoning as bundle-pickup: the exact token string tells the
        // backend which open wave token this reroll belongs to, so it's
        // recorded into that wave's run-analytics snapshot at /waves/complete.
        token: this.waveToken
      }, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })

      if (response.data.success) {
        // Update the offered upgrades with the new ones
        this.offeredUpgrades = response.data.offered_upgrades
        console.log('Rerolled upgrades:', this.offeredUpgrades)
        console.log('New wallet after reroll:', response.data.fragments)

        // Return both upgrades and the new wallet
        return {
          upgrades: this.offeredUpgrades,
          fragments: response.data.fragments
        }
      }

      return null
    } catch (error: any) {
      console.error('Failed to reroll upgrades:', error)
      console.error('Error response:', error.response?.data)
      console.error('Error status:', error.response?.status)
      return null
    }
  }

  /**
   * Get current stats for debugging
   */
  getStats() {
    return {
      frameCount: this.frameCount,
      frameSamples: this.frameSamples.length,
      enemyDeaths: this.enemyDeaths.length,
      totalKills: this.totalKills,
      totalDamage: this.totalDamage,
      hits: this.hits,
      dotDamage: this.dotDamage,
      damageTaken: this.damageTaken,
      hasToken: !!this.waveToken
    }
  }
}

// Singleton instance
export const waveValidation = new WaveValidationService()
