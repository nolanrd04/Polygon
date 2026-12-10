/**
 * Renders the canvas at (up to) the screen's pixel density.
 *
 * `scale.width/height` and camera sizes are then CANVAS pixels. Anything laid out
 * in screen (CSS) pixels must go through `screenSize()` or a ScreenSpaceLayer.
 */
import Phaser from 'phaser'
import { IS_MOBILE } from './Device'
import { SETTINGS } from './SettingsStorage'

/** The most canvas pixels per screen pixel, per axis, at each quality level. */
const QUALITY_CAPS = { low: 1, medium: 1.5, high: 2}

let renderScale = 1

/** Canvas pixels per CSS pixel. */
export function getRenderScale(): number {
  return renderScale
}

/** The viewport size in CSS pixels. */
export function screenSize(scale: Phaser.Scale.ScaleManager): { width: number; height: number } {
  return { width: scale.width / renderScale, height: scale.height / renderScale }
}

function resolveRenderScale(): number {
  const setting = SETTINGS.graphicsQuality
  const quality = setting === 'auto' ? (IS_MOBILE ? 'medium' : 'high') : setting
  const density = Math.min(window.devicePixelRatio || 1, QUALITY_CAPS[quality] ?? 1)
  return Math.max(1, density)
}

/**
 * Applies the quality setting now and keeps the canvas matched to its parent.
 * Replaces Phaser's RESIZE mode, which can only render at CSS pixel size.
 *
 * Call before registering other 'resize' listeners. `apply` re-reads the
 * setting; `unbind` removes the listener.
 */
export function bindRenderResolution(scale: Phaser.Scale.ScaleManager): { apply: () => void; unbind: () => void } {
  const apply = () => {
    const { width: cssWidth, height: cssHeight } = scale.parentSize
    if (cssWidth <= 0 || cssHeight <= 0) return

    const next = resolveRenderScale()
    const width = Math.floor(cssWidth * next)
    const height = Math.floor(cssHeight * next)
    // Also ends the recursion from our own resize() below
    const unchanged = scale.scaleMode === Phaser.Scale.NONE &&
      next === renderScale && scale.width === width && scale.height === height
    if (unchanged) return

    renderScale = next
    scale.scaleMode = Phaser.Scale.NONE
    scale.zoom = 1 / next
    scale.resize(width, height)
    // resize() leaves the CSS size stale when zoom is 1, so always set it
    scale.canvas.style.width = `${cssWidth}px`
    scale.canvas.style.height = `${cssHeight}px`
    scale.refresh()
  }

  // In NONE mode Phaser still reports parent size changes, but no longer follows them
  scale.on('resize', apply)
  apply()

  return { apply, unbind: () => { scale.off('resize', apply) } }
}
