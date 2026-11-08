import type { RarityID } from '../game/data/ID'
import { FRAGMENT_COLORS, FRAGMENT_TIERS, fragmentPolygon, type FragmentCounts } from '../game/systems/FragmentBudget'

export default function FragmentIcon({ tier, size = 14 }: { tier: RarityID; size?: number }) {
  // Radius leaves room for the stroke inside the 24-unit box.
  const points = fragmentPolygon(tier, 9.5, 12, 12).map(p => `${p.x},${p.y}`).join(' ')
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="shrink-0" aria-label={`${tier} fragment`}>
      <polygon points={points} fill="none" stroke={FRAGMENT_COLORS[tier]} strokeWidth={4.0} strokeLinejoin="round" />
    </svg>
  )
}

/**
 * All five tiers, always, so the layout doesn't jump as counts appear.
 *
 * `vertical` stacks the tiers in a right-aligned column with the icons on the
 * right edge, so they line up in a column whatever the counts' widths. Used by the HUD on
 * portrait phones, where five counts side by side don't fit across the screen.
 */
export function FragmentRow({ counts, size = 14, className = '', vertical = false }: { counts: FragmentCounts; size?: number; className?: string; vertical?: boolean }) {
  return (
    <div className={`flex tabular-nums ${vertical ? 'flex-col items-end gap-0.5' : 'items-center gap-2'} ${className}`}>
      {FRAGMENT_TIERS.map(tier => (
        <div key={tier} className={`flex items-center gap-1 ${vertical ? 'flex-row-reverse' : ''}`} style={{ color: FRAGMENT_COLORS[tier] }}>
          <FragmentIcon tier={tier} size={size} />
          <span>{counts[tier].toLocaleString()}</span>
        </div>
      ))}
    </div>
  )
}