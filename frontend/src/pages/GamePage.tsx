import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Game } from 'phaser'
import { gameConfig } from '../game/core/GameConfig'
import UpgradeModal from '../components/UpgradeModal'
import WaveComplete from '../components/WaveComplete'
import IntermissionBar from '../components/IntermissionBar'
import GameHUD from '../components/GameHUD'
import PauseMenu from '../components/PauseMenu'
import DevTools from '../components/DevTools'
import PerfOverlay from '../components/PerfOverlay'
import AbilityDisplay from '../components/AbilityDisplay'
import BuffBar from '../components/BuffBar'
import type { AbilitySlotState } from '../game/systems/AbilitySystem'
import type { BuffSlotState } from '../game/buffs/Buff'
import { EventBus } from '../game/core/EventBus'
import { SaveManager } from '../game/services/SaveManager'
import { GameManager } from '../game/core/GameManager'
import { IS_MOBILE } from '../game/core/Device'
import { waveValidation } from '../game/services/WaveValidation'
import { emptyFragments } from '../game/systems/FragmentBudget'

export default function GamePage() {
  const navigate = useNavigate()
  const gameRef = useRef<Game | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [isPaused, setIsPaused] = useState(false)
  const [showUpgrades, setShowUpgrades] = useState(false)
  const [showWaveComplete, setShowWaveComplete] = useState(false)
  // Between waves with the next wave's token loaded (see 'intermission-start')
  const [intermission, setIntermission] = useState(false)
  const [waveData, setWaveData] = useState({ wave: 1, bonus: emptyFragments() })
  const [playerStats, setPlayerStats] = useState({ health: 100, maxHealth: 100, fragments: emptyFragments(), kills: 0 })
  const [selectedAttack, setSelectedAttack] = useState('bullet')
  const [showCollisionBoxes, setShowCollisionBoxes] = useState(false)
  const [abilitySlots, setAbilitySlots] = useState<AbilitySlotState[]>([])
  // Every registered ability, owned or not — the mobile pads sit in fixed slots,
  // so their layout depends on the full count rather than on what is owned yet.
  const [abilityBindingCount, setAbilityBindingCount] = useState(0)
  const [buffs, setBuffs] = useState<BuffSlotState[]>([])
  // Set when the BuffBar is tapped, so the pause menu opens straight on ViewBuffs
  const [pauseView, setPauseView] = useState<'buffs' | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Store last known game state in ref to survive game destruction
  const lastGameStateRef = useRef<any>(null)
  // Track if death save has been completed to prevent overwriting it
  const deathSaveCompletedRef = useRef(false)

  useEffect(() => {
    const initGame = async () => {
      // Check if we're playing offline (sandbox mode)
      const playOffline = sessionStorage.getItem('playOffline')

      if (playOffline === 'true') {
        console.log('[OFFLINE] Starting game in sandbox mode')
        // Set the player as dead immediately to start in sandbox mode
        const initialState = GameManager.getState()
        GameManager.updatePlayerStats({
          ...initialState.playerStats,
          isDead: true
        })

        // Clear the flag
        sessionStorage.removeItem('playOffline')
      }

      // Check if we're loading a sandbox save (MainMenu has already restored state in memory)
      const loadLocalSave = sessionStorage.getItem('loadLocalSave')

      if (loadLocalSave === 'true') {
        console.log('[LOCAL LOAD] Syncing HUD from restored sandbox state')
        const state = GameManager.getState()
        setWaveData(prev => ({ ...prev, wave: state.wave }))
        setPlayerStats({
          health: state.playerStats.health,
          maxHealth: state.playerStats.maxHealth,
          fragments: state.playerStats.fragments,
          kills: state.playerStats.kills
        })
        lastGameStateRef.current = state
        sessionStorage.removeItem('loadLocalSave')
      }

      // Check if we're loading a saved game
      const loadSavedGame = sessionStorage.getItem('loadSavedGame')

      if (loadSavedGame === 'true') {
        // Load saved game state using SaveManager
        const savedData = await SaveManager.loadFullGame()

        // If we tried to load but failed (returns null), it means the save was invalid/game_over
        if (!savedData) {
          console.log('[LOAD] Failed to load save - save is marked as game over or invalid')
          setLoadError('This save has ended. Starting a new game...')
          // Redirect to main menu after a short delay so user can see the message
          setTimeout(() => {
            navigate('/')
          }, 1500)
          sessionStorage.removeItem('loadSavedGame')
          return
        }

        // Restore game state before creating the game
        SaveManager.restoreGameState(savedData)
        console.log('Loaded saved game from wave', savedData.gameStats.currentWave)

        // Update HUD to show the loaded wave immediately (don't wait for wave-start event)
        setWaveData(prev => ({ ...prev, wave: savedData.gameStats.currentWave }))

        // Update player stats HUD to show loaded values immediately
        setPlayerStats({
          health: savedData.playerState.currentHealth,
          maxHealth: savedData.playerState.currentMaxHealth,
          fragments: GameManager.getPlayerStats().fragments,
          kills: savedData.gameStats.currentKills
        })

        // Initialize ref with restored state
        lastGameStateRef.current = GameManager.getState()
        // The flag stays set so a page refresh reloads this save too.
      }

      // Get selected attack from sessionStorage
      const attack = sessionStorage.getItem('selectedAttack') || 'bullet'
      setSelectedAttack(attack)

      if (containerRef.current && !gameRef.current) {
        gameRef.current = new Game({
          ...gameConfig,
          parent: containerRef.current
        })
      }

      // Initialize ref with initial game state after game is created
      // Use setTimeout to ensure game has fully initialized
      setTimeout(() => {
        if (!lastGameStateRef.current) {
          const initialState = GameManager.getState()
          if (initialState && initialState.wave && initialState.wave > 0) {
            lastGameStateRef.current = initialState
            console.log('Initialized ref with initial game state, wave:', initialState.wave, 'fragments:', initialState.playerStats.fragments)
          }
        }
      }, 100)
    }

    initGame()

    // Listen for game events
    EventBus.on('wave-start', (wave: number) => {
      // Update wave number immediately when wave starts
      setWaveData(prev => ({ ...prev, wave }))
      // A started online wave means the server save exists; refreshing from
      // here on must reload it instead of starting a fresh run at wave 1.
      if (localStorage.getItem('token') && !GameManager.getPlayerStats().isDead) {
        sessionStorage.setItem('loadSavedGame', 'true')
      }
      // Update ref with latest game state
      lastGameStateRef.current = GameManager.getState()
    })

    EventBus.on('wave-complete', (data) => {
      setWaveData(data)
      setShowWaveComplete(true)
      // GameManager.completeWave emits this after pre-loading the next token
      setIntermission(true)
      // Update ref with latest game state
      lastGameStateRef.current = GameManager.getState()
    })

    EventBus.on('intermission-start', () => {
      setIntermission(true)
    })

    // Mobile Play button (TouchControlManager). Only shown once the token is loaded.
    EventBus.on('request-start-wave', () => handleStartWave())

    EventBus.on('show-upgrades', () => {
      setShowUpgrades(true)
    })

    EventBus.on('player-stats-update', (stats) => {
      // console.log(`[GamePage] Stats update received - kills: ${stats.kills}`)
      setPlayerStats(stats)
      // Update ref with latest game state to survive component destruction
      lastGameStateRef.current = GameManager.getState()
    })

    EventBus.on('game-pause', () => setIsPaused(true))
    EventBus.on('game-resume', () => {
      setIsPaused(false)
      setPauseView(undefined)
    })

    // On death, submit the final (partial) wave for validation - this is
    // what actually credits its kills/fragments and freezes death_state
    // server-side now (online only; offline/sandbox stays fully local via
    // freezeDeathState below, already called synchronously from
    // GameManager.takeDamage() at the exact moment of death).
    EventBus.on('player-death', () => {
      // Only submit once on death (event fires every frame while dead)
      if (deathSaveCompletedRef.current) {
        return
      }
      deathSaveCompletedRef.current = true

      const state = GameManager.getState()
      console.log('[DEATH] Event triggered - submitting final wave for validation. State:', { wave: state.wave, fragments: state.playerStats.fragments, kills: state.playerStats.kills })

      waveValidation.completeWave(state.wave, true).then(result => {
        console.log('[DEATH] Wave-on-death submission result:', result)
      })
    })

    // Listen for ability state updates
    EventBus.on('ability-state-update', (state) => {
      setAbilitySlots(state.slots)
      setAbilityBindingCount(state.bindingCount)
    })

    EventBus.on('buff-state-update', setBuffs)

    // Poll for ability and buff state (cooldowns and timers change constantly)
    const abilityInterval = setInterval(() => {
      EventBus.emit('request-ability-state')
      EventBus.emit('request-buff-state')
    }, 100) // Update 10 times per second

    // Removed upgrade-applied listener - now handled by Start Wave button

    // Add ESC key handler for pause/resume (DOM level, works even when scene is paused)
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const state = GameManager.getState()
        if (state.isPaused) {
          GameManager.resume()
        } else {
          GameManager.pause()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)

    // Nothing to save on quit/tab-close: completed waves and deaths already
    // persisted server-side at the moment they happened. Quitting mid-wave
    // (alive) intentionally does not checkpoint in-progress kills/health -
    // see the persistence-anti-cheat-redesign plan for why.

    return () => {
      clearInterval(abilityInterval)

      if (gameRef.current) {
        gameRef.current.destroy(true)
        gameRef.current = null
      }
      EventBus.removeAllListeners()
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  const handleStartWave = useCallback(() => {
    // startNextWave sets isWaveActive synchronously, so a double press can't start two waves
    if (GameManager.getState().isWaveActive) return
    setShowUpgrades(false)
    setIntermission(false)
    EventBus.emit('start-next-wave')
  }, [])

  const handleToggleShop = useCallback(() => {
    setShowUpgrades(!showUpgrades)
    EventBus.emit(showUpgrades ? 'hide-upgrades' : 'show-upgrades')
  }, [showUpgrades])

  const handleCloseShop = () => {
    setShowUpgrades(false)
    EventBus.emit('hide-upgrades')
  }

  const handleOpenShopFromPause = () => {
    GameManager.resume()
    setShowUpgrades(true)
    EventBus.emit('show-upgrades')
  }

  const handleWaveCompleteContinue = () => {
    setShowWaveComplete(false)
  }

  return (
    <div className="w-full h-full relative">
      {loadError && (
        <div className="fixed inset-0 bg-polygon-darker/95 flex flex-col items-center justify-center z-50">
          <div className="text-center space-y-4">
            <h2 className="text-3xl font-bold text-red-500">INVALID SAVE</h2>
            <p className="text-lg text-gray-300">{loadError}</p>
            <div className="mt-8 animate-pulse">
              <p className="text-sm text-gray-400">Returning to menu...</p>
            </div>
          </div>
        </div>
      )}
      
      <div ref={containerRef} className="w-full h-full" />

      {/* Perf readout. Separate from DevTools because it has to stay legible
          while playing, and the DevTools panel covers the screen on mobile.
          Enable with Settings > Show FPS (+ Show Diagnostics for the timings),
          or ?perf=1 in the URL. */}
      <PerfOverlay />

      <GameHUD
        health={playerStats.health}
        maxHealth={playerStats.maxHealth}
        fragments={playerStats.fragments}
        kills={playerStats.kills}
        wave={waveData.wave}
      />

      <AbilityDisplay slots={abilitySlots} bindingCount={abilityBindingCount} />

      <BuffBar
        buffs={buffs}
        onOpen={() => {
          setPauseView('buffs')
          GameManager.pause()
        }}
      />

      {isPaused && (
        <PauseMenu
          buffs={buffs}
          initialView={pauseView}
          onOpenShop={intermission && !showUpgrades ? handleOpenShopFromPause : undefined}
          onResume={() => GameManager.resume()}
          onQuit={() => {
            // Nothing to save here - see the beforeunload comment above.
            window.location.href = '/'
          }}
        />
      )}

      {showWaveComplete && (
        <WaveComplete
          wave={waveData.wave}
          bonus={waveData.bonus}
          onContinue={handleWaveCompleteContinue}
        />
      )}

      {!IS_MOBILE && intermission && !showWaveComplete && (
        <IntermissionBar
          wave={waveData.wave}
          shopOpen={showUpgrades}
          onToggleShop={handleToggleShop}
          onStartWave={handleStartWave}
        />
      )}

      {showUpgrades && (
        <UpgradeModal
          onStartWave={handleStartWave}
          onClose={handleCloseShop}
          fragments={playerStats.fragments}
          selectedAttack={selectedAttack}
        />
      )}

      <DevTools
        onToggleCollisionBoxes={() => {
          setShowCollisionBoxes(!showCollisionBoxes)
          EventBus.emit('toggle-collision-boxes' as any, !showCollisionBoxes)
        }}
        showCollisionBoxes={showCollisionBoxes}
      />
    </div>
  )
}
