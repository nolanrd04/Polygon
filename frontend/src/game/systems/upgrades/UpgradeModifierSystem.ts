import { UpgradeTargetID, UpgradeStatID } from '../../data/ID'

/**
 * Lets dynamic stat writes stay type-checked: once this passes, obj[key]
 * really is a number and obj is safe to index with any string key.
 */
function isNumericOn(obj: object, key: string): obj is Record<string, number> {
  return key in obj && typeof (obj as Record<string, unknown>)[key] === 'number'
}

/**
 * Manages stat modifiers from upgrades.
 * Modifiers are additive or multiplicative changes to stats.
 */
class UpgradeModifierSystemClass {
  // target -> stat -> total modifier value
  private additiveModifiers: Map<UpgradeTargetID, Map<UpgradeStatID, number>> = new Map()
  private multiplicativeModifiers: Map<UpgradeTargetID, Map<UpgradeStatID, number>> = new Map()

  /**
   * Add a modifier to a target's stat.
   *
   * @param target - What entity to modify (e.g., 'bullet', 'player', 'triangle')
   * @param stat - What stat to modify (e.g., 'damage', 'speed', 'health')
   * @param value - The value to add or multiply
   * @param isMultiplier - If true, value is a multiplier (1.2 = +20%). If false, it's additive (+5)
   * @param curse - If true, need to prevent decrementing values from giong below 0
   */
  addModifier(target: UpgradeTargetID, stat: UpgradeStatID, value: number, isMultiplier: boolean = false, curse?: boolean): void {
    const modifiers = isMultiplier ? this.multiplicativeModifiers : this.additiveModifiers

    if (!modifiers.has(target)) {
      modifiers.set(target, new Map())
    }

    const targetModifiers = modifiers.get(target)!
    const current = targetModifiers.get(stat) || (isMultiplier ? 0 : 0)

    if (isMultiplier) {
      // Add to existing multiplier (so 5% + 5% = 10%, not 10.25%)
      targetModifiers.set(stat, current + value)
    } 
    else
    {
      // apply curse edge cases for additive values
      if (curse && current + value < 0)
      {
        // If already at or below 1, don't let it go negative — do nothing.
        if (current <= 1) return
        // Otherwise clamp to 1 instead of going negative.
        targetModifiers.set(stat, 1)
        return
      }
      // Add to existing value
      targetModifiers.set(stat, current + value)
    }
  }

  /**
   * Get the total additive modifier for a stat.
   *
   * @param target - The entity type (e.g., 'bullet')
   * @param stat - The stat name (e.g., 'damage')
   * @returns The total additive value (e.g., +15 damage from multiple upgrades)
   */
  getAdditiveModifier(target: UpgradeTargetID, stat: UpgradeStatID): number {
    return this.additiveModifiers.get(target)?.get(stat) || 0
  }

  /**
   * Get the total multiplicative modifier for a stat.
   *
   * @param target - The entity type (e.g., 'bullet')
   * @param stat - The stat name (e.g., 'speed')
   * @returns The total multiplier (e.g., 1.5 = 150% = +50%)
   */
  getMultiplicativeModifier(target: UpgradeTargetID, stat: UpgradeStatID): number {
    return this.multiplicativeModifiers.get(target)?.get(stat) || 0
  }

  /**
   * Apply all modifiers to a base value.
   * Formula: (base + additive) * (1 + multiplicative)
   *
   * Example:
   *   base = 10
   *   additive = +5 (from upgrades)
   *   multiplicative = 0.2 (20% boost)
   *   result = (10 + 5) * (1 + 0.2) = 15 * 1.2 = 18
   *
   * @param target - The entity type
   * @param stat - The stat name
   * @param baseValue - The original value before modifiers
   * @returns The modified value
   */
  applyModifiers(target: UpgradeTargetID, stat: UpgradeStatID, baseValue: number): number {
    const additive = this.getAdditiveModifier(target, stat)
    const multiplicative = this.getMultiplicativeModifier(target, stat)

    return (baseValue + additive) * (1 + multiplicative)
  }

  /**
   * Generic application: every modifier registered for `target` whose stat
   * name matches a numeric field on `obj` gets applied - additive pass first,
   * then multiplicative, giving the same (base + additive) * (1 + multiplicative)
   * as applyModifiers for each field. Adding a moddable stat therefore never
   * requires touching a read site's field list.
   *
   * Call exactly once per fresh instance; a second call on a live object
   * compounds. Persistent targets (player, enemies) must reset to baseline
   * first if their lifecycle allows re-application.
   */
  applyTo(target: UpgradeTargetID, obj: object): void {
    for (const [stat, additive] of this.getAllAdditiveModifiers(target)) {
      if (isNumericOn(obj, stat)) obj[stat] += additive
    }
    for (const [stat, multiplier] of this.getAllMultiplicativeModifiers(target)) {
      if (isNumericOn(obj, stat)) obj[stat] *= 1 + multiplier
    }
  }

  /**
   * Get all additive modifiers for a target.
   */
  getAllAdditiveModifiers(target: UpgradeTargetID): Map<UpgradeStatID, number> {
    return this.additiveModifiers.get(target) || new Map()
  }

  /**
   * Get all multiplicative modifiers for a target.
   */
  getAllMultiplicativeModifiers(target: UpgradeTargetID): Map<UpgradeStatID, number> {
    return this.multiplicativeModifiers.get(target) || new Map()
  }

  /**
   * Reset all modifiers (for new game).
   */
  reset(): void {
    this.additiveModifiers.clear()
    this.multiplicativeModifiers.clear()
  }

  /**
   * Debug: Print all active modifiers.
   */
  debug(): void {
    console.log('=== Additive Modifiers ===')
    for (const [target, stats] of this.additiveModifiers) {
      console.log(`${target}:`, Object.fromEntries(stats))
    }

    console.log('=== Multiplicative Modifiers ===')
    for (const [target, stats] of this.multiplicativeModifiers) {
      console.log(`${target}:`, Object.fromEntries(stats))
    }
  }
}

export const UpgradeModifierSystem = new UpgradeModifierSystemClass()
