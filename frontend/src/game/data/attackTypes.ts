/** Available attack/projectile types */
export type AttackType = 'bullet' | 'laser' | 'zapper' | 'flamer' | 'spinner' | 'healer' | 'controller'  | 'plagueBringer' | 'magician' | 'clicker'

/** Info about each attack type for the UI */
export const ATTACK_INFO: Record<AttackType, {
  name: string
  description: string
}> = {
  bullet: {
    name: 'Bullet',
    description: 'Rapid-fire projectiles with a variety of upgrade potential.'
  },
  laser: {
    name: 'Laser',
    description: 'Hitscan beam that pierces through enemies and gets weaker as it travels.'
  },
  zapper: {
    name: 'Zapper',
    description: 'Chain lightning that jumps between nearby enemies.'
  },
  flamer: {
    name: 'Flamer',
    description: 'Continuous cone of fire for close-range crowd control.'
  },
  spinner: {
    name: 'Spinner',
    description: 'Spin your polygon to damage all nearby enemies.'
  },
  healer: {
    name: 'Healer',
    description: 'Heal yourself and allies with special attacks.'
  },
  controller: {
    name: 'Controller',
    description: 'Control drones to attack enemies automatically.'
  },
  plagueBringer: {
    name: 'Plague Bringer',
    description: 'Spread disease to enemies, causing varying damage and debuffs over time.'
  },
  magician: {
    name: 'Magician',
    description: 'Consume mana to charge up and release powerful spells.'
  },
  clicker: {
    name: 'Clicker',
    description: 'Click to do damage. It\'s that easy!'
  }
}
