import { useState } from 'react'
import SaveGameModal from './SaveGameModal'
import ViewUpgrades from './ViewUpgrades'
import ViewBuffs from './ViewBuffs'
import SettingsPanel from './SettingsPanel'
import type { BuffSlotState } from '../game/buffs/Buff'

interface PauseMenuProps {
  onResume: () => void
  onQuit: () => void
  buffs: BuffSlotState[]
  /** 'buffs' when opened by tapping the BuffBar. BACK still lands on the menu. */
  initialView?: 'buffs'
  /** Set only during the intermission: resumes and opens the shop. */
  onOpenShop?: () => void
}

export default function PauseMenu({ onResume, onQuit, buffs, initialView, onOpenShop }: PauseMenuProps) {
  // export saves
  const [showSaveModal, setShowSaveModal] = useState(false)
  const [showUpgrades, setShowUpgrades] = useState(false)
  const [showBuffs, setShowBuffs] = useState(initialView === 'buffs')
  const [showSettings, setShowSettings] = useState(false)
  const isSandbox = !localStorage.getItem('token')
  //

  if (showUpgrades) {
    return <ViewUpgrades onBack={() => setShowUpgrades(false)} />
  }

  if (showBuffs) {
    return <ViewBuffs buffs={buffs} onBack={() => setShowBuffs(false)} />
  }

  if (showSettings) {
    return (
      <SettingsPanel
        onBack={() => setShowSettings(false)}
        backLabel="BACK"
        className="absolute inset-0 bg-black/90 z-[110]"
      />
    )
  }

  return (
    <>
    {/* The overlay is the scroll container; the inner min-h-full column centers the
        menu when it fits and grows past the screen when it doesn't (landscape phone).
        Centering directly on the overlay instead would clip BOTH ends with nothing to
        scroll to. touch-pan-y re-allows the swipe that body's touch-action: none blocks. */}
    <div className="absolute inset-0 bg-black/80 z-[100] overflow-y-auto overscroll-contain touch-pan-y">
     <div className="min-h-full flex flex-col items-center justify-center py-8">
      <h2 className="text-4xl font-bold text-polygon-primary mb-8">PAUSED</h2>

      <div className="flex flex-col gap-4 w-64">
        <button
          onClick={onResume}
          className="px-8 py-4 bg-polygon-primary text-black font-bold text-xl rounded hover:bg-green-400 transition-all"
        >
          RESUME
        </button>

        {onOpenShop && (
          <button
            onClick={onOpenShop}
            className="px-8 py-3 border-2 border-polygon-warning text-polygon-warning font-semibold rounded hover:bg-polygon-warning hover:text-black transition-all"
          >
            SHOP
          </button>
        )}

        <button
          onClick={() => setShowUpgrades(true)}
          className="px-8 py-3 border-2 border-polygon-secondary text-polygon-secondary font-semibold rounded hover:bg-polygon-secondary hover:text-black transition-all"
        >
          VIEW UPGRADES
        </button>

        <button
          onClick={() => setShowBuffs(true)}
          className="px-8 py-3 border-2 border-polygon-secondary text-polygon-secondary font-semibold rounded hover:bg-polygon-secondary hover:text-black transition-all"
        >
          VIEW BUFFS{buffs.length > 0 ? ` (${buffs.length})` : ''}
        </button>

        <button
          onClick={() => setShowSettings(true)}
          className="px-8 py-3 border-2 border-polygon-secondary text-polygon-secondary font-semibold rounded hover:bg-polygon-secondary hover:text-black transition-all"
        >
          SETTINGS
        </button>

        {isSandbox && (
          <button
            onClick={() => setShowSaveModal(true)}
            className="px-8 py-3 border-2 border-polygon-secondary text-polygon-secondary font-semibold rounded hover:bg-polygon-secondary hover:text-black transition-all"
          >
            SAVE GAME
          </button>
        )}

        <button
          onClick={onQuit}
          className="px-8 py-3 border-2 border-polygon-danger text-polygon-danger font-semibold rounded hover:bg-polygon-danger hover:text-black transition-all"
        >
          QUIT TO MENU
        </button>
      </div>

      <p className="mt-8 text-gray-500 text-sm">Press ESC to resume</p>
     </div>
    </div>

    {/* Outside the scroller: SaveGameModal is absolute inset-0, and inside a
        scrolled container it would pin to the content's top, not the screen. */}
    {showSaveModal && (
      <SaveGameModal onClose={() => setShowSaveModal(false)} />
    )}
    </>
  )
}